// Scripted mock language model used ONLY when MOCK_MODE=true or no live LLM
// provider credentials are configured. Explicitly labels every response [MOCK]
// while exercising real tool pipelines (memory_add, web_search, analyze_data,
// ask_user, browser_goto) and reflecting live Markdown memory loaded from disk.
import { MastraLanguageModelV2Mock } from "@mastra/core/test-utils/llm-mock";

type Part = Record<string, unknown>;
type PromptMessage = { role: string; content: unknown };

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p: { type?: string }) => p.type === "text")
      .map((p: { text?: string }) => p.text ?? "")
      .join("\n");
  }
  return "";
}

function lastUserText(prompt: PromptMessage[]): string {
  for (let i = prompt.length - 1; i >= 0; i--) {
    if (prompt[i].role === "user") return textOf(prompt[i].content);
  }
  return "";
}

function systemText(prompt: PromptMessage[]): string {
  return prompt
    .filter((m) => m.role === "system")
    .map((m) => textOf(m.content))
    .join("\n");
}

/** Extract active `- remembered: ...` lines freshly loaded from Markdown memory in the system prompt. */
function activeMemoryFacts(sys: string): string[] {
  const hits: string[] = [];
  for (const m of sys.matchAll(/^-\s*remembered:\s*(.+)$/gim)) {
    const line = m[1].trim();
    if (line && !hits.includes(line)) hits.push(line);
  }
  // Also capture manual plain bullet edits inside MEMORY.md (not section headers).
  const memBlock = sys.match(/## Individual Memory[\s\S]*?```markdown\n([\s\S]*?)```/);
  if (memBlock) {
    for (const line of memBlock[1].split("\n")) {
      const t = line.trim();
      if (t && !t.startsWith("#") && !t.startsWith("- when:") && !t.startsWith("- why:") && !t.startsWith("- source:") && !t.startsWith("- related:") && !t.startsWith("(empty")) {
        const cleaned = t.replace(/^-\s*(remembered:\s*)?/i, "").trim();
        if (cleaned && !hits.includes(cleaned)) hits.push(cleaned);
      }
    }
  }
  return hits.slice(0, 6);
}

function streamOf(parts: Part[], delayMs = 12): ReadableStream<Part> {
  return new ReadableStream({
    async start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
        if (part.type === "text-delta" && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      }
      controller.close();
    },
  });
}

function textParts(text: string): Part[] {
  const words = text.match(/\S+\s*/g) ?? [text];
  return [
    { type: "text-start", id: "t" },
    ...words.map((delta) => ({ type: "text-delta", id: "t", delta })),
    { type: "text-end", id: "t" },
  ];
}

const usage = { inputTokens: 120, outputTokens: 48, totalTokens: 168 };

export function createMockModel(botName: string) {
  return new MastraLanguageModelV2Mock({
    provider: "mock",
    modelId: "mock-model",
    doStream: (async (options: { prompt: unknown; tools?: Array<{ name: string }> }) => {
      const prompt = options.prompt as PromptMessage[];
      const tools = new Set((options.tools ?? []).map((t) => t.name));
      const last = prompt[prompt.length - 1];
      const start = [{ type: "stream-start", warnings: [] }];
      const sys = systemText(prompt);
      const memFacts = activeMemoryFacts(sys);

      if (last?.role === "tool") {
        const output = (last.content as Array<{ output?: { value?: unknown } }>)?.[0]?.output;
        const value = output && typeof output === "object" && "value" in output ? output.value : output;
        const content = value && typeof value === "object" && "content" in value ? (value as { content: unknown }).content : value;
        const result = (typeof content === "string" ? content : JSON.stringify(content ?? "")).slice(0, 320);
        return {
          stream: streamOf([
            ...start,
            ...textParts(`**[MOCK]** Tool completed and returned:\n\n\`${result}\`\n\n*(Scripted mock model — the underlying tool actually executed.)*`),
            { type: "finish", finishReason: "stop", usage },
          ]),
        };
      }

      const toolCall = (toolName: string, input: unknown) => ({
        stream: streamOf([
          ...start,
          { type: "tool-call", toolCallId: `mock-${Date.now()}`, toolName, input: JSON.stringify(input) },
          { type: "finish", finishReason: "tool-calls", usage },
        ]),
      });

      const fullUser = lastUserText(prompt);
      const lines = fullUser.split("\n").filter(Boolean);
      const personLine = lines.filter((l) => l.startsWith("Person: ")).pop();
      const said = personLine ? personLine.slice("Person: ".length) : (lines.pop() ?? "");

      // Trigger real analyze_data when a CSV/XLSX filename is referenced.
      const csvMatch = fullUser.match(/([a-zA-Z0-9_.-]+\.(?:csv|tsv|xlsx))/i);
      if (csvMatch && tools.has("analyze_data")) {
        return toolCall("analyze_data", { file: csvMatch[1], metric: "sum", chart: "bar" });
      }
      // Explicit search prompt ("Search for \"…\"")
      const searchTask = fullUser.match(/search for ["“]([^"”]{3,140})["”]/i);
      if (searchTask && tools.has("web_search")) {
        return toolCall("web_search", { query: searchTask[1], maxResults: 5 });
      }
      const remember = said.match(/\bremember (?:that )?(.+)/i);
      if (remember && tools.has("memory_add")) {
        return toolCall("memory_add", { note: remember[1].trim(), why: "requested by user in conversation" });
      }
      if (/\bask me\b/i.test(said) && tools.has("ask_user")) {
        return toolCall("ask_user", {
          question: "Which output depth do you prefer?",
          options: [{ label: "Concise executive summary" }, { label: "Full detailed report", description: "With sources, caveats and tables" }],
        });
      }
      const url = said.match(/\bopen (https?:\/\/\S+)/i);
      if (url && tools.has("browser_goto")) return toolCall("browser_goto", { url: url[1] });
      const search = said.match(/(?:search|look up|find)\s+(?:for\s+)?(.+)/i);
      if (search && tools.has("web_search")) return toolCall("web_search", { query: search[1], maxResults: 3 });

      const memNote = memFacts.length
        ? `\n\n**Active memory applied (loaded from Markdown):**\n${memFacts.map((f) => `- ${f}`).join("\n")}`
        : "";

      const reply =
        `**[MOCK]** **${botName}** received your instruction while running in explicit mock mode (no live LLM provider configured).\n\n` +
        `> "${(said || fullUser.split("\n")[0] || "").slice(0, 220)}"` +
        memNote +
        `\n\n*Configure Google Gemini, Groq, Nebius, OpenAI, Anthropic, or a local Ollama endpoint in \`.env\` for live model inference.*`;
      return { stream: streamOf([...start, ...textParts(reply), { type: "finish", finishReason: "stop", usage }]) };
    }) as never,
  });
}
