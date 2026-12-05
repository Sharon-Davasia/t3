// Built-in agent tools & category resolution (Modules F & G).
// `toolCategory()` delegates directly to `classifyTool()` in permission-gate.ts
// so Mastra's chat approval cards and the central server-side gate ALWAYS agree.
import type { ToolsInput } from "@mastra/core/agent";
import { createTool, createCodeMode } from "@mastra/core/tools";
import type { ToolCategory } from "@mastra/core/agent-controller";
import { createTavilyCrawlTool, createTavilyExtractTool, createTavilySearchTool } from "@mastra/tavily";
import { QuickJsCodeModeTransport } from "@mastra/quickjs";
import { z } from "zod";
import type { Bot, Source } from "@/lib/shared/types";
import { appendMemory, editMemory, redactSecrets } from "./memory-files";
import { publish } from "./bus";
import { keys } from "./config";
import { mcpServerNames } from "./connectors";
import { classifyTool } from "./permission-gate";
import { compactWebPayload } from "./inference-budget";

export const CODE_MODE_TOOL = "execute_typescript";

/** Wrap a Mastra tool so verbose third-party web payloads (e.g. Tavily) are
 * bounded to protect tight TPM budgets while preserving URLs, titles & excerpts. */
function withBoundedOutput<T>(tool: T, maxChars: number, maxResults = 4): T {
  const t = tool as { execute?: (...args: unknown[]) => Promise<unknown> };
  if (!t || typeof t.execute !== "function") return tool;
  const orig = t.execute.bind(t);
  return {
    ...(t as Record<string, unknown>),
    execute: async (...args: unknown[]) => compactWebPayload(await orig(...args), maxChars, maxResults),
  } as T;
}

function memoryTools(botId: string): ToolsInput {
  return {
    memory_add: createTool({
      id: "memory_add",
      description:
        "Save one durable fact to your MEMORY.md (a preference, a decision, something about the person or ongoing work). Secrets are automatically redacted.",
      inputSchema: z.object({
        note: z.string().min(1).describe("The fact, as one short sentence."),
        section: z.string().optional().describe("Optional heading to file it under, e.g. 'Preferences' or 'Projects'."),
        why: z.string().optional().describe("Why this is worth remembering (one clause)."),
        related: z.string().optional().describe("Optional related task/run/conversation ID for provenance."),
      }),
      execute: async ({ note, section, why, related }) => {
        appendMemory(botId, note, section, why, related);
        publish({ type: "memory-changed", botId });
        return { saved: true };
      },
    }),
    memory_edit: createTool({
      id: "memory_edit",
      description:
        "Fix or remove a line in your MEMORY.md. `find` must match the current text exactly once; use an empty `replace` to delete it.",
      inputSchema: z.object({ find: z.string().min(1), replace: z.string() }),
      execute: async ({ find, replace }) => {
        const result = editMemory(botId, find, replace);
        if (result.ok) publish({ type: "memory-changed", botId });
        return result;
      },
    }),
  };
}

function webTools(): ToolsInput {
  const apiKey = process.env.TAVILY_API_KEY;
  const maxChars = Math.max(400, Number(process.env.NEXORA_WEB_FETCH_MAX_CHARS || 2200));
  const maxHits = Math.max(1, Math.min(6, Number(process.env.NEXORA_WEB_SEARCH_MAX_RESULTS || 4)));
  const tools: ToolsInput = {
    web_fetch: createTool({
      id: "web_fetch",
      description:
        "Fetch a public http(s) web page (private/loopback URLs blocked) and return bounded readable text, excerpt, HTTP status and access date.",
      inputSchema: z.object({ url: z.string().describe("Public page URL to fetch.") }),
      execute: async ({ url }) => {
        const { fetchUrl } = await import("./web-fetch");
        return fetchUrl(url, { maxChars });
      },
    }),
  };
  if (apiKey) {
    return {
      ...tools,
      web_search: withBoundedOutput(createTavilySearchTool({ apiKey }), Math.min(1400, maxChars), maxHits),
      read_page: withBoundedOutput(createTavilyExtractTool({ apiKey }), maxChars, 3),
      crawl_site: withBoundedOutput(createTavilyCrawlTool({ apiKey }), maxChars, 3),
    };
  }
  tools.web_search = createTool({
    id: "web_search",
    description:
      "Search the public web (DuckDuckGo with Wikipedia fallback). Returns bounded titles, URLs, snippets and access timestamps. Never fabricates results.",
    inputSchema: z.object({ query: z.string().min(1), maxResults: z.number().default(maxHits) }),
    execute: async ({ query, maxResults }) => {
      const { keylessSearch } = await import("./web-fetch");
      const terms = query.trim().replace(/[""]/g, "").split(/\s+/).slice(0, 8).join(" ");
      return keylessSearch(terms, Math.min(maxResults ?? maxHits, 6));
    },
  });
  return tools;
}

export interface BotToolset {
  tools: ToolsInput;
  /** Extra prompt text the tools need (Code Mode's function stubs). */
  instructions: string[];
  /** What the bot can do, in words, for its own system prompt. */
  capabilities: string[];
}

export function buildTools(bot: Bot): BotToolset {
  const tools: ToolsInput = {};
  const instructions: string[] = [];
  const capabilities: string[] = [];

  if (bot.tools.webSearch) {
    Object.assign(tools, webTools());
    if (keys.tavily()) {
      capabilities.push(
        "Search the public web (web_search via Tavily), extract pages (read_page), crawl sites (crawl_site) and fetch public URLs (web_fetch). Preserve URLs and access dates; mark unverified pricing as unknown.",
      );
    } else {
      capabilities.push(
        "Search the public web (web_search via DuckDuckGo/Wikipedia keyless fallback) and fetch public URLs with web_fetch. Preserve URLs and access dates; mark unavailable or unverified pricing honestly.",
      );
    }
  }
  if (bot.tools.memory) {
    Object.assign(tools, memoryTools(bot.id));
  }
  if (bot.tools.dataAnalysis) {
    tools.analyze_data = createTool({
      id: "analyze_data",
      description:
        "Deterministic CSV/TSV/XLSX analysis over data/uploads: row/column validation, missing values, aggregations, funnel conversion rates, segment comparisons, time-series deltas, Markdown/CSV tables and SVG charts. Always use this instead of mental arithmetic.",
      inputSchema: z.object({
        file: z.string().describe("File name in data/uploads, e.g. meetuniversity-synthetic-funnel.csv"),
        metric: z.enum(["sum", "mean", "min", "max", "count"]).optional().default("sum"),
        column: z.string().optional().describe("Numeric column to aggregate (defaults to revenue or first numeric column)."),
        group_by: z.string().optional().describe("Column to group by, e.g. product_line, lead_source, or period."),
        chart: z.enum(["bar", "line", "funnel", "none"]).optional().describe("Chart type to generate as SVG."),
      }),
      execute: async ({ file, metric, column, group_by, chart }) => {
        const { analyzeFile } = await import("./analyze");
        return analyzeFile(file, { metric, column, groupBy: group_by, chart });
      },
    });
    capabilities.push(
      "Analyse uploaded CSV/TSV/XLSX files deterministically with analyze_data (exact aggregations, funnel conversion rates, bottlenecks, segments, time-series trends, and SVG charts). Never invent statistics.",
    );
  }
  if (bot.tools.codeMode) {
    const reachable = { ...tools };
    const codeMode = createCodeMode({ tools: reachable, timeout: 60_000 }, new QuickJsCodeModeTransport({ memoryLimitMb: 128 }));
    tools[CODE_MODE_TOOL] = codeMode.tool;
    instructions.push(codeMode.instructions);
    capabilities.push(
      `Run isolated TypeScript inside QuickJS WASM with ${CODE_MODE_TOOL} for deterministic arithmetic, financial modelling, or parallel read-only tool calls (no direct host filesystem/network).`,
    );
  }
  if (bot.tools.browser && keys.browserbase()) {
    capabilities.push(
      "Drive a cloud browser with browser_* tools for JavaScript-heavy pages. Interactive actions require human approval unless Full Access is granted.",
    );
  } else if (bot.tools.browser) {
    capabilities.push("Browser tool is toggled on, but BROWSERBASE_API_KEY is not configured yet.");
  }
  return { tools, instructions, capabilities };
}

/** Single-source-of-truth category mapping backed by `classifyTool()` in permission-gate.ts. */
export function toolCategory(toolName: string): ToolCategory | null {
  if (toolName.startsWith("memory_")) return "edit";
  const meta = classifyTool(toolName);
  if (meta.requiredPermission === "none") return "read";
  if (toolName.startsWith("mcp_") || toolName.startsWith("COMPOSIO_")) return "mcp";
  // Code execution, direct integration writes, browser mutations, denied & unknown tools -> execute (asks / enforced by gate).
  return "execute";
}

// ── how tool calls look in chat ─────────────────────────────────────────

function host(url: unknown): string {
  try {
    return new URL(String(url)).host.replace(/^www\./, "");
  } catch {
    return String(url ?? "");
  }
}

function composioAction(slug: string): string {
  const [app, ...rest] = String(slug).toLowerCase().split("_");
  return `${app.charAt(0).toUpperCase()}${app.slice(1)}: ${rest.join(" ")}`;
}

export function toolLabel(name: string, args: unknown): { label: string; detail?: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name.startsWith("COMPOSIO_")) {
    if (/SEARCH_TOOLS/.test(name)) {
      const queries = Array.isArray(a.queries) ? a.queries.map((q) => (q as { use_case?: string })?.use_case ?? q) : [];
      return { label: "Looked up app actions", detail: queries.map(String).join(", ") || undefined };
    }
    if (/MULTI_EXECUTE/.test(name)) {
      const runs = Array.isArray(a.tools) ? a.tools.map((t) => composioAction((t as { tool_slug?: string })?.tool_slug ?? "")) : [];
      return { label: "Used connected apps", detail: runs.join(", ") || undefined };
    }
    return { label: composioAction(name.replace(/^COMPOSIO_/, "")) };
  }
  if (name.startsWith("mcp_")) {
    const [, id, ...rest] = name.split("_");
    return { label: `${mcpServerNames.get(id) ?? "MCP"}: ${rest.join(" ")}` };
  }
  switch (name) {
    case "web_search":
      return { label: "Searched the web", detail: String(a.query ?? "") };
    case "web_fetch":
      return { label: "Fetched page", detail: host(a.url) };
    case "read_page": {
      const urls = Array.isArray(a.urls) ? a.urls : [a.urls ?? a.url];
      return { label: "Read", detail: urls.map(host).join(", ") };
    }
    case "crawl_site":
      return { label: "Crawled", detail: host(a.url) };
    case "analyze_data":
      return { label: "Analysed dataset", detail: String(a.file ?? "") };
    case "memory_add":
      return { label: "Saved to memory", detail: redactSecrets(String(a.note ?? "")).slice(0, 120) };
    case "memory_edit":
      return { label: "Updated memory" };
    case CODE_MODE_TOOL:
      return { label: "Ran isolated code" };
    case "ask_user":
      return { label: "Asked you" };
    default:
      if (name.startsWith("browser_")) {
        const action = name.slice("browser_".length).replace(/_/g, " ");
        return { label: `Browser: ${action}`, detail: a.url ? host(a.url) : undefined };
      }
      return { label: name.replace(/_/g, " ") };
  }
}

export function toolSources(result: unknown): Source[] | undefined {
  const r = result as { results?: Array<{ title?: string; url?: string; accessedAt?: string; snippet?: string }>; finalUrl?: string; title?: string; accessedAt?: string; excerpt?: string } | null;
  if (!r || typeof r !== "object") return undefined;
  if (Array.isArray(r.results)) {
    const sources = r.results
      .filter((x) => typeof x?.url === "string")
      .map((x) => ({
        title: x.title || host(x.url),
        url: x.url as string,
        ...(x.accessedAt ? { accessedAt: x.accessedAt } : {}),
        ...(x.snippet ? { excerpt: x.snippet.slice(0, 180) } : {}),
      }));
    return sources.length ? sources.slice(0, 8) : undefined;
  }
  if (typeof r.finalUrl === "string" && r.finalUrl.startsWith("http")) {
    return [{ title: r.title || host(r.finalUrl), url: r.finalUrl, accessedAt: r.accessedAt, excerpt: r.excerpt?.slice(0, 180) }];
  }
  return undefined;
}

export function toolPreview(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return redactSecrets(result).slice(0, 400);
  const r = result as Record<string, unknown>;
  if (typeof r.answer === "string" && r.answer) return redactSecrets(r.answer).slice(0, 400);
  if (typeof r.error === "string") return redactSecrets(r.error).slice(0, 400);
  if (typeof r.reason === "string") return redactSecrets(r.reason).slice(0, 400);
  try {
    return redactSecrets(JSON.stringify(result)).slice(0, 400);
  } catch {
    return undefined;
  }
}
