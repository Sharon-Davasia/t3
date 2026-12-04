// Module C tests: the room collaboration protocol. The queue processor is
// exercised with a fake turn runner, so the limit logic is tested without a
// model. A runaway delegation loop must stop and escalate (FR-C3).
import { describe, expect, it } from "vitest";
import { DEFAULT_ROOM_LIMITS, processRoomQueue, type RoomQueueItem, type RoomRunContext, type TurnRunner } from "@/lib/server/rooms";
import type { Bot, ChatMessage, Room } from "@/lib/shared/types";

function member(id: string, name: string, handle = id): Bot {
  return {
    id,
    name,
    handle,
    title: "teammate",
    description: "",
    instructions: "",
    emoji: "🤖",
    color: "#000",
    model: "mock",
    tools: { webSearch: false, memory: false, codeMode: false, browser: false, askUser: false },
    connections: [],
    approval: "ask_first",
    pinned: false,
    createdAt: new Date().toISOString(),
  };
}

function room(limits?: Partial<Room["limits"]>, mode?: "sequential" | "parallel"): Room {
  return {
    id: "room1",
    name: "Test room",
    topic: "",
    emoji: "💬",
    memberIds: ["a", "b", "c", "d"],
    leadId: "a",
    responder: "everyone",
    mode,
    limits: { ...DEFAULT_ROOM_LIMITS, ...limits },
    pinned: false,
    createdAt: new Date().toISOString(),
  };
}

function ctx(room: Room, members: Bot[]): RoomRunContext {
  return { room, members, bots: new Map(members.map((m) => [m.id, m])), conversationId: "room:room1", epoch: 0, limits: room.limits! };
}

function reply(bot: Bot, text: string, cost = 0): ChatMessage {
  return {
    id: Math.random().toString(36).slice(2),
    conversationId: "room:room1",
    role: "bot",
    botId: bot.id,
    createdAt: new Date().toISOString(),
    status: "done",
    parts: [{ kind: "text", text }],
    usage: { input: 100, output: 10, costUsd: cost },
  };
}

describe("room collaboration protocol (FR-C2/C3)", () => {
  it("a runaway delegation loop stops at the turn limit and escalates", async () => {
    const { saveMessage } = await import("@/lib/server/db");
    const members = [member("a", "Atlas"), member("b", "Scout"), member("c", "Quill")];
    // A generous depth cap so the turn limit — not the depth cap — is what
    // stops this circular chain.
    const room1 = room({ maxTurns: 5, maxDepth: 10 });
    // Every bot hands off to the next member forever; replies are saved like
    // real turns, so the transcript (and each bot's catch-up) keeps growing.
    let count = 0;
    const runner: TurnRunner = async (_, item) => {
      count++;
      const next = members[(members.indexOf(item.bot) + 1) % members.length];
      const message = reply(item.bot, `Thanks @${next.handle}, please take over step ${count}`);
      await saveMessage(message);
      return message;
    };
    const queue: RoomQueueItem[] = [{ bot: members[0], route: { by: "everyone" }, depth: 0, type: "delegate" }];
    const report = await processRoomQueue(queue, ctx(room1, members), runner);
    expect(report.escalated).toMatch(/Turn limit/);
    expect(report.turns).toBeLessThanOrEqual(5);
    expect(count).toBeLessThanOrEqual(5); // the loop was actually stopped
  });

  it("duplicate delegation (same bot, same content) stops the room", async () => {
    const members = [member("a", "Atlas"), member("b", "Scout")];
    const room1 = room();
    // b always hands back to a with the same request; a always says the same thing.
    const runner: TurnRunner = async (_, item) =>
      reply(item.bot, item.bot.id === "a" ? "I will @b for help" : "Same @a request again");
    const queue: RoomQueueItem[] = [{ bot: members[0], route: { by: "everyone" }, depth: 0, type: "delegate" }];
    const report = await processRoomQueue(queue, ctx(room1, members), runner);
    expect(report.escalated).toMatch(/same thing twice|loop/i);
  });

  it("the spend budget stops the room when costs add up", async () => {
    const members = [member("a", "Atlas"), member("b", "Scout")];
    const room1 = room({ budgetUsd: 0.05, maxTurns: 20 });
    const runner: TurnRunner = async (_, item) => reply(item.bot, `Working with @${members.find((m) => m.id !== item.bot.id)!.handle}`, 0.03);
    const queue: RoomQueueItem[] = [{ bot: members[0], route: { by: "everyone" }, depth: 0, type: "delegate" }];
    const report = await processRoomQueue(queue, ctx(room1, members), runner);
    expect(report.escalated).toMatch(/budget/i);
    expect(report.costUsd).toBeGreaterThan(0.05);
  });

  it("delegation depth is capped: the too-deep bot never runs", async () => {
    const members = [member("a", "Atlas"), member("b", "Scout"), member("c", "Quill"), member("d", "Vera")];
    const room1 = room({ maxDepth: 2, maxTurns: 20 });
    const spokeTo: string[] = [];
    // Each bot hands to a NEW member, going deeper each time.
    const runner: TurnRunner = async (_, item) => {
      spokeTo.push(item.bot.name);
      const next = members[(members.indexOf(item.bot) + 1) % members.length];
      const message = reply(item.bot, `Deepening work round ${item.depth}: @${next.handle}`);
      await saveMessageSafe(message);
      return message;
    };
    const saveMessageSafe = async (m: ChatMessage) => {
      const { saveMessage } = await import("@/lib/server/db");
      await saveMessage(m);
    };
    const queue: RoomQueueItem[] = [{ bot: members[0], route: { by: "everyone" }, depth: 0, type: "delegate" }];
    const report = await processRoomQueue(queue, ctx(room1, members), runner);
    // a (depth 0) → b (1) → c (2); c's hand-offs are beyond the cap → Vera never speaks.
    expect(spokeTo).toEqual(["Atlas", "Scout", "Quill"]);
    expect(report.escalated).toBeNull();
  });

  it("a healthy hand-off chain completes without escalation", async () => {
    const members = [member("a", "Atlas"), member("b", "Scout"), member("c", "Quill")];
    const room1 = room({ maxTurns: 10 });
    const handoffs: string[] = [];
    const runner: TurnRunner = async (_, item) => {
      handoffs.push(item.bot.name);
      if (item.bot.id === "a") return reply(item.bot, "Please research @b");
      if (item.bot.id === "b") return reply(item.bot, "Please draft @c");
      return reply(item.bot, "Draft done — no further hand-offs needed.");
    };
    const queue: RoomQueueItem[] = [{ bot: members[0], route: { by: "everyone" }, depth: 0, type: "delegate" }];
    const report = await processRoomQueue(queue, ctx(room1, members), runner);
    expect(report.escalated).toBeNull();
    expect(report.turns).toBe(3);
    expect(handoffs).toEqual(["Atlas", "Scout", "Quill"]);
  });
});
