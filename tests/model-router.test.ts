// Module J tests: model refs, provider configuration, fallback chains, cost
// tracking, and the MOCK_MODE flag.
import { describe, expect, it, beforeEach, afterEach } from "vitest";

describe("model-router", () => {
  const OLD = process.env;

  beforeEach(() => {
    process.env = { ...OLD };
    delete process.env.NEBIUS_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_COMPATIBLE_BASE_URL;
    delete process.env.LOCAL_MODEL_BASE_URL;
  });
  afterEach(() => {
    process.env = OLD;
  });

  describe("parseModelRef", () => {
    it("splits provider and model", async () => {
      const { parseModelRef } = await import("@/lib/server/model-router");
      expect(parseModelRef("nebius/MiniMaxAI/MiniMax-M3")).toEqual({ provider: "nebius", model: "MiniMaxAI/MiniMax-M3" });
      expect(parseModelRef("local/qwen3:8b")).toEqual({ provider: "local", model: "qwen3:8b" });
    });

    it("rejects non-refs", async () => {
      const { parseModelRef } = await import("@/lib/server/model-router");
      expect(parseModelRef("just-a-name")).toBeNull();
      expect(parseModelRef("/no-provider")).toBeNull();
    });
  });

  describe("resolveModelConfig", () => {
    it("passes registry providers through as strings", async () => {
      const { resolveModelConfig } = await import("@/lib/server/model-router");
      expect(resolveModelConfig("nebius/Qwen/Qwen3.8-27B")).toBe("nebius/Qwen/Qwen3.8-27B");
      expect(resolveModelConfig("anthropic/claude-sonnet-4-5")).toBe("anthropic/claude-sonnet-4-5");
    });

    it("builds an OpenAI-compatible config for local providers", async () => {
      process.env.LOCAL_MODEL_BASE_URL = "http://127.0.0.1:11434/v1";
      const { resolveModelConfig } = await import("@/lib/server/model-router");
      const config = resolveModelConfig("local/qwen3:8b") as { id: string; url: string; apiKey: string };
      expect(config).toMatchObject({ id: "local/qwen3:8b", url: "http://127.0.0.1:11434/v1" });
      expect(config.apiKey).toBeTruthy();
    });

    it("throws a readable error when the provider's URL is missing", async () => {
      const { resolveModelConfig } = await import("@/lib/server/model-router");
      expect(() => resolveModelConfig("local/qwen3:8b")).toThrow(/LOCAL_MODEL_BASE_URL/);
    });

    it("rejects plain names", async () => {
      const { resolveModelConfig } = await import("@/lib/server/model-router");
      expect(() => resolveModelConfig("not-a-ref")).toThrow(/provider\/model/);
    });
  });

  describe("modelChain", () => {
    it("builds primary first, skipping unconfigured and duplicate fallbacks", async () => {
      process.env.ANTHROPIC_API_KEY = "test";
      const { modelChain } = await import("@/lib/server/model-router");
      const chain = modelChain(
        { primary: "anthropic/claude-sonnet-4-5", fallback: ["openai/gpt-4o", "anthropic/claude-sonnet-4-5", "openai/gpt-4o-mini"] },
        "nebius/MiniMaxAI/MiniMax-M3",
      );
      // openai has no key in this env, so it's skipped; the duplicate is dropped.
      expect(chain).toHaveLength(1);
      expect(chain[0].model).toBe("anthropic/claude-sonnet-4-5");
    });

    it("includes configured fallbacks in order", async () => {
      process.env.NEBIUS_API_KEY = "test";
      process.env.ANTHROPIC_API_KEY = "test";
      const { modelChain } = await import("@/lib/server/model-router");
      const chain = modelChain(
        { primary: "nebius/MiniMaxAI/MiniMax-M3", fallback: ["anthropic/claude-haiku-4-5", "openai/gpt-4o"] },
        "unused-default",
      );
      expect(chain).toHaveLength(2);
      expect(chain[1].model).toBe("anthropic/claude-haiku-4-5");
    });

    it("falls back to the bot's default model when no config is set", async () => {
      const { modelChain } = await import("@/lib/server/model-router");
      const chain = modelChain(undefined, "nebius/MiniMaxAI/MiniMax-M3");
      expect(chain).toHaveLength(1);
      expect(chain[0].model).toBe("nebius/MiniMaxAI/MiniMax-M3");
    });
  });

  describe("costs", () => {
    it("prices local models at zero and unknown models as null", async () => {
      const { costUsdFor } = await import("@/lib/server/models");
      expect(costUsdFor("local/qwen3:8b", 1000, 1000)).toBe(0);
      expect(costUsdFor("some-random-provider/x", 1000, 1000)).toBeNull();
      expect(costUsdFor("mock/anything", 1000, 1000)).toBeNull();
    });

    it("prices static providers per million tokens", async () => {
      const { costUsdFor } = await import("@/lib/server/models");
      // 1M input at $3 + 1M output at $15 = $18
      expect(costUsdFor("anthropic/claude-sonnet-4-5", 1_000_000, 1_000_000)).toBeCloseTo(18, 6);
    });

    it("records a usage event per turn (via the rollup store)", async () => {
      const { saveUsageEvent, usageSummary } = await import("@/lib/server/db");
      const { randomUUID } = await import("node:crypto");
      await saveUsageEvent({
        id: randomUUID(),
        runId: "run-1",
        botId: "bot-1",
        model: "anthropic/claude-sonnet-4-5",
        provider: "anthropic",
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.0045,
        createdAt: new Date().toISOString(),
      });
      const summary = await usageSummary();
      expect(summary.inputTokens).toBeGreaterThanOrEqual(100);
      expect(summary.byProvider.some((p) => p.provider === "anthropic")).toBe(true);
      expect(summary.byRun.some((r) => r.runId === "run-1")).toBe(true);
    });
  });

  describe("MOCK_MODE", () => {
    it("forces mock mode even when a model key is set", async () => {
      process.env.MOCK_MODE = "true";
      process.env.NEBIUS_API_KEY = "test";
      const config = await import("@/lib/server/config");
      expect(config.isMock()).toBe(true);
      expect(config.forceMock()).toBe(true);
    });

    it("is mock when no model provider is configured", async () => {
      delete process.env.MOCK_MODE;
      const config = await import("@/lib/server/config");
      expect(config.isMock()).toBe(true);
    });

    it("is live when a model provider is configured and MOCK_MODE is off", async () => {
      delete process.env.MOCK_MODE;
      process.env.NEBIUS_API_KEY = "test";
      const config = await import("@/lib/server/config");
      expect(config.isMock()).toBe(false);
    });
  });

  describe("provider status", () => {
    it("reports configured and unconfigured providers without values", async () => {
      process.env.ANTHROPIC_API_KEY = "test";
      const config = await import("@/lib/server/config");
      const providers = config.appStatus().providers;
      const anthropic = providers.find((p) => p.id === "anthropic");
      const nebius = providers.find((p) => p.id === "nebius");
      expect(anthropic?.configured).toBe(true);
      expect(nebius?.configured).toBe(false);
      // Values never leak, only key names.
      expect(JSON.stringify(providers)).not.toContain("test");
    });
  });
});

describe("bot model migration", () => {
  it("migrates stored bots whose provider has no key to the default live chain", async () => {
    process.env.NEBIUS_API_KEY = "";
    delete process.env.NEBIUS_API_KEY;
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test"; // default chain resolves to google
    const { migrateBotModel, defaultModelRef } = await import("@/lib/server/model-router");
    const stale = migrateBotModel({ model: "nebius/MiniMaxAI/MiniMax-M3" });
    expect(stale).not.toBeNull();
    expect(stale!.modelConfig.primary).toBe(defaultModelRef());
    expect(defaultModelRef()).not.toContain("nebius"); // google configured in this env
    expect(stale!.modelConfig.fallback.length).toBeGreaterThanOrEqual(1);
    expect(stale!.modelConfig.fallback).toContain("google/gemini-flash-lite-latest");
    // Idempotent: a configured bot is left alone.
    const live = migrateBotModel({ model: defaultModelRef(), modelConfig: { primary: defaultModelRef(), fallback: [] } });
    expect(live).toBeNull();
  });
});
