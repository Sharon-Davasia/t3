// The tools a bot gets, from its settings. Names are short snake_case words
// because open models pick tools by name more reliably that way.
import type { ToolsInput } from "@mastra/core/agent";
import { createTool, createCodeMode } from "@mastra/core/tools";
import type { ToolCategory } from "@mastra/core/agent-controller";
import { createTavilyCrawlTool, createTavilyExtractTool, createTavilySearchTool } from "@mastra/tavily";
import { QuickJsCodeModeTransport } from "@mastra/quickjs";
import { z } from "zod";
import type { Bot, Source } from "@/lib/shared/types";
import { appendMemory, editMemory } from "./memory-files";
import { publish } from "./bus";
import { keys } from "./config";
import { mcpServerNames } from "./connectors";

export const CODE_MODE_TOOL = "execute_typescript";

function memoryTools(botId: string): ToolsInput {
  return {
    memory_add: createTool({
      id: "memory_add",
      description:
        "Save one durable fact to your MEMORY.md (a preference, a decision, something about the person or your ongoing work). One short line per call.",
      inputSchema: z.object({
        note: z.string().min(1).describe("The fact, as one short sentence."),
        section: z.string().optional().describe("Optional heading to file it under, e.g. 'About the person' or 'Projects'."),
        why: z.string().optional().describe("Why this is worth remembering (one clause)."),
      }),
      execute: async ({ note, section, why }) => {
        appendMemory(botId, note, section, why);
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
  const tools: ToolsInput = {
    web_fetch: createTool({
      id: "web_fetch",
      description:
        "Fetch a web page over real HTTP and return its readable text. Use it to read any URL you want to cite — the text you get back is the real page content.",
      inputSchema: z.object({ url: z.string().describe("The page URL to fetch.") }),
      execute: async ({ url }) => {
        const { fetchUrl } = await import("./web-fetch");
        return fetchUrl(url);
      },
    }),
  };
  if (apiKey) {
    // Premium search + page reading when a Tavily key is configured.
    return {
      ...tools,
      web_search: createTavilySearchTool({ apiKey }),
      read_page: createTavilyExtractTool({ apiKey }),
      crawl_site: createTavilyCrawlTool({ apiKey }),
    };
  }
  // Keyless real search: DuckDuckGo first, Wikipedia API as the stable fallback.
  tools.web_search = createTool({
    id: "web_search",
    description:
      "Search the public web for real (no API key needed): DuckDuckGo, falling back to Wikipedia's API. Returns titles, URLs and snippets. Follow up with web_fetch to read and cite a page.",
    inputSchema: z.object({ query: z.string().min(1), maxResults: z.number().default(5) }),
    execute: async ({ query, maxResults }) => {
      const { keylessSearch } = await import("./web-fetch");
      // Long task texts leak whole sentences into the query; search engines
      // want keywords, so keep the first 8 words at most.
      const terms = query.trim().replace(/[""]/g, "").split(/\s+/).slice(0, 8).join(" ");
      return keylessSearch(terms, Math.min(maxResults ?? 5, 10));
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
      capabilities.push("Search the web (web_search via Tavily), read pages (read_page), crawl sites (crawl_site) and fetch any URL's real text (web_fetch). Cite the URLs you used.");
    } else {
      capabilities.push("Search the web for real (web_search via DuckDuckGo, no key needed) and fetch any URL's real text with web_fetch. Cite the URLs you used.");
    }
  }
  if (bot.tools.memory) {
    Object.assign(tools, memoryTools(bot.id));
  }
  if (bot.tools.codeMode) {
    // The program runs in a QuickJS (WebAssembly) isolate with no filesystem or
    // network; its only reach is the tools passed here, bridged back to the host.
    const reachable = { ...tools };
    const codeMode = createCodeMode({ tools: reachable, timeout: 60_000 }, new QuickJsCodeModeTransport({ memoryLimitMb: 128 }));
    tools[CODE_MODE_TOOL] = codeMode.tool;
    instructions.push(codeMode.instructions);
    capabilities.push(
      `Run TypeScript with ${CODE_MODE_TOOL} when a question needs several tool calls, filtering, or exact arithmetic; call the other tools from inside it with Promise.all.`,
    );
  }
  if (bot.tools.dataAnalysis) {
    tools.analyze_data = createTool({
      id: "analyze_data",
      description:
        "Compute real statistics over an uploaded CSV (data/uploads): sum/mean/min/max/count of a column, grouped by another column, and draw an SVG chart. Use this for numbers — never guess figures.",
      inputSchema: z.object({
        file: z.string().describe("File name in data/uploads, e.g. sales.csv"),
        metric: z.enum(["sum", "mean", "min", "max", "count"]).optional().default("sum"),
        column: z.string().optional().describe("The numeric column to aggregate (default: first numeric column)."),
        group_by: z.string().optional().describe("Column to group by, e.g. product or month."),
        chart: z.enum(["bar", "line", "none"]).optional().describe("Chart type for the grouped result."),
      }),
      execute: async ({ file, metric, column, group_by, chart }) => {
        const { analyzeFile } = await import("./analyze");
        return analyzeFile(file, { metric, column, groupBy: group_by, chart });
      },
    });
    capabilities.push(
      "analyse CSV files uploaded to data/uploads with analyze_data: exact sums/means/min/max, grouped tables, and an SVG chart link. Use it for any numeric question; show the numbers it returns.",
    );
  }
  if (bot.tools.browser && keys.browserbase()) {
    capabilities.push(
      "Drive a real cloud browser with the browser_* tools for pages that need clicks, forms or JavaScript. Start with browser_goto, then browser_snapshot to get element refs. The person can watch you live. Prefer read_page for plain reading; it's faster.",
    );
  } else if (bot.tools.browser) {
    capabilities.push("The browser is switched on for you, but no Browserbase key is set yet, so browsing will fail. Say so if asked.");
  }
  return { tools, instructions, capabilities };
}

/** Which approval policy a tool falls under. Read and memory tools never ask;
 * acting in the browser does, unless the bot has Full access. */
/** MCP tool names that only look things up. A heuristic over the tool's own name:
 * anything that doesn't read clearly as a lookup asks first. */
const READ_ONLY_VERB = /^(get|list|search|read|fetch|find|view|show|describe|lookup|query)(_|$)/;

export function toolCategory(toolName: string): ToolCategory | null {
  // analyze_data only reads uploads and writes inside data/charts — no
  // external side effects, so it flows like a read.
  if (["web_search", "web_fetch", "read_page", "crawl_site", "ask_user", CODE_MODE_TOOL, "analyze_data"].includes(toolName)) return "read";
  // Direct integrations (GitHub, Notion, Slack): lookups flow, writes ask.
  if (/^(github|notion|slack)_/.test(toolName)) {
    return /^(github_get_repo|github_list_issues|github_read_file|notion_search|notion_read_page|slack_list_channels)$/.test(toolName)
      ? "read"
      : "execute";
  }
  // Composio: looking up actions is free; running them ("multi execute", the remote workbench) asks.
  if (toolName.startsWith("COMPOSIO_")) {
    return /SEARCH_TOOLS|GET_TOOL_SCHEMAS|MANAGE_CONNECTIONS/.test(toolName) ? "read" : "mcp";
  }
  if (toolName.startsWith("mcp_")) {
    const action = toolName.split("_").slice(2).join("_");
    return READ_ONLY_VERB.test(action) ? "read" : "mcp";
  }
  if (toolName.startsWith("memory_")) return "edit";
  if (toolName.startsWith("browser_")) {
    return /snapshot|screenshot|scroll|wait|tabs|close|get_|read|extract|console/.test(toolName) ? "read" : "execute";
  }
  return "other";
}

// ── how tool calls look in chat ─────────────────────────────────────────

function host(url: unknown): string {
  try {
    return new URL(String(url)).host.replace(/^www\./, "");
  } catch {
    return String(url ?? "");
  }
}

/** "SLACK_SEND_MESSAGE" → "Slack: send message" */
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
    case "read_page": {
      const urls = Array.isArray(a.urls) ? a.urls : [a.urls ?? a.url];
      return { label: "Read", detail: urls.map(host).join(", ") };
    }
    case "crawl_site":
      return { label: "Crawled", detail: host(a.url) };
    case "memory_add":
      return { label: "Saved to memory", detail: String(a.note ?? "") };
    case "memory_edit":
      return { label: "Updated memory" };
    case CODE_MODE_TOOL:
      return { label: "Ran code" };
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
  const r = result as { results?: Array<{ title?: string; url?: string }> } | null;
  if (!r || !Array.isArray(r.results)) return undefined;
  const sources = r.results
    .filter((x) => typeof x?.url === "string")
    .map((x) => ({ title: x.title || host(x.url), url: x.url as string }));
  return sources.length ? sources.slice(0, 8) : undefined;
}

export function toolPreview(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result.slice(0, 400);
  const r = result as Record<string, unknown>;
  if (typeof r.answer === "string" && r.answer) return r.answer.slice(0, 400);
  if (typeof r.error === "string") return r.error.slice(0, 400);
  if (typeof r.reason === "string") return r.reason.slice(0, 400);
  try {
    return JSON.stringify(result).slice(0, 400);
  } catch {
    return undefined;
  }
}
