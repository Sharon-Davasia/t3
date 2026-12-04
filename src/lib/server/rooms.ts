// Group rooms (PRD module C): decide who answers, give each bot the part of
// the room it hasn't seen, and let a bot hand off to a teammate by @mentioning
// them. Collaboration protocol (FR-C2/C3): typed messages, max delegation
// depth, max turns, a spend budget, duplicate-delegation detection, and an
// escalation note to the person when a limit stops the room.
import { createHash } from "node:crypto";
import type { Bot, ChatMessage, Room, RoomLimits, RouteNote } from "@/lib/shared/types";
import { listBots, listMessages, saveMessage } from "./db";
import { pickResponders } from "./jev";
import { runTurn, stopEpochOf } from "./runtime";
import { publish } from "./bus";
import { readRoomMemory } from "./memory-files";

/** Defaults, overridden per room via room.limits (FR-C3). */
export const DEFAULT_ROOM_LIMITS: RoomLimits = { maxDepth: 3, maxTurns: 30, budgetUsd: 0 };

export type CollabType = NonNullable<ChatMessage["collab"]>["type"];

export function roomConversationId(roomId: string) {
  return `room:${roomId}`;
}

export function messageText(message: ChatMessage): string {
  return message.parts
    .filter((p) => p.kind === "text")
    .map((p) => (p as { text: string }).text)
    .join("\n")
    .trim();
}

function mentionsIn(text: string, members: Bot[]): Bot[] {
  const handles = new Set([...text.matchAll(/@([a-z0-9_-]+)/gi)].map((m) => m[1].toLowerCase()));
  return members.filter((b) => handles.has(b.handle) || handles.has(b.name.toLowerCase()));
}

function authorName(message: ChatMessage, bots: Map<string, Bot>): string {
  if (message.role === "user") return "Person";
  return bots.get(message.botId ?? "")?.name ?? "A former member";
}

/** Everything in the room since this bot last spoke (at most the last 30 lines). */
function catchUp(history: ChatMessage[], bot: Bot, bots: Map<string, Bot>): string[] {
  let start = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].botId === bot.id && history[i].role === "bot") {
      start = i + 1;
      break;
    }
  }
  return history
    .slice(start)
    .filter((m) => m.role !== "notice" && m.status !== "streaming")
    .slice(-30)
    .map((m) => `${authorName(m, bots)}: ${messageText(m) || "(no text)"}`);
}

function roomPrompt(room: Room, bot: Bot, members: Bot[], lines: string[], handoff: boolean, notes: string): string {
  const roster = members
    .map((b) => `- ${b.name} (@${b.handle})${b.title ? `, ${b.title}` : ""}${b.id === bot.id ? " (you)" : ""}`)
    .join("\n");
  return [
    `[Group room "${room.name}"${room.topic ? `, topic: ${room.topic}` : ""}]`,
    `Members:\n${roster}`,
    notes ? `Shared room notes:\n${notes}` : "",
    `New in the room since your last message:\n${lines.join("\n") || "(nothing new)"}`,
    "---",
    handoff
      ? `A teammate @mentioned you. Do the part they asked of you, as ${bot.name}.`
      : `Reply to the latest message as ${bot.name}.`,
    "Add only your part; don't repeat what teammates already said. To hand something to a teammate, @mention their handle.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function decideResponders(room: Room, members: Bot[], text: string, history: ChatMessage[], bots: Map<string, Bot>) {
  const lead = members.find((b) => b.id === room.leadId) ?? members[0];
  if (/@(everyone|all)\b/i.test(text) || room.responder === "everyone") {
    return { bots: members, route: { by: "everyone" } as RouteNote };
  }
  const mentioned = mentionsIn(text, members);
  if (mentioned.length) return { bots: mentioned, route: { by: "mention" } as RouteNote };
  if (room.responder === "auto") {
    const lines = history.slice(-9, -1).map((m) => `${authorName(m, bots)}: ${messageText(m).slice(0, 300)}`);
    const pick = await pickResponders(room, members, lines, text);
    if (pick) {
      return {
        bots: members.filter((b) => pick.botIds.includes(b.id)),
        route: { by: "jev", confidence: pick.confidence } as RouteNote,
      };
    }
  }
  return { bots: lead ? [lead] : [], route: { by: "lead" } as RouteNote };
}

// ── the room run: queue, limits, typing ─────────────────────────────────

export interface RoomQueueItem {
  bot: Bot;
  route: RouteNote;
  depth: number;
  type: CollabType;
}

export interface RoomRunContext {
  room: Room;
  members: Bot[];
  bots: Map<string, Bot>;
  conversationId: string;
  epoch: number;
  limits: RoomLimits;
}

export type TurnRunner = (ctx: RoomRunContext, item: RoomQueueItem, content: string) => Promise<ChatMessage | null>;

export interface RoomRunReport {
  turns: number;
  costUsd: number;
  escalated: string | null;
}

function duplicateKey(botId: string, content: string): string {
  return createHash("sha256").update(`${botId}|${content.slice(-600)}`).digest("hex").slice(0, 24);
}

/** The collaboration protocol's guardrails, in one testable loop (FR-C3). */
export async function processRoomQueue(
  initial: RoomQueueItem[],
  ctx: RoomRunContext,
  turnRunner: TurnRunner,
): Promise<RoomRunReport> {
  const queue = [...initial];
  const seenPrompts = new Set<string>();
  let turns = 0;
  let costUsd = 0;
  let escalated: string | null = null;
  const notes = readRoomMemory(ctx.room.id);

  const stop = (why: string) => {
    if (!escalated) escalated = why;
    queue.length = 0;
  };

  while (queue.length) {
    if (stopEpochOf(ctx.conversationId) !== ctx.epoch) {
      stop("The room was stopped.");
      break;
    }
    if (turns >= ctx.limits.maxTurns) {
      stop(`Turn limit reached (${ctx.limits.maxTurns} bot replies).`);
      break;
    }
    if (ctx.limits.budgetUsd > 0 && costUsd >= ctx.limits.budgetUsd) {
      stop(`Spend budget reached ($${costUsd.toFixed(2)}).`);
      break;
    }
    const item = queue.shift()!;
    if (item.depth > ctx.limits.maxDepth) {
      stop(`Delegation depth limit reached (${ctx.limits.maxDepth} hops).`);
      break;
    }

    const transcript = await listMessages(ctx.conversationId, 60);
    const content = roomPrompt(ctx.room, item.bot, ctx.members, catchUp(transcript, item.bot, ctx.bots), item.type === "delegate", notes);
    const key = duplicateKey(item.bot.id, content);
    if (seenPrompts.has(key)) {
      stop(`${item.bot.name} was asked the same thing twice — that looks like a loop.`);
      break;
    }
    seenPrompts.add(key);

    const reply = await turnRunner(ctx, item, content);
    turns++;
    costUsd += reply?.usage?.costUsd ?? 0;
    if (!reply || reply.status !== "done") continue;

    // Hand-offs: whoever the reply @mentions joins the queue one level deeper.
    if (item.depth >= ctx.limits.maxDepth) continue;
    for (const next of mentionsIn(messageText(reply), ctx.members)) {
      if (next.id === item.bot.id || queue.some((q) => q.bot.id === next.id && q.depth === item.depth + 1)) continue;
      queue.push({ bot: next, route: { by: "handoff" }, depth: item.depth + 1, type: "delegate" });
    }
  }
  return { turns, costUsd, escalated };
}

async function notice(conversationId: string, text: string): Promise<void> {
  const message: ChatMessage = {
    id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    conversationId,
    role: "notice",
    createdAt: new Date().toISOString(),
    status: "done",
    parts: [{ kind: "text", text }],
  };
  await saveMessage(message);
  publish({ type: "message", message });
}

/** Handle the person's new room message: route it, then run the responders
 * through the collaboration protocol. */
export async function runRoom(room: Room, userMessage: ChatMessage): Promise<void> {
  const allBots = await listBots();
  const bots = new Map(allBots.map((b) => [b.id, b]));
  const members = room.memberIds.map((id) => bots.get(id)).filter((b): b is Bot => Boolean(b));
  if (!members.length) return;

  const conversationId = roomConversationId(room.id);
  const epoch = stopEpochOf(conversationId);
  const history = await listMessages(conversationId, 60);
  const { bots: responders, route } = await decideResponders(room, members, messageText(userMessage), history, bots);
  if (!responders.length) return;

  const ctx: RoomRunContext = {
    room,
    members,
    bots,
    conversationId,
    epoch,
    limits: { ...DEFAULT_ROOM_LIMITS, ...(room.limits ?? {}) },
  };

  const runner: TurnRunner = async (_, item, content) =>
    runTurn({
      bot: item.bot,
      conversationId,
      content,
      route: item.route,
      collab: { type: item.type, depth: item.depth },
    });

  const queue: RoomQueueItem[] = responders.map((bot) => ({ bot, route, depth: 0, type: "delegate" }));
  // Parallel mode: the first responders run together; hand-offs stay sequential.
  if (room.mode === "parallel" && queue.length > 1 && room.responder !== "lead") {
    const first = queue.splice(0, Math.min(3, queue.length));
    await Promise.all(first.map((item) => processRoomQueue([item], ctx, runner)));
    const report = await processRoomQueue(queue, ctx, runner);
    if (report.escalated) await noteEscalation(ctx, report);
  } else {
    const report = await processRoomQueue(queue, ctx, runner);
    if (report.escalated) await noteEscalation(ctx, report);
  }
}

async function noteEscalation(ctx: RoomRunContext, report: RoomRunReport): Promise<void> {
  await notice(
    ctx.conversationId,
    `⏸️ The room stopped: ${report.escalated} Tell the team how to proceed, or start a run from the Tasks page for work that needs planning.`,
  );
}
