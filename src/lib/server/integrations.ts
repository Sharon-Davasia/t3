// Direct integrations (Module H): GitHub, Notion, MCP, Slack, Composio, Gmail.
//
// Honesty guarantee: NEVER displays "LIVE" merely because an env key exists.
// Every integration tracks granular verificationState:
//   not_configured | configured_unverified | connected_verified |
//   auth_failed | rate_limited | unavailable | simulated
// Real connectivity checks persist in SQLite (`integration_checks`) with
// timestamp, latency and diagnostics. Every mutating action passes through the
// central server-side permission gate (`executeAuthorized` / `enforceWrapTools`).
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { ToolsInput } from "@mastra/core/agent";
import type { IntegrationStatus, IntegrationStatusBadge, IntegrationVerificationState } from "@/lib/shared/types";
import { listIntegrationChecks, saveIntegrationCheck, type IntegrationCheckRecord } from "./db";
import { publish } from "./bus";

export type { IntegrationStatus };

function stateToBadge(state: IntegrationVerificationState): IntegrationStatusBadge {
  switch (state) {
    case "connected_verified":
      return "LIVE";
    case "configured_unverified":
      return "CONFIGURED_UNVERIFIED";
    case "not_configured":
      return "NOT_CONFIGURED";
    case "auth_failed":
      return "AUTH_FAILED";
    case "rate_limited":
      return "RATE_LIMITED";
    case "unavailable":
      return "UNAVAILABLE";
    case "simulated":
      return "MOCK";
  }
}

function buildStatus(
  id: IntegrationStatus["id"],
  label: string,
  configured: boolean,
  envKeys: string[],
  abilities: string[],
  check?: IntegrationCheckRecord,
  options?: { simulatedWhenUnconfigured?: boolean; codeImplemented?: boolean; unconfiguredDetail?: string },
): IntegrationStatus {
  let state: IntegrationVerificationState;
  if (!configured) {
    state = options?.simulatedWhenUnconfigured ? "simulated" : "not_configured";
  } else if (check) {
    state = check.verificationState;
  } else {
    // Key/config exists, but NO real connectivity check has succeeded yet.
    state = "configured_unverified";
  }
  return {
    id,
    label,
    status: stateToBadge(state),
    verificationState: state,
    codeImplemented: options?.codeImplemented ?? true,
    envKeys,
    abilities,
    lastCheckedAt: configured ? check?.checkedAt : undefined,
    lastVerifiedAt: configured ? check?.lastVerifiedAt : undefined,
    detail: configured
      ? (check?.detail ?? "Credentials detected in environment — run Verify to confirm live connectivity.")
      : options?.unconfiguredDetail,
    lastError: configured ? check?.lastError : undefined,
    latencyMs: configured ? check?.latencyMs : undefined,
  };
}

/** Synchronous snapshot (no DB check hydration). Marks configured integrations
 * strictly as CONFIGURED_UNVERIFIED — never LIVE solely from env keys. */
export function integrationStatuses(checks?: Map<string, IntegrationCheckRecord>, mcpServerCount = 0): IntegrationStatus[] {
  const github = Boolean(process.env.GITHUB_TOKEN);
  const notion = Boolean(process.env.NOTION_TOKEN);
  const slack = Boolean(process.env.SLACK_BOT_TOKEN);
  const composio = Boolean(process.env.COMPOSIO_API_KEY);
  const mcpConfigured = mcpServerCount > 0 || Boolean(checks?.get("mcp")?.lastVerifiedAt);

  return [
    buildStatus(
      "github",
      "GitHub",
      github,
      ["GITHUB_TOKEN"],
      [
        "Inspect repository metadata & branch structure",
        "List repository files and read source files",
        "Retrieve open/closed issues",
        "Create an issue (approval-gated)",
      ],
      checks?.get("github"),
      { unconfiguredDetail: "Set GITHUB_TOKEN to inspect private repos or run authenticated checks (public reads may still be rate-limited)." },
    ),
    buildStatus(
      "notion",
      "Notion",
      notion,
      ["NOTION_TOKEN", "NOTION_PAGE_ID (optional default)"],
      [
        "Search shared pages and databases",
        "Read page block content",
        "Append test note block (approval-gated)",
        "Post a page comment (approval-gated)",
      ],
      checks?.get("notion"),
      { unconfiguredDetail: "Set NOTION_TOKEN and share a disposable target page with the integration." },
    ),
    buildStatus(
      "mcp",
      "MCP Servers (stdio & HTTP)",
      mcpConfigured,
      [],
      [
        "Dynamic tool discovery via @mastra/mcp",
        "Bounded local stdio filesystem server (explicitly permitted directories only)",
        "Remote HTTPS streamable-HTTP MCP servers with bearer auth",
        "Approval-gated execution for all mutating or unclassified MCP tools",
      ],
      checks?.get("mcp"),
      { unconfiguredDetail: "No MCP server registered yet. Add a bounded local stdio filesystem server or HTTPS endpoint and run Test." },
    ),
    buildStatus(
      "slack",
      "Slack (optional)",
      slack,
      ["SLACK_BOT_TOKEN"],
      ["List visible channels", "Post a channel message (approval-gated)"],
      checks?.get("slack"),
      { unconfiguredDetail: "Optional integration. Set SLACK_BOT_TOKEN to enable." },
    ),
    buildStatus(
      "composio",
      "Composio Connected Apps (optional)",
      composio,
      ["COMPOSIO_API_KEY"],
      ["OAuth access to Slack, GitHub, Gmail, Notion and 1,000+ toolkits (approval-gated)"],
      checks?.get("composio"),
      { unconfiguredDetail: "Optional integration. Set COMPOSIO_API_KEY to connect OAuth apps." },
    ),
    buildStatus(
      "gmail",
      "Gmail (via Composio)",
      composio,
      composio ? ["COMPOSIO_API_KEY"] : [],
      composio ? ["Read and draft Gmail via Composio (approval-gated)"] : ["No standalone Gmail tool shipped; connect Composio for live Gmail"],
      composio ? checks?.get("composio") : undefined,
      {
        simulatedWhenUnconfigured: true,
        codeImplemented: composio,
        unconfiguredDetail: "Email drafting works locally via the Email Drafting skill; live Gmail requires Composio.",
      },
    ),
  ];
}

/** Hydrated integration statuses including persisted last verification checks and registered MCP count. */
export async function integrationStatusesAsync(): Promise<IntegrationStatus[]> {
  const { listServers } = await import("./mcp-servers");
  const [checks, servers] = await Promise.all([listIntegrationChecks(), listServers()]);
  return integrationStatuses(checks, servers.length);
}

/** Run a genuine, read-only connectivity verification check for an integration
 * and persist the verified/failed state (never leaks secrets or writes externally). */
export async function verifyIntegration(id: IntegrationStatus["id"]): Promise<IntegrationStatus> {
  const checkedAt = new Date().toISOString();
  const prev = (await listIntegrationChecks()).get(id);
  const saveAndReturn = async (record: IntegrationCheckRecord) => {
    await saveIntegrationCheck(record);
    publish({ type: "integrations-changed" });
    const all = await integrationStatusesAsync();
    return all.find((s) => s.id === id)!;
  };

  if (id === "github") {
    const token = process.env.GITHUB_TOKEN ?? "";
    if (!token) {
      return (await integrationStatusesAsync()).find((s) => s.id === "github")!;
    }
    const t0 = Date.now();
    try {
      const res = await fetch(`${GITHUB_API}/rate_limit`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "Nexora-OpenCrewBot/2.0" },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return saveAndReturn({ id, verificationState: "auth_failed", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: `GitHub HTTP ${res.status} — token rejected or lacks permission.` });
      }
      if (res.status === 429) {
        return saveAndReturn({ id, verificationState: "rate_limited", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: "GitHub HTTP 429 — rate limit exceeded." });
      }
      if (!res.ok) {
        return saveAndReturn({ id, verificationState: "unavailable", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: `GitHub HTTP ${res.status} ${res.statusText}` });
      }
      const data = (await res.json()) as { resources?: { core?: { remaining?: number; limit?: number } } };
      const rem = data.resources?.core?.remaining;
      const lim = data.resources?.core?.limit;
      return saveAndReturn({
        id,
        verificationState: "connected_verified",
        checkedAt,
        lastVerifiedAt: checkedAt,
        latencyMs,
        detail: rem !== undefined && lim !== undefined ? `Verified via /rate_limit (${rem}/${lim} core requests remaining).` : "Verified against api.github.com.",
      });
    } catch (err) {
      return saveAndReturn({
        id,
        verificationState: "unavailable",
        checkedAt,
        lastVerifiedAt: prev?.lastVerifiedAt,
        latencyMs: Date.now() - t0,
        lastError: err instanceof Error ? err.message.slice(0, 180) : String(err),
      });
    }
  }

  if (id === "notion") {
    const token = process.env.NOTION_TOKEN ?? "";
    if (!token) return (await integrationStatusesAsync()).find((s) => s.id === "notion")!;
    const t0 = Date.now();
    try {
      const res = await fetch(`${NOTION_API}/users/me`, {
        headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION, "User-Agent": "Nexora-OpenCrewBot/2.0" },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return saveAndReturn({ id, verificationState: "auth_failed", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: `Notion HTTP ${res.status} — invalid integration token.` });
      }
      if (res.status === 429) {
        return saveAndReturn({ id, verificationState: "rate_limited", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: "Notion HTTP 429 — rate limited." });
      }
      if (!res.ok) {
        return saveAndReturn({ id, verificationState: "unavailable", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: `Notion HTTP ${res.status} ${res.statusText}` });
      }
      const me = (await res.json()) as { name?: string; type?: string };
      return saveAndReturn({
        id,
        verificationState: "connected_verified",
        checkedAt,
        lastVerifiedAt: checkedAt,
        latencyMs,
        detail: `Verified Notion ${me.type ?? "bot"} integration (${me.name ?? "unnamed"}).`,
      });
    } catch (err) {
      return saveAndReturn({
        id,
        verificationState: "unavailable",
        checkedAt,
        lastVerifiedAt: prev?.lastVerifiedAt,
        latencyMs: Date.now() - t0,
        lastError: err instanceof Error ? err.message.slice(0, 180) : String(err),
      });
    }
  }

  if (id === "slack") {
    const token = process.env.SLACK_BOT_TOKEN ?? "";
    if (!token) return (await integrationStatusesAsync()).find((s) => s.id === "slack")!;
    const t0 = Date.now();
    try {
      const res = await fetch(`${SLACK_API}/auth.test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 429) {
        return saveAndReturn({ id, verificationState: "rate_limited", checkedAt, lastVerifiedAt: prev?.lastVerifiedAt, latencyMs, lastError: "Slack HTTP 429 — rate limited." });
      }
      const data = (await res.json()) as { ok?: boolean; error?: string; team?: string };
      if (!res.ok || !data.ok) {
        return saveAndReturn({
          id,
          verificationState: data.error === "invalid_auth" || data.error === "token_revoked" ? "auth_failed" : "unavailable",
          checkedAt,
          lastVerifiedAt: prev?.lastVerifiedAt,
          latencyMs,
          lastError: `Slack auth.test failed: ${data.error ?? res.statusText}`,
        });
      }
      return saveAndReturn({
        id,
        verificationState: "connected_verified",
        checkedAt,
        lastVerifiedAt: checkedAt,
        latencyMs,
        detail: `Verified Slack workspace (${data.team ?? "connected"}).`,
      });
    } catch (err) {
      return saveAndReturn({
        id,
        verificationState: "unavailable",
        checkedAt,
        lastVerifiedAt: prev?.lastVerifiedAt,
        latencyMs: Date.now() - t0,
        lastError: err instanceof Error ? err.message.slice(0, 180) : String(err),
      });
    }
  }

  if (id === "mcp") {
    const { listServers, testServer } = await import("./mcp-servers");
    const servers = await listServers();
    if (!servers.length) {
      return (await integrationStatusesAsync()).find((s) => s.id === "mcp")!;
    }
    const t0 = Date.now();
    let totalTools = 0;
    const okServers: string[] = [];
    const errors: string[] = [];
    for (const s of servers) {
      try {
        const res = await testServer(s.id);
        totalTools += res.tools;
        okServers.push(`${s.name} (${res.tools})`);
      } catch (err) {
        errors.push(`${s.name}: ${err instanceof Error ? err.message.slice(0, 80) : String(err)}`);
      }
    }
    const latencyMs = Date.now() - t0;
    if (okServers.length > 0) {
      return saveAndReturn({
        id: "mcp",
        verificationState: "connected_verified",
        checkedAt,
        lastVerifiedAt: checkedAt,
        latencyMs,
        detail: `Discovered ${totalTools} tool(s) across ${okServers.join(", ")}.`,
        lastError: errors.length ? errors.join("; ") : undefined,
      });
    }
    return saveAndReturn({
      id: "mcp",
      verificationState: "unavailable",
      checkedAt,
      lastVerifiedAt: prev?.lastVerifiedAt,
      latencyMs,
      lastError: errors.join("; ").slice(0, 220),
    });
  }

  return (await integrationStatusesAsync()).find((s) => s.id === id)!;
}

// ── real tool factories ─────────────────────────────────────────────────

const TIMEOUT_MS = 20_000;

async function api<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Nexora-OpenCrewBot/2.0",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${new URL(url).host} ${res.status}: ${text.slice(0, 300) || res.statusText}`);
  }
  return (res.status === 204 ? {} : ((await res.json()) as T)) as T;
}

export const GITHUB_API = "https://api.github.com";

export async function githubInspectRepo(owner: string, repo: string, path = "") {
  const token = process.env.GITHUB_TOKEN ?? "";
  const [meta, issues, contents] = await Promise.all([
    api<Record<string, unknown>>(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token),
    api<unknown[]>(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=15`, token),
    api<unknown>(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURI(path)}`, token),
  ]);
  return {
    fullName: meta.full_name,
    description: meta.description,
    defaultBranch: meta.default_branch,
    language: meta.language,
    stars: meta.stargazers_count,
    openIssues: meta.open_issues_count,
    license: (meta.license as { spdx_id?: string } | null)?.spdx_id ?? null,
    isFork: meta.fork,
    accessedAt: new Date().toISOString(),
    issues: (issues as Array<{ number: number; title: string; state: string; html_url: string; pull_request?: unknown }>)
      .filter((i) => !i.pull_request)
      .slice(0, 10)
      .map((i) => ({ number: i.number, title: i.title, state: i.state, url: i.html_url })),
    files: Array.isArray(contents)
      ? (contents as Array<{ name: string; path: string; type: string; size?: number }>).map((f) => ({
          name: f.name,
          path: f.path,
          type: f.type,
          size: f.size,
        }))
      : [],
  };
}

export function githubTools(): ToolsInput {
  const token = process.env.GITHUB_TOKEN ?? "";
  return {
    github_get_repo: createTool({
      id: "github_get_repo",
      description: "Get a GitHub repository's metadata: description, language, stars, open issues, default branch, license.",
      inputSchema: z.object({ owner: z.string(), repo: z.string() }),
      execute: async ({ owner, repo }) => api(`${GITHUB_API}/repos/${owner}/${repo}`, token),
    }),
    github_list_files: createTool({
      id: "github_list_files",
      description: "List files and directories inside a GitHub repository path.",
      inputSchema: z.object({ owner: z.string(), repo: z.string(), path: z.string().default(""), ref: z.string().optional() }),
      execute: async ({ owner, repo, path, ref }) => {
        const data = await api<Array<{ name: string; path: string; type: string; size?: number }>>(
          `${GITHUB_API}/repos/${owner}/${repo}/contents/${encodeURI(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
          token,
        );
        return Array.isArray(data) ? data.map((f) => ({ name: f.name, path: f.path, type: f.type, size: f.size })) : data;
      },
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
      description: "Read one source file from a GitHub repository (base64-decoded).",
      inputSchema: z.object({ owner: z.string(), repo: z.string(), path: z.string(), ref: z.string().optional() }),
      execute: async ({ owner, repo, path, ref }) => {
        const data = await api<{ content?: string; encoding?: string; size?: number; html_url?: string }>(
          `${GITHUB_API}/repos/${owner}/${repo}/contents/${encodeURI(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
          token,
        );
        if (data.encoding === "base64" && data.content) {
          return { path, size: data.size, url: data.html_url, content: Buffer.from(data.content, "base64").toString("utf8").slice(0, 20_000) };
        }
        return { path, size: data.size, content: "(empty, directory, or too large)" };
      },
    }),
    github_create_issue: createTool({
      id: "github_create_issue",
      description: "Create a GitHub issue. External write — requires explicit human approval.",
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
      "User-Agent": "Nexora-OpenCrewBot/2.0",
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
        const data = await notionApi<{
          results: Array<{
            id: string;
            object: string;
            url?: string;
            properties?: Record<string, { title?: Array<{ plain_text?: string }>; Name?: Array<{ plain_text?: string }> }>;
          }>;
        }>("/search", token, { method: "POST", body: JSON.stringify({ query, page_size: limit }) });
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
    notion_append_block: createTool({
      id: "notion_append_block",
      description: "Append a paragraph text block to a Notion page. External write — requires explicit human approval.",
      inputSchema: z.object({ page_id: z.string().min(1), text: z.string().min(1) }),
      execute: async ({ page_id, text }) => notionAppendTextBlock(page_id, text),
    }),
    notion_create_comment: createTool({
      id: "notion_create_comment",
      description: "Comment on a Notion page. External write — requires explicit human approval.",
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

export interface NotionPageSnapshot {
  pageId: string;
  title: string;
  url?: string;
  blocks: number;
  text: string;
  accessedAt: string;
}

export async function notionReadPage(pageId: string): Promise<NotionPageSnapshot> {
  const token = notionToken();
  const page = await notionApi<{
    url?: string;
    properties?: Record<string, { title?: Array<{ plain_text?: string }>; Name?: Array<{ plain_text?: string }> }>;
  }>(`/pages/${pageId}`, token);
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
    accessedAt: new Date().toISOString(),
  };
}

/** Append one paragraph block — callers MUST gate via executeAuthorized first. */
export async function notionAppendTextBlock(pageId: string, text: string): Promise<{ blockId: string }> {
  const token = notionToken();
  const data = await notionApi<{ results?: Array<{ id: string }>; id?: string }>(`/blocks/${pageId}/children`, token, {
    method: "PATCH",
    body: JSON.stringify({
      children: [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: text.slice(0, 1900) } }] } }],
    }),
  });
  return { blockId: data.results?.[0]?.id ?? data.id ?? "unknown" };
}

export const SLACK_API = "https://slack.com/api";

export function slackTools(): ToolsInput {
  const token = process.env.SLACK_BOT_TOKEN ?? "";
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${SLACK_API}/${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8", "User-Agent": "Nexora-OpenCrewBot/2.0" },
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
      description: "Post a message to a Slack channel. External write — requires explicit human approval.",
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

export function directToolsFor(connections: string[]): { tools: ToolsInput; capabilities: string[] } {
  const tools: ToolsInput = {};
  const capabilities: string[] = [];
  if (connections.includes("direct:github") && process.env.GITHUB_TOKEN) {
    Object.assign(tools, githubTools());
    capabilities.push(
      "Use GitHub (github_* tools): inspect repos, list files, read source files and issues; creating an issue requires explicit human approval.",
    );
  }
  if (connections.includes("direct:notion") && process.env.NOTION_TOKEN) {
    Object.assign(tools, notionTools());
    capabilities.push("Use Notion (notion_* tools): search and read pages; appending blocks or commenting requires explicit human approval.");
  }
  if (connections.includes("direct:slack") && process.env.SLACK_BOT_TOKEN) {
    Object.assign(tools, slackTools());
    capabilities.push("Use Slack (slack_* tools): list channels; posting messages requires explicit human approval.");
  }
  return { tools, capabilities };
}

export const DIRECT_INTEGRATION_IDS = ["direct:github", "direct:notion", "direct:slack"];
