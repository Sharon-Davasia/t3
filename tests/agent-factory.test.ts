// Module B tests: the agent factory. Specs parse round-trip, files hot-load
// into live bots, natural-language creation works in mock mode, and an edited
// spec file takes effect on reload (no restart).
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentFromDescription, parseAgentFile, serializeAgentSpec, syncAgentFiles } from "@/lib/server/agent-factory";
import { listBots } from "@/lib/server/db";

const scratch = mkdtempSync(join(tmpdir(), "opencrewbot-agents-"));

describe("agent specs", () => {
  it("parses the shipped seed specs", async () => {
    const { AGENTS_DIR } = await import("@/lib/server/config");
    const files = readdirSync(AGENTS_DIR).filter((f) => f.endsWith(".yaml"));
    expect(files.length).toBeGreaterThanOrEqual(8); // FR-B4: minimum 8 seeded agents
    const names: string[] = [];
    for (const f of files) {
      const spec = parseAgentFile(join(AGENTS_DIR, f));
      expect(spec.spec.name).toBeTruthy();
      expect(["ask_first", "controlled", "full"]).toContain(spec.spec.permission_level);
      expect(spec.persona.length).toBeGreaterThan(20);
      names.push(spec.spec.name);
    }
    expect(names).toContain("Chief of Staff");
    expect(names).toContain("Market Researcher");
  });

  it("serialize → parse round-trips fields", () => {
    const text = serializeAgentSpec({
      name: "Test Agent",
      handle: "test-agent",
      role: "Testing",
      description: "Runs tests",
      emoji: "🧪",
      modelConfig: { primary: "nebius/MiniMaxAI/MiniMax-M3", fallback: ["anthropic/claude-haiku-4-5"] },
      skills: ["testing"],
      tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: true },
      permission: "controlled",
      instructions: "You test things carefully.",
      output_format: "a table of results",
    });
    const path = join(scratch, "test-agent.yaml");
    writeFileSync(path, text, "utf8");
    const spec = parseAgentFile(path);
    expect(spec.spec.name).toBe("Test Agent");
    expect(spec.spec.permission_level).toBe("controlled");
    expect(spec.spec.skills).toEqual(["testing"]);
    expect(spec.spec.model).toMatchObject({ primary: "nebius/MiniMaxAI/MiniMax-M3", fallback: ["anthropic/claude-haiku-4-5"] });
    expect(spec.persona).toContain("You test things carefully.");
  });
});

describe("hot-loading (FR-B3)", () => {
  it("loads spec files into live bots and updates them after an edit", async () => {
    const { AGENTS_DIR } = await import("@/lib/server/config");
    const fileA = join(AGENTS_DIR, "zz-factory-test.yaml");
    writeFileSync(
      fileA,
      serializeAgentSpec({
        name: "Factory Test",
        handle: "factory-test",
        role: "Factory proof",
        description: "Written by the factory test",
        instructions: "You are a test fixture.",
        permission: "ask_first",
      }),
      "utf8",
    );
    try {
      const result = await syncAgentFiles();
      expect(result.loaded).toContain("Factory Test");
      const bots = await listBots();
      const loaded = bots.find((b) => b.handle === "factory-test");
      expect(loaded?.agentSpecPath).toBe("zz-factory-test.yaml");
      expect(loaded?.approval).toBe("ask_first");

      // Edit the file: permission and persona change; sync applies them.
      writeFileSync(
        fileA,
        serializeAgentSpec({
          name: "Factory Test",
          handle: "factory-test",
          role: "Factory proof, edited",
          description: "Edited by the factory test",
          instructions: "You are an edited test fixture.",
          permission: "controlled",
        }),
        "utf8",
      );
      const second = await syncAgentFiles();
      expect(second.updated).toContain("Factory Test");
      const after = (await listBots()).find((b) => b.handle === "factory-test");
      expect(after?.approval).toBe("controlled");
      expect(after?.instructions).toContain("edited test fixture");
      expect(after?.title).toBe("Factory proof, edited");
    } finally {
      rmSync(fileA, { force: true });
    }
  });
});

describe("natural-language creation (FR-B1, mock mode)", () => {
  it("creates a spec file and a live bot from a description", async () => {
    const bot = await createAgentFromDescription("A social media analyst who tracks engagement metrics and reports weekly summaries. Called Signal.");
    expect(bot.name).toBe("Signal");
    expect(bot.agentSpecPath).toBe("signal.yaml");
    expect(bot.tools.webSearch).toBe(true); // "tracks/reports" → research-ish
    const bots = await listBots();
    expect(bots.some((b) => b.handle === "signal")).toBe(true);
    // The spec file exists and parses back.
    const { AGENTS_DIR } = await import("@/lib/server/config");
    const spec = parseAgentFile(join(AGENTS_DIR, "signal.yaml"));
    expect(spec.spec.name).toBe("Signal");
    // Cleanup so the seed folder stays pristine.
    rmSync(join(AGENTS_DIR, "signal.yaml"), { force: true });
  });
});
