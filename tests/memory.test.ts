// Module E tests: shared memory. Provenance format, restart persistence, and
// the critical one: manual edits to the Markdown files are picked up on the
// next prompt build (FR-E3/E4).
import { describe, expect, it } from "vitest";
import { memoryForPrompt, readScope, remember, scopePath, writeScope } from "@/lib/server/memory";
import { appendMemory, memoryForPrompt as botMemory, readMemory, writeMemory } from "@/lib/server/memory-files";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Bot } from "@/lib/shared/types";

describe("shared memory (module E)", () => {
  it("writes provenance entries in the standard format", () => {
    remember({ scope: "user", title: "Answer style", fact: "The person likes short answers", why: "asked directly in chat", source: "user" });
    const content = readScope("user");
    expect(content).toMatch(/## Answer style/);
    expect(content).toMatch(/- remembered: The person likes short answers/);
    expect(content).toMatch(/- when: \d{4}-\d{2}-\d{2}T/);
    expect(content).toMatch(/- why: asked directly in chat/);
    expect(content).toMatch(/- source: user/);
  });

  it("secrets are redacted before they reach any memory file", () => {
    remember({ scope: "project", title: "Key incident", fact: "the api key is sk-abcdefgh12345678", why: "test", source: "test" });
    expect(readScope("project")).not.toContain("sk-abcdefgh12345678");
  });

  it("memoryForPrompt surfaces the newest entries and reflects manual edits", () => {
    remember({ scope: "decisions", title: "Brand voice", fact: "All demos use MeetUniversity", why: "assignment", source: "user" });
    const before = memoryForPrompt();
    expect(before.decisions).toContain("MeetUniversity");

    // Manual edit: change the file on disk like a person would.
    const path = scopePath("decisions");
    const edited = readFileSync(path, "utf8").replace("MeetUniversity", "MeetUniversity (edited by hand)");
    writeFileSync(path, edited, "utf8");
    const after = memoryForPrompt();
    expect(after.decisions).toContain("edited by hand"); // re-read, not cached
    writeScope("decisions", "# Decisions log\n");
  });

  it("memory survives a restart because it is a file (FR-E4)", async () => {
    remember({ scope: "project", title: "Restart proof", fact: "written before restart", why: "test", source: "test" });
    // Simulate a restart: a fresh import of the module (same process, but the
    // file is the source of truth — nothing in-memory participates).
    const fresh = await import("@/lib/server/memory");
    expect(fresh.readScope("project")).toContain("written before restart");
  });
});

describe("bot memory provenance", () => {
  const botId = "memtest1";
  const bot: Bot = {
    id: botId,
    name: "Memtest",
    handle: "memtest",
    title: "",
    description: "",
    instructions: "",
    emoji: "x",
    color: "#000",
    model: "mock",
    tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: false },
    connections: [],
    approval: "ask_first",
    pinned: false,
    createdAt: new Date().toISOString(),
  };

  it("memory_add entries carry provenance (what/when/why/source)", () => {
    writeMemory(botId, `# Memtest's memory\n\n`);
    appendMemory(botId, "Prefers tables over bullet lists", "About the person", "said so in chat");
    const content = readMemory(botId);
    expect(content).toMatch(/## Prefers tables over bullet lists/);
    expect(content).toMatch(/- remembered: Prefers tables over bullet lists/);
    expect(content).toMatch(/- when: \d{4}-\d{2}-\d{2}T/);
    expect(content).toMatch(/- why: said so in chat/);
    expect(content).toMatch(/- source: agent-memtest1/);
    const prompt = botMemory(botId);
    expect(prompt.text).toContain("Prefers tables over bullet lists");
  });
});
