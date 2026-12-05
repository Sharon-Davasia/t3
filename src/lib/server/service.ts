// Application service layer called by API routes. Centralizes boot recovery,
// preset seeding, validation, and side effects.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Bot, BotInput, ChatMessage, ConversationId, ConversationSummary, Room, RoomInput } from "@/lib/shared/types";
import { DATA_DIR } from "./config";
import { InputError } from "./errors";
import * as store from "./db";
import { publish } from "./bus";
import { deleteWorkspace, writeMemory } from "./memory-files";
import { forgetConversation, resetBot, runTurn, runningBots, stopConversation } from "./runtime";
import { messagePreview } from "@/lib/shared/preview";
import { recoverRoomQueues, roomConversationId, runRoom } from "./rooms";

export { InputError };

// ── seeding and restart recovery (once per process) ─────────────────────

const g = globalThis as unknown as { __opencrewbotBoot?: Promise<void> };

export function boot(): Promise<void> {
  g.__opencrewbotBoot ??= (async () => {
    await sweepInterrupted();
    await seed();
    // Collapse same-name duplicate rooms, keeping the oldest.
    const allRooms = await store.listRooms();
    const seen = new Set<string>();
    for (const room of allRooms) {
      const key = room.name.trim().toLowerCase();
      if (seen.has(key)) await deleteRoom(room.id);
      else seen.add(key);
    }
    // Hot-load YAML agent specs (Module B).
    const { syncAgentFiles } = await import("./agent-factory");
    await syncAgentFiles();
    // Execution engine recovery + orchestrator executor wiring (Modules A/D).
    const { bootOrchestrator } = await import("./orchestrator");
    await bootOrchestrator();
    // Resume any interrupted durable room collaboration queues (Module C).
    void recoverRoomQueues().catch((error) => console.error("[rooms] recovery:", error));
    // Scheduled workflows (Module I): timer + missed-run policy + terminal status reconciliation.
    const { seedTemplates, startScheduler } = await import("./scheduler");
    await seedTemplates();
    startScheduler();
  })();
  return g.__opencrewbotBoot;
}

/** A turn that was mid-stream when the server stopped cannot resume its HTTP stream. */
async function sweepInterrupted() {
  const client = await store.db();
  const rows = await client.execute(`SELECT data FROM messages WHERE data LIKE '%"status":"streaming"%'`);
  for (const r of rows.rows) {
    const m = JSON.parse(String(r.data)) as ChatMessage;
    if (m.status !== "streaming") continue;
    m.status = "stopped";
    m.error = "Interrupted by a server restart.";
    for (const p of m.parts) {
      if (p.kind === "tool" && p.status === "running") p.status = "error";
      // Note: awaiting-approval cards stay reflected in the persisted Approval Centre queue.
    }
    await store.saveMessage(m);
  }
}

const SEED_MARKER = join(DATA_DIR, ".seeded");
const SEED_VERSION = "3";
const SEED_VERSION_KEY = "seed.version";

async function seed() {
  const seededVersion = await store.getSetting<string>(SEED_VERSION_KEY);
  if (seededVersion === SEED_VERSION) return;

  const { syncAgentFiles } = await import("./agent-factory");
  await syncAgentFiles();
  await seedPresetRooms();

  if (!existsSync(SEED_MARKER)) {
    writeFileSync(SEED_MARKER, new Date().toISOString());
  }
  await store.setSetting(SEED_VERSION_KEY, SEED_VERSION);
}

/** Four core functional collaboration rooms aligned with Nexora's specialist roster. */
async function seedPresetRooms() {
  const bots = await store.listBots();
  const byHandle = (handle: string) => bots.find((b) => b.handle === handle);
  const chief = byHandle("chief-of-staff");
  const researcher = byHandle("market-researcher");
  const compIntel = byHandle("competitive-intelligence");
  const analyst = byHandle("data-analyst");
  const strategist = byHandle("marketing-strategist");
  const writer = byHandle("content-writer");
  const developer = byHandle("developer");
  const verifier = byHandle("verifier");
  const operations = byHandle("operations");

  const presets: Array<{
    name: string;
    topic: string;
    emoji: string;
    pinned: boolean;
    mode: "sequential" | "parallel";
    members: (Bot | undefined)[];
    lead?: Bot;
  }> = [
    {
      name: "Executive Strategy",
      topic: "Cross-functional planning, business analysis, financial feasibility & executive deliverables",
      emoji: "🧭",
      pinned: true,
      mode: "sequential",
      members: [chief, analyst, strategist, verifier],
      lead: chief,
    },
    {
      name: "Market Intelligence",
      topic: "Competitors, publicly available pricing, market positioning & opportunity mapping",
      emoji: "🔎",
      pinned: true,
      mode: "parallel",
      members: [chief, researcher, compIntel, verifier],
      lead: chief,
    },
    {
      name: "Growth and Marketing",
      topic: "Audience insights, campaign concepts, 30-day content calendars & copy drafts",
      emoji: "🎯",
      pinned: false,
      mode: "sequential",
      members: [chief, strategist, writer, verifier],
      lead: chief,
    },
    {
      name: "Engineering and Operations",
      topic: "GitHub repository audits, technical issues, prioritized dev plans & scheduled routines",
      emoji: "💻",
      pinned: false,
      mode: "sequential",
      members: [chief, developer, verifier, operations],
      lead: chief,
    },
  ];
  const existing = await store.listRooms();
  for (const preset of presets) {
    const memberIds = preset.members.map((b) => b?.id).filter((id): id is string => Boolean(id));
    if (memberIds.length < 2) continue;
    if (existing.some((r) => r.name.toLowerCase() === preset.name.toLowerCase())) continue;
    await createRoom({
      name: preset.name,
      topic: preset.topic,
      emoji: preset.emoji,
      memberIds,
      leadId: preset.lead?.id ?? memberIds[0],
      responder: "auto",
      mode: preset.mode,
      limits: { maxDepth: 3, maxTurns: 24, budgetUsd: 0, maxDurationMs: 180_000, maxTokens: 0 },
      pinned: preset.pinned,
    });
  }
  publish({ type: "rooms-changed" });
}

// ── bots ────────────────────────────────────────────────────────────────

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "agent";
}

async function uniqueHandle(wanted: string, exceptId?: string): Promise<string> {
  const taken = new Set((await store.listBots()).filter((b) => b.id !== exceptId).map((b) => b.handle));
  const base = slug(wanted);
  let handle = base;
  for (let n = 2; taken.has(handle) || ["everyone", "all", "system"].includes(handle); n++) handle = `${base}-${n}`;
  return handle;
}

function validateBot(input: Partial<BotInput>) {
  if (input.name !== undefined && !input.name.trim()) throw new InputError("An agent needs a name.");
  if (input.name && input.name.length > 50) throw new InputError("Keep the name under 50 characters.");
  if (input.instructions && input.instructions.length > 8000) throw new InputError("Instructions are limited to 8,000 characters.");
}

export async function createBot(input: BotInput): Promise<Bot> {
  validateBot(input);
  const bot: Bot = {
    ...input,
    id: randomUUID().slice(0, 8),
    name: input.name.trim(),
    connections: input.connections ?? [],
    capabilities: input.capabilities ?? [],
    handle: await uniqueHandle(input.handle || input.name),
    createdAt: new Date().toISOString(),
  };
  await store.saveBot(bot);
  writeMemory(bot.id, `# ${bot.name}'s memory\n\n`);
  publish({ type: "bots-changed" });
  return bot;
}

export async function updateBot(id: string, patch: Partial<BotInput>): Promise<Bot> {
  const bot = await store.getBot(id);
  if (!bot) throw new InputError("That agent doesn't exist.");
  validateBot(patch);
  const next: Bot = {
    ...bot,
    ...patch,
    id: bot.id,
    createdAt: bot.createdAt,
    tools: { ...bot.tools, ...(patch.tools ?? {}) },
    handle:
      patch.handle !== undefined || patch.name !== undefined
        ? await uniqueHandle(patch.handle || patch.name || bot.handle, id)
        : bot.handle,
  };
  await store.saveBot(next);
  await resetBot(id);
  publish({ type: "bots-changed" });
  return next;
}

export async function deleteBot(id: string): Promise<void> {
  await stopConversation(`dm:${id}`);
  await resetBot(id);
  await store.deleteBotRow(id);
  await store.clearMessages(`dm:${id}`);
  for (const room of await store.listRooms()) {
    if (!room.memberIds.includes(id)) continue;
    const memberIds = room.memberIds.filter((m) => m !== id);
    await store.saveRoom({ ...room, memberIds, leadId: room.leadId === id ? (memberIds[0] ?? null) : room.leadId });
  }
  deleteWorkspace(id);
  publish({ type: "bots-changed" });
  publish({ type: "rooms-changed" });
}

// ── rooms ───────────────────────────────────────────────────────────────

async function cleanRoomInput<T extends Partial<RoomInput>>(input: T): Promise<T> {
  if (input.name !== undefined && !input.name.trim()) throw new InputError("A room needs a name.");
  if (input.memberIds) {
    const known = new Set((await store.listBots()).map((b) => b.id));
    input.memberIds = [...new Set(input.memberIds)].filter((id) => known.has(id));
  }
  return input;
}

export async function createRoom(input: RoomInput): Promise<Room> {
  const clean = await cleanRoomInput(input);
  const room: Room = {
    ...clean,
    id: randomUUID().slice(0, 8),
    name: clean.name.trim(),
    leadId: clean.leadId && clean.memberIds.includes(clean.leadId) ? clean.leadId : (clean.memberIds[0] ?? null),
    createdAt: new Date().toISOString(),
  };
  await store.saveRoom(room);
  publish({ type: "rooms-changed" });
  return room;
}

export async function updateRoom(id: string, patch: Partial<RoomInput>): Promise<Room> {
  const room = await store.getRoom(id);
  if (!room) throw new InputError("That room doesn't exist.");
  const clean = await cleanRoomInput(patch);
  const next: Room = { ...room, ...clean, id: room.id, createdAt: room.createdAt };
  if (!next.leadId || !next.memberIds.includes(next.leadId)) next.leadId = next.memberIds[0] ?? null;
  await store.saveRoom(next);
  publish({ type: "rooms-changed" });
  return next;
}

export async function deleteRoom(id: string): Promise<void> {
  const conversationId = roomConversationId(id);
  await stopConversation(conversationId);
  await store.deleteRoomRow(id);
  await store.clearMessages(conversationId);
  publish({ type: "rooms-changed" });
}

// ── conversations ───────────────────────────────────────────────────────

function parseConversation(conversationId: ConversationId): { kind: "dm" | "room"; id: string } {
  const [kind, id] = conversationId.split(":");
  if ((kind !== "dm" && kind !== "room") || !id) throw new InputError("Unknown conversation.");
  return { kind, id };
}

export async function sendMessage(conversationId: ConversationId, text: string): Promise<ChatMessage> {
  const content = text.trim();
  if (!content) throw new InputError("Type a message first.");
  if (content.length > 20000) throw new InputError("Messages are limited to 20,000 characters.");
  const { kind, id } = parseConversation(conversationId);

  const bot = kind === "dm" ? await store.getBot(id) : null;
  const room = kind === "room" ? await store.getRoom(id) : null;
  if (kind === "dm" && !bot) throw new InputError("That agent doesn't exist.");
  if (kind === "room" && !room) throw new InputError("That room doesn't exist.");
  if (room && room.memberIds.length === 0) throw new InputError("Add at least one agent to this room first.");

  const message: ChatMessage = {
    id: randomUUID(),
    conversationId,
    role: "user",
    createdAt: new Date().toISOString(),
    status: "done",
    parts: [{ kind: "text", text: content }],
  };
  await store.saveMessage(message);
  await store.markRead(conversationId);
  publish({ type: "message", message });

  const { captureMemoryFromMessage } = await import("./memory");
  await captureMemoryFromMessage(message);

  if (bot) void runTurn({ bot, conversationId, content }).catch(() => {});
  if (room) void runRoom(room, message).catch(() => {});
  return message;
}

export async function clearConversation(conversationId: ConversationId): Promise<void> {
  parseConversation(conversationId);
  await stopConversation(conversationId);
  await store.clearMessages(conversationId);
  await store.bumpGeneration(conversationId);
  forgetConversation(conversationId);
}

export async function summaries(): Promise<ConversationSummary[]> {
  const [bots, rooms, last, unread] = await Promise.all([store.listBots(), store.listRooms(), store.lastMessages(), store.unreadCounts()]);
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const ids = [...bots.map((b) => `dm:${b.id}`), ...rooms.map((r) => roomConversationId(r.id))];
  return ids.map((id) => {
    const m = last.get(id);
    return {
      id,
      running: runningBots(id),
      unread: unread.get(id) ?? 0,
      lastMessage: m
        ? {
            text: messagePreview(m),
            createdAt: m.createdAt,
            author: m.role === "user" ? "You" : (names.get(m.botId ?? "") ?? "Agent"),
          }
        : undefined,
    };
  });
}
