// Direct integrations (PRD module H): GitHub, Notion and Slack called for
// real over HTTPS with tokens from env. Read-only lookups flow freely; anything
// that changes something outside this machine goes through the permission
// gate (session approval cards) and the audit log. MCP servers and Composio
// apps remain the other real paths (see docs/LIVE_VS_MOCK.md).
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { ToolsInput } from "@mastra/core/agent";
import type { IntegrationStatus } from "@/lib/shared/types";

export type { IntegrationStatus };

// ── status registry (FR-H2) ─────────────────────────────────────────────

export function integrationStatuses(): IntegrationStatus[] {
  const github = Boolean(process.env.GITHUB_TOKEN);
  const notion = Boolean(process.env.NOTION_TOKEN);
  const slack = Boolean(process.env.SLACK_BOT_TOKEN);
  const composio = Boolean(process.env.COMPOSIO_API_KEY);
  return [
    {
      id: "github",
      label: "GitHub",
      status: github ? "LIVE" : "NOT_CONFIGURED",
      envKeys: ["GITHUB_TOKEN"],
      abilities: ["Read repository files, metadata and issues", "Create an issue (asks first)"],
    },
    {
      id: "notion",
      label: "Notion",
      status: notion ? "LIVE" : "NOT_CONFIGURED",
      envKeys: ["NOTION_TOKEN"],
      abilities: ["Search pages and databases", "Read page content", "Comment on a page (asks first)"],
    },
    {
      id: "slack",
      label: "Slack",
      status: slack ? "LIVE" : "NOT_CONFIGURED",
      envKeys: ["SLACK_BOT_TOKEN"],
      abilities: ["List channels", "Post a message (asks first)"],
    },
    {
      id: "mcp",
      label: "MCP servers (any remote server)",
      status: "LIVE",
      envKeys: [],
      abilities: ["Add any MCP server by URL + token; its tools appear per bot"],
    },
    {
      id: "composio",
      label: "Composio connected apps",
      status: composio ? "LIVE" : "NOT_CONFIGURED",
      envKeys: ["COMPOSIO_API_KEY"],
      abilities: ["Slack, GitHub, Gmail, Notion and 1,000+ more via Composio OAuth"],
    },
    {
      id: "gmail",
      label: "Gmail",
      status: composio ? "LIVE" : "MOCK",
      envKeys: composio ? ["COMPOSIO_API_KEY"] : [],
      abilities: composio ? ["Read and draft Gmail through Composio"] : ["No mock tool is shipped; connect Composio for real Gmail"],
    },
  ];
}

// ── real tool factories ─────────────────────────────────────────────────

const TIMEOUT_MS = 20_000;

async function api<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      // No token: public endpoints still work unauthenticated (an empty
      // Bearer header would be rejected outright).
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "OpenCrewBot-2.0",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${new URL(url).host} ${res.status}: ${text.slice(0, 300) || res.statusText}`);
  }
  // 204s (some writes) have no body.
  return (res.status === 204 ? {} : ((await res.json()) as T)) as T;
}

export const GITHUB_API = "https://api.github.com";

export function githubTools(): ToolsInput {
  const token = process.env.GITHUB_TOKEN ?? "";
  return {
    github_get_repo: createTool({
      id: "github_get_repo",
      description: "Get a GitHub repository's metadata: description, language, stars, open issues, default branch.",
      inputSchema: z.object({ owner: z.string(), repo: z.string() }),
      execute: async ({ owner, repo }) => api(`${GITHUB_API}/repos/${owner}/${repo}`, token),
    }),
    github_list_issues: createTool({
      id: "github_list_issues",
      description: "List a GitHub repository's issues (open by default), newest first.",
      inputSchema: z.object({ owner: z.string(), repo: z.string(), state: z.enum(["open", "closed", "all"]).default("open"), limit: z.number().default(10) }),
      execute: async ({ owner, repo, state, limit }) =>
        api<unknown[]>(`${GITHUB_API}/repos/${owner}/${repo}/issues?state=${state}&per_page=${limit}`, token),
    }),
    github_read_file: createTool({
      id: "github_read_file",
      description: "Read one file from a GitHub repository (base64-decoded).",
      inputSchema: z.object({ owner: z.string(), repo: z.string(), path: z.string(), ref: z.string().optional() }),
      execute: async ({ owner, repo, path, ref }) => {
        const data = await api<{ content?: string; encoding?: string; size?: number }>(
          `${GITHUB_API}/repos/${owner}/${repo}/contents/${encodeURI(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
          token,
        );
        if (data.encoding === "base64" && data.content) {
          return { path, size: data.size, content: Buffer.from(data.content, "base64").toString("utf8").slice(0, 20_000) };
        }
        return { path, size: data.size, content: "(empty or too large)" };
      },
    }),
    github_create_issue: createTool({
      id: "github_create_issue",
      description: "Create a GitHub issue. This changes something outside this machine — it asks the person first.",
      inputSchema: z.object({ owner: z.string(), repo: z.string(), title: z.string(), body: z.string().optional() }),
      execute: async ({ owner, repo, title, body }) =>
        api<{ number: number; html_url: string }>(`${GITHUB_API}/repos/${owner}/${repo}/issues`, token, {
          method: "POST",
          body: JSON.stringify({ title, body }),
        }),
    }),
  };
}

export const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

function notionToken(): string {
  const token = process.env.NOTION_TOKEN ?? "";
  if (!token) throw new Error("Set NOTION_TOKEN in .env to use Notion.");
  return token;
}

async function notionApi<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${NOTION_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
      "User-Agent": "OpenCrewBot-2.0",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Notion ${res.status}: ${text.slice(0, 300) || res.statusText}`);
  }
  return (await res.json()) as T;
}

/** Flatten a Notion page's blocks into readable text. */
function notionPageText(blocks: Array<{ type: string; [k: string]: unknown }>): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const rich = (block[block.type] as { rich_text?: Array<{ plain_text?: string }> } | undefined)?.rich_text ?? [];
    const text = rich.map((r) => r.plain_text ?? "").join("");
    if (text) lines.push(text);
  }
  return lines.join("\n").slice(0, 12_000);
}

export function notionTools(): ToolsInput {
  const token = process.env.NOTION_TOKEN ?? "";
  return {
    notion_search: createTool({
      id: "notion_search",
      description: "Search the connected Notion workspace for pages by title.",
      inputSchema: z.object({ query: z.string().min(1), limit: z.number().default(5) }),
      execute: async ({ query, limit }) => {
        const data = await notionApi<{ results: Array<{ id: string; object: string; url?: string; properties?: Record<string, { title?: Array<{ plain_text?: string }>; Name?: Array<{ plain_text?: string }> }> }> }>(
          "/search",
          token,
          { method: "POST", body: JSON.stringify({ query, page_size: limit }) },
        );
        return data.results.map((r) => ({
          id: r.id,
          url: r.url,
          title:
            Object.values(r.properties ?? {})
              .flatMap((p) => p.title ?? [])
              .map((t) => t.plain_text)
              .join("") || "(untitled)",
        }));
      },
    }),
    notion_read_page: createTool({
      id: "notion_read_page",
      description: "Read a Notion page's text content by page id.",
      inputSchema: z.object({ page_id: z.string().min(1) }),
      execute: async ({ page_id }) => notionReadPage(page_id),
    }),
    notion_create_comment: createTool({
      id: "notion_create_comment",
      description: "Comment on a Notion page. This changes something outside this machine — it asks the person first.",
      inputSchema: z.object({ page_id: z.string(), text: z.string().min(1) }),
      execute: async ({ page_id, text }) => {
        const data = await notionApi<{ id: string }>("/comments", token, {
          method: "POST",
          body: JSON.stringify({ parent: { page_id }, rich_text: [{ type: "text", text: { content: text } }] }),
        });
        return { comment_id: data.id };
      },
    }),
  };
}

// ── direct Notion demo path (gate + audit, used by /api/integrations) ───

export interface NotionPageSnapshot {
  pageId: string;
  title: string;
  url?: string;
  blocks: number;
  text: string;
}

/** Read a page (read-only: gate allows, audit records). */
export async function notionReadPage(pageId: string): Promise<NotionPageSnapshot> {
  const token = notionToken();
  const page = await notionApi<{ url?: string; properties?: Record<string, { title?: Array<{ plain_text?: string }>; Name?: Array<{ plain_text?: string }> }> }>(
    `/pages/${pageId}`,
    token,
  );
  const children = await notionApi<{ results: Array<{ type: string; [k: string]: unknown }> }>(`/blocks/${pageId}/children?page_size=100`, token);
  return {
    pageId,
    title:
      Object.values(page.properties ?? {})
        .flatMap((p) => p.title ?? [])
        .map((t) => t.plain_text)
        .join("") || "(untitled)",
    url: page.url,
    blocks: children.results.length,
    text: notionPageText(children.results).slice(0, 4000),
  };
}

/** Append one paragraph block (sensitive: callers must pass the gate first). */
export async function notionAppendTextBlock(pageId: string, text: string): Promise<{ blockId: string }> {
  const token = notionToken();
  const data = await notionApi<{ results?: Array<{ id: string }>; id?: string }>(`/blocks/${pageId}/children`, token, {
    method: "PATCH",
    body: JSON.stringify({ children: [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: text.slice(0, 1900) } }] } }] }),
  });
  return { blockId: data.results?.[0]?.id ?? data.id ?? "unknown" };
}

export const SLACK_API = "https://slack.com/api";

export function slackTools(): ToolsInput {
  const token = process.env.SLACK_BOT_TOKEN ?? "";
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${SLACK_API}/${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8", "User-Agent": "OpenCrewBot-2.0" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json()) as { ok: boolean; error?: string } & T;
    if (!res.ok || !json.ok) throw new Error(`Slack ${method} failed: ${json.error ?? res.statusText}`);
    return json;
  };
  return {
    slack_list_channels: createTool({
      id: "slack_list_channels",
      description: "List the Slack channels the bot token can see (id and name).",
      inputSchema: z.object({ limit: z.number().default(20) }),
      execute: async ({ limit }) => {
        const data = await call<{ channels: Array<{ id: string; name: string; purpose?: { value?: string } }> }>("conversations.list", {
          limit,
          types: "public_channel,private_channel",
        });
        return data.channels.map((c) => ({ id: c.id, name: c.name }));
      },
    }),
    slack_post_message: createTool({
      id: "slack_post_message",
      description: "Post a message to a Slack channel. This changes something outside this machine — it asks the person first.",
      inputSchema: z.object({ channel: z.string().describe("Channel id (C…) or name"), text: z.string().min(1) }),
      execute: async ({ channel, text }) => {
        let target = channel;
        if (!channel.startsWith("C") && !channel.startsWith("D")) {
          const data = await call<{ channels: Array<{ id: string; name: string }> }>("conversations.list", { limit: 200 });
          const hit = data.channels.find((c) => c.name === channel.replace(/^#/, ""));
          if (!hit) throw new Error(`No channel named "${channel}" is visible to this token.`);
          target = hit.id;
        }
        return call("chat.postMessage", { channel: target, text });
      },
    }),
  };
}

// ── wiring into a bot's toolset (through the same gate as connectors) ───

export function directToolsFor(connections: string[]): { tools: ToolsInput; capabilities: string[] } {
  const tools: ToolsInput = {};
  const capabilities: string[] = [];
  if (connections.includes("direct:github") && process.env.GITHUB_TOKEN) {
    Object.assign(tools, githubTools());
    capabilities.push(
      "Use GitHub for real (github_* tools): read repos, files and issues; creating an issue asks the person first.",
    );
  }
  if (connections.includes("direct:notion") && process.env.NOTION_TOKEN) {
    Object.assign(tools, notionTools());
    capabilities.push("Use Notion for real (notion_* tools): search and read pages; commenting asks the person first.");
  }
  if (connections.includes("direct:slack") && process.env.SLACK_BOT_TOKEN) {
    Object.assign(tools, slackTools());
    capabilities.push("Use Slack for real (slack_* tools): list channels; posting asks the person first.");
  }
  return { tools, capabilities };
}

export const DIRECT_INTEGRATION_IDS = ["direct:github", "direct:notion", "direct:slack"];
