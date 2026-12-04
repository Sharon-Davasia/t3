// Provider failure -> fallback model used (PRD FR-J2, CLAUDE.md test list).
// Builds a real Mastra Agent with a chain [always-failing model, working model]
// and asserts the reply comes from the fallback.
import { describe, expect, it } from "vitest";
import { Agent } from "@mastra/core/agent";
import { MastraLanguageModelV2Mock } from "@mastra/core/test-utils/llm-mock";

function failingModel() {
  return new MastraLanguageModelV2Mock({
    provider: "mock",
    modelId: "failing-model",
    doStream: (async () => {
      throw new Error("primary provider is down (simulated)");
    }) as never,
  });
}

function workingModel(text: string) {
  return new MastraLanguageModelV2Mock({
    provider: "mock",
    modelId: "fallback-model",
    doStream: (async (options: { prompt: unknown }) => {
      const start = [{ type: "stream-start", warnings: [] }];
      const parts = [
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: text },
        { type: "text-end", id: "t" },
        { type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const part of [...start, ...parts]) controller.enqueue(part);
          controller.close();
        },
      });
      return { stream };
    }) as never,
  });
}

async function streamText(agent: Agent): Promise<string> {
  let text = "";
  const stream = await agent.stream("hello");
  for await (const chunk of stream.textStream) text += chunk;
  return text;
}

describe("model fallback", () => {
  it("uses the fallback when the primary provider fails", async () => {
    const agent = new Agent({
      id: "fallback-test-agent",
      name: "Fallback tester",
      instructions: "Reply with exactly what you are told to reply.",
      model: [
        { model: failingModel(), maxRetries: 1 },
        { model: workingModel("FALLBACK-WAS-USED"), maxRetries: 1 },
      ],
    });
    const text = await streamText(agent);
    expect(text).toContain("FALLBACK-WAS-USED");
  });

  it("uses the primary when it works", async () => {
    const agent = new Agent({
      id: "primary-test-agent",
      name: "Primary tester",
      instructions: "Reply with exactly what you are told to reply.",
      model: [{ model: workingModel("PRIMARY-WAS-USED"), maxRetries: 1 }],
    });
    const text = await streamText(agent);
    expect(text).toContain("PRIMARY-WAS-USED");
  });
});
