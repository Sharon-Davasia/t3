// Central Server-Side Permission Enforcement Boundary (Module G).
//
// Security properties:
// 1. Explicit ToolMetadata registry describing capability (read/write/execute),
//    scope (local/external), sensitivity, resource scope, required permission,
//    and side effects. Unknown tools FAIL CLOSED (require explicit approval).
// 2. Global policy deny-list (including env NEXORA_DENIED_TOOLS /
//    OPENCREWBOT_DENIED_TOOLS) that even `full` access CANNOT bypass.
// 3. Exact cryptographic SHA-256 argument binding (`argsHash`) over agent +
//    tool + canonicalized args + destination + task + run + attemptId.
//    Modifying approved arguments invalidates the approval and requires a new one.
// 4. Atomic SQLite compare-and-swap transitions (`transitionApprovalAtomic`) so
//    concurrent approve/reject requests cannot conflict or double-resolve.
// 5. Single-use approval consumption (`approved` -> `consumed`), rejecting
//    expired, rejected, cancelled, or already-consumed approvals.
// 6. Enforceable wrapper (`enforceWrapTools` / `auditWrapTools`): checks policy
//    and consumes a bound approval BEFORE calling `original(...args)`, and
//    audits the actual execution result ONLY AFTER the external call returns.
// 7. Secret redaction across previews, argument summaries, and audit logs.
import { createHash, randomUUID } from "node:crypto";
import type { PendingApproval, PermissionLevel, ToolMetadata } from "@/lib/shared/types";
import {
  appendAudit,
  findApprovalByToolCall,
  getApproval,
  listAudit,
  saveApproval,
  transitionApprovalAtomic,
} from "./db";
import { AuthorizationError } from "./errors";
import { publish } from "./bus";
import { redactSecrets } from "./memory-files";

export type GateDecision = "allow" | "ask" | "deny";

export interface GateRequest {
  botId?: string;
  botName?: string;
  tool: string;
  args?: unknown;
  level: PermissionLevel;
  allowList?: string[];
  /** Explicit target resource / destination override. */
  destination?: string;
  /** Overrides requestApproval's default wait/expiry. */
  timeoutMs?: number;
  /** Linked orchestration task/run/attempt, when gating a task action. */
  taskId?: string;
  runId?: string;
  attemptId?: string;
  /** Linked chat conversation & Mastra toolCallId (unified approval decision). */
  conversationId?: string;
  toolCallId?: string;
}

export interface GateVerdict {
  decision: GateDecision;
  reason: string;
  metadata: ToolMetadata;
  /** Set when decision === "ask" or after queuing/resolving. */
  approvalId?: string;
  argsHash?: string;
}

// ── global deny-list (cannot be bypassed even in `full` access mode) ────

const BUILTIN_DENIED_TOOLS = new Set([
  "shell_exec",
  "exec_shell",
  "run_shell",
  "system_exec",
  "rm_rf",
  "eval_host",
  "filesystem_delete_root",
  "env_read_secrets",
  "dump_env",
  "git_force_push",
  "drop_database",
]);

export function deniedToolSet(): Set<string> {
  const extra = `${process.env.NEXORA_DENIED_TOOLS ?? ""},${process.env.OPENCREWBOT_DENIED_TOOLS ?? ""}`
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...BUILTIN_DENIED_TOOLS, ...extra]);
}

// ── explicit tool metadata registry (replaces unsafe broad regexes) ─────

const EXPLICIT_TOOL_METADATA: Record<string, Omit<ToolMetadata, "name" | "known">> = {
  // Public web research (read-only, SSRF-protected)
  web_search: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "public web search endpoints",
    requiredPermission: "none",
    sideEffects: "Read-only public search query",
  },
  web_fetch: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "public http(s) URLs (private/loopback blocked)",
    requiredPermission: "none",
    sideEffects: "Read-only HTTP GET request",
  },
  read_page: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "public web pages via Tavily extract",
    requiredPermission: "none",
    sideEffects: "Read-only page extraction",
  },
  crawl_site: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "public site crawl via Tavily",
    requiredPermission: "none",
    sideEffects: "Read-only multi-page crawl",
  },
  ask_user: {
    capability: "read",
    scope: "local",
    sensitivity: "low",
    resourceScope: "local conversation UI",
    requiredPermission: "none",
    sideEffects: "Suspends turn to display a question card to the user",
  },
  // Local deterministic analytics (inside data/uploads & data/charts)
  analyze_data: {
    capability: "read",
    scope: "local",
    sensitivity: "low",
    resourceScope: "data/uploads (read) and data/charts (SVG output)",
    requiredPermission: "none",
    sideEffects: "Writes local SVG chart inside data/charts; no external calls",
  },
  // Local Markdown memory (secret-redacted, path-confined to data/workspaces/<botId>)
  memory_add: {
    capability: "write",
    scope: "local",
    sensitivity: "low",
    resourceScope: "data/workspaces/<botId>/MEMORY.md",
    requiredPermission: "none",
    sideEffects: "Appends secret-redacted Markdown provenance entry locally",
  },
  memory_edit: {
    capability: "write",
    scope: "local",
    sensitivity: "low",
    resourceScope: "data/workspaces/<botId>/MEMORY.md",
    requiredPermission: "none",
    sideEffects: "Updates matching text in local bot MEMORY.md",
  },
  // Isolated QuickJS WebAssembly sandbox (no filesystem, no network except host tools)
  execute_typescript: {
    capability: "execute",
    scope: "local",
    sensitivity: "medium",
    resourceScope: "QuickJS WASM isolate (128 MB RAM, 60s timeout, no FS/net)",
    requiredPermission: "controlled_allow",
    sideEffects: "Executes sandboxed TypeScript inside QuickJS WASM isolate",
  },
  // Direct GitHub integration
  github_get_repo: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.github.com repository metadata",
    requiredPermission: "none",
    sideEffects: "Read-only GitHub API GET",
  },
  github_list_issues: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.github.com repository issues",
    requiredPermission: "none",
    sideEffects: "Read-only GitHub API GET",
  },
  github_list_files: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.github.com repository directory tree",
    requiredPermission: "none",
    sideEffects: "Read-only GitHub API GET",
  },
  github_read_file: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.github.com repository source file",
    requiredPermission: "none",
    sideEffects: "Read-only GitHub API GET",
  },
  github_create_issue: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "api.github.com repository issues (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Creates a public/private issue on the external GitHub repository",
  },
  // Direct Notion integration
  notion_search: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.notion.com shared pages/databases",
    requiredPermission: "none",
    sideEffects: "Read-only Notion workspace search",
  },
  notion_read_page: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "api.notion.com shared page blocks",
    requiredPermission: "none",
    sideEffects: "Read-only Notion API GET",
  },
  notion_create_comment: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "api.notion.com page comments (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Posts a persistent comment onto an external Notion page",
  },
  notion_append_block: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "api.notion.com page blocks (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Appends a persistent content block to an external Notion page",
  },
  notion_create_page: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "api.notion.com workspace pages (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Creates a new page in an external Notion workspace",
  },
  // Direct Slack integration
  slack_list_channels: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "slack.com visible channels metadata",
    requiredPermission: "none",
    sideEffects: "Read-only Slack API lookup",
  },
  slack_post_message: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "slack.com channel messages (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Publishes a message visible to members of the Slack channel",
  },
  slack_send_message: {
    capability: "write",
    scope: "external",
    sensitivity: "high",
    resourceScope: "slack.com channel/DM messages (mutation)",
    requiredPermission: "explicit_approval",
    sideEffects: "Sends a Slack message externally",
  },
  // Composio discovery (read-only) vs execution (sensitive)
  COMPOSIO_SEARCH_TOOLS: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "Composio action catalog",
    requiredPermission: "none",
    sideEffects: "Read-only action discovery",
  },
  COMPOSIO_GET_TOOL_SCHEMAS: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "Composio action schemas",
    requiredPermission: "none",
    sideEffects: "Read-only schema lookup",
  },
  COMPOSIO_MANAGE_CONNECTIONS: {
    capability: "read",
    scope: "external",
    sensitivity: "medium",
    resourceScope: "Composio connection state",
    requiredPermission: "none",
    sideEffects: "Checks OAuth connection status",
  },
  COMPOSIO_MULTI_EXECUTE_TOOL: {
    capability: "execute",
    scope: "external",
    sensitivity: "critical",
    resourceScope: "External connected SaaS apps via Composio",
    requiredPermission: "explicit_approval",
    sideEffects: "Executes real actions on user's connected third-party accounts",
  },
  // Browser read-only inspection vs interactive mutation
  browser_snapshot: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "Active cloud browser DOM snapshot",
    requiredPermission: "none",
    sideEffects: "Captures current page accessibility snapshot",
  },
  browser_screenshot: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "Active cloud browser viewport",
    requiredPermission: "none",
    sideEffects: "Captures viewport screenshot",
  },
  browser_scroll: {
    capability: "read",
    scope: "external",
    sensitivity: "low",
    resourceScope: "Active cloud browser viewport",
    requiredPermission: "none",
    sideEffects: "Scrolls viewport only",
  },
  browser_wait: {
    capability: "read",
    scope: "local",
    sensitivity: "low",
    resourceScope: "Active cloud browser timer",
    requiredPermission: "none",
    sideEffects: "Waits for element/timeout",
  },
  browser_tabs: {
    capability: "read",
    scope: "local",
    sensitivity: "low",
    resourceScope: "Active cloud browser tab list",
    requiredPermission: "none",
    sideEffects: "Lists open tabs",
  },
  browser_close: {
    capability: "write",
    scope: "local",
    sensitivity: "low",
    resourceScope: "Active cloud browser session",
    requiredPermission: "none",
    sideEffects: "Closes browser session",
  },
  browser_console: {
    capability: "read",
    scope: "local",
    sensitivity: "low",
    resourceScope: "Active cloud browser console",
    requiredPermission: "none",
    sideEffects: "Reads browser console logs",
  },
};

const STRICT_WRITE_VERBS =
  /(^|_)(write|send|create|delete|remove|rm|unlink|update|edit|patch|put|post|reply|comment|append|move|rename|copy|mkdir|merge|push|commit|invite|publish|tweet|email|dispatch|trigger|execute|run|shell|eval|drop|truncate|grant|revoke|install)(_|$)/i;

const STRICT_MCP_READ_VERBS =
  /^(get|list|search|read|fetch|find|view|show|describe|lookup|query|directory_tree|list_allowed_directories)(_|$)/i;

/** Look up explicit ToolMetadata for any tool. Unknown tools FAIL CLOSED (explicit_approval). */
export function classifyTool(tool: string): ToolMetadata {
  const lower = tool.toLowerCase();
  if (deniedToolSet().has(lower)) {
    return {
      name: tool,
      capability: "execute",
      scope: "external",
      sensitivity: "critical",
      resourceScope: "blocked by global security policy",
      requiredPermission: "denied",
      sideEffects: "Explicitly forbidden by global deny-list; cannot be granted even in Full Access",
      known: true,
    };
  }
  const exact = EXPLICIT_TOOL_METADATA[tool] ?? EXPLICIT_TOOL_METADATA[lower];
  if (exact) return { name: tool, ...exact, known: true };

  // Dynamic MCP server tools (prefixed `mcp_<serverId>_<action>`): only
  // explicitly read-only action verbs without any write verb pass as read-only;
  // every other MCP tool fails closed to explicit_approval.
  if (lower.startsWith("mcp_")) {
    const action = lower.split("_").slice(2).join("_");
    if (action && STRICT_MCP_READ_VERBS.test(action) && !STRICT_WRITE_VERBS.test(action)) {
      return {
        name: tool,
        capability: "read",
        scope: "external",
        sensitivity: "low",
        resourceScope: `MCP server (${lower.split("_")[1] ?? "unknown"}) read-only action`,
        requiredPermission: "none",
        sideEffects: "Read-only MCP tool lookup",
        known: true,
      };
    }
    return {
      name: tool,
      capability: "write",
      scope: "external",
      sensitivity: "high",
      resourceScope: `MCP server (${lower.split("_")[1] ?? "unknown"}) mutating/unclassified action`,
      requiredPermission: "explicit_approval",
      sideEffects: "May mutate files or external systems via MCP server",
      known: false,
    };
  }

  // Browser tools outside the explicit read-only set (e.g. navigate, click, type, submit)
  if (lower.startsWith("browser_")) {
    if (/^browser_(get_|read_|extract_)/.test(lower) && !STRICT_WRITE_VERBS.test(lower)) {
      return {
        name: tool,
        capability: "read",
        scope: "external",
        sensitivity: "low",
        resourceScope: "Active cloud browser content",
        requiredPermission: "none",
        sideEffects: "Reads text/attributes from active browser page",
        known: true,
      };
    }
    return {
      name: tool,
      capability: "execute",
      scope: "external",
      sensitivity: "high",
      resourceScope: "Interactive cloud browser action",
      requiredPermission: "explicit_approval",
      sideEffects: "Interacts with live websites (navigation, clicks, form inputs)",
      known: true,
    };
  }

  // Dynamic Gmail / Composio / Slack / GitHub / Notion actions not explicitly allow-listed above
  if (lower.startsWith("composio_") || /^(github|notion|slack|gmail)_/.test(lower)) {
    return {
      name: tool,
      capability: "write",
      scope: "external",
      sensitivity: "high",
      resourceScope: "External connected service",
      requiredPermission: "explicit_approval",
      sideEffects: "External service mutation or unclassified connector action",
      known: false,
    };
  }

  // Orchestration task gate marker (`task:...`)
  if (lower.startsWith("task:")) {
    return {
      name: tool,
      capability: "execute",
      scope: "external",
      sensitivity: "high",
      resourceScope: "Orchestrated task marked sensitive",
      requiredPermission: "explicit_approval",
      sideEffects: "Executes an orchestrated task flagged for human approval",
      known: true,
    };
  }

  // Fail closed for ALL unknown tools.
  return {
    name: tool,
    capability: "execute",
    scope: "external",
    sensitivity: "high",
    resourceScope: "unclassified tool (fail-closed default)",
    requiredPermission: "explicit_approval",
    sideEffects: "Unregistered tool; blocked pending explicit human approval",
    known: false,
  };
}

/** List all explicitly registered tools for the Skills/Tools & Governance UI. */
export function listToolMetadata(): ToolMetadata[] {
  return Object.entries(EXPLICIT_TOOL_METADATA).map(([name, meta]) => ({ name, ...meta, known: true }));
}

/** True ONLY when the tool requires no approval (read-only lookup or path-confined local memory/chart). */
export function isReadOnly(tool: string): boolean {
  const meta = classifyTool(tool);
  return meta.requiredPermission === "none";
}

function isAllowListed(tool: string, allowList?: string[]): boolean {
  if (!allowList?.length) return false;
  return allowList.some((entry) => {
    const clean = entry.trim();
    // Never allow a blank or global wildcard entry to silently grant everything.
    if (!clean || clean === "*" || clean.length < 2) return false;
    return tool === clean || tool.startsWith(clean);
  });
}

/** Evaluate the three mandatory permission levels + global deny-list in one place. */
export function evaluate(request: GateRequest): GateVerdict {
  const meta = classifyTool(request.tool);
  if (meta.requiredPermission === "denied") {
    return {
      decision: "deny",
      reason: `Blocked by global security policy: "${request.tool}" is on the denied tools list (even under Full Access).`,
      metadata: meta,
    };
  }
  if (meta.requiredPermission === "none") {
    return { decision: "allow", reason: `${meta.capability} (${meta.resourceScope})`, metadata: meta };
  }
  if (request.level === "full") {
    return { decision: "allow", reason: "full access (permitted tool; not on global deny-list)", metadata: meta };
  }
  if (request.level === "controlled") {
    if (meta.requiredPermission === "controlled_allow" || isAllowListed(request.tool, request.allowList)) {
      return { decision: "allow", reason: "pre-approved under controlled access policy", metadata: meta };
    }
    return {
      decision: "ask",
      reason: meta.known
        ? "sensitive tool outside the agent's controlled allow-list"
        : "unknown tool (fail-closed): requires explicit approval",
      metadata: meta,
    };
  }
  // ask_first: every external or sensitive action requires explicit approval.
  return {
    decision: "ask",
    reason: meta.known
      ? "ask_first: every external or sensitive action requires explicit approval"
      : "ask_first + unknown tool (fail-closed): requires explicit approval",
    metadata: meta,
  };
}

// ── canonical serialization & cryptographic argument binding ────────────

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function extractDestination(tool: string, args: unknown, explicit?: string): string {
  if (explicit?.trim()) return redactSecrets(explicit.trim()).slice(0, 160);
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (a.owner && a.repo) return `github:${String(a.owner)}/${String(a.repo)}`;
  if (a.page_id || a.pageId) return `notion:page/${String(a.page_id ?? a.pageId)}`;
  if (a.database_id) return `notion:db/${String(a.database_id)}`;
  if (a.channel) return `slack:${String(a.channel)}`;
  if (a.to) return `recipient:${String(a.to)}`;
  if (a.url) return `url:${redactSecrets(String(a.url)).slice(0, 120)}`;
  if (a.path) return `path:${String(a.path).slice(0, 120)}`;
  if (a.file) return `file:${String(a.file).slice(0, 120)}`;
  return classifyTool(tool).resourceScope;
}

export interface ApprovalBinding {
  botId?: string;
  tool: string;
  args?: unknown;
  destination?: string;
  taskId?: string;
  runId?: string;
  attemptId?: string;
}

/** Deterministic SHA-256 digest binding an approval to the exact agent, tool,
 * arguments, destination, task/run, and execution attempt. */
export function computeArgsHash(binding: ApprovalBinding): string {
  const destination = extractDestination(binding.tool, binding.args, binding.destination);
  const payload = canonicalJson({
    botId: binding.botId ?? "",
    tool: binding.tool,
    args: binding.args ?? null,
    destination,
    taskId: binding.taskId ?? "",
    runId: binding.runId ?? "",
    attemptId: binding.attemptId ?? "",
  });
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 32);
}

// ── previews with mandatory secret redaction ────────────────────────────

export function argsPreview(args: unknown, max = 360): string | undefined {
  if (args === undefined || args === null) return undefined;
  let text: string;
  try {
    text = typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    text = String(args);
  }
  const clean = redactSecrets(text);
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function previewFor(tool: string, args: unknown): string {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const interesting = ["owner", "repo", "pageId", "page_id", "channel", "to", "url", "query", "title", "name", "text", "message", "database_id", "id", "path"];
  const parts = interesting
    .filter((k) => a[k] !== undefined && a[k] !== "")
    .map((k) => `${k}: ${redactSecrets(String(a[k])).slice(0, 80)}`);
  return parts.length ? `${tool} — ${parts.join(", ")}` : tool;
}

// ── unified queue, atomic resolution, single-use consumption ────────────

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;

/** Create and persist a pending approval bound to exact arguments & destination. */
export async function createPendingApproval(request: GateRequest, ttlMs = request.timeoutMs ?? DEFAULT_APPROVAL_TTL_MS): Promise<PendingApproval> {
  const meta = classifyTool(request.tool);
  const destination = extractDestination(request.tool, request.args, request.destination);
  const argsHash = computeArgsHash({
    botId: request.botId,
    tool: request.tool,
    args: request.args,
    destination,
    taskId: request.taskId,
    runId: request.runId,
    attemptId: request.attemptId,
  });
  const now = Date.now();
  const approval: PendingApproval = {
    id: randomUUID().slice(0, 8),
    botId: request.botId,
    botName: request.botName,
    tool: request.tool,
    preview: previewFor(request.tool, request.args),
    argsPreview: argsPreview(request.args),
    argsHash,
    destination,
    consequences: meta.sideEffects,
    sensitivity: meta.sensitivity,
    level: request.level,
    status: "pending",
    taskId: request.taskId,
    runId: request.runId,
    attemptId: request.attemptId,
    conversationId: request.conversationId,
    toolCallId: request.toolCallId,
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + Math.max(1000, ttlMs)).toISOString(),
  };
  await saveApproval(approval);
  await audit({
    botId: approval.botId,
    botName: approval.botName,
    tool: approval.tool,
    preview: approval.preview,
    argsPreview: approval.argsPreview,
    argsHash: approval.argsHash,
    approvalId: approval.id,
    runId: approval.runId,
    taskId: approval.taskId,
    attemptId: approval.attemptId,
    decision: "asked",
    decidedBy: "gate",
    result: "waiting for human approval",
  });
  publish({ type: "approvals-changed" });
  return approval;
}

/** Register or look up the persisted approval for an in-chat Mastra tool_approval_required card. */
export async function ensureChatApproval(request: GateRequest & { conversationId: string; toolCallId: string }): Promise<PendingApproval> {
  const existing = await findApprovalByToolCall(request.conversationId, request.toolCallId);
  if (existing) return existing;
  return createPendingApproval(request);
}

/** Ask the person and wait for the decision (or timeout/abort). Resolves to
 * the final verdict: approved → allow, rejected/expired/cancelled → deny. */
export async function requestApproval(
  request: GateRequest,
  timeoutMs = request.timeoutMs ?? DEFAULT_APPROVAL_TTL_MS,
  signal?: AbortSignal,
): Promise<GateVerdict> {
  const meta = classifyTool(request.tool);
  const approval = await createPendingApproval(request, timeoutMs);
  return waitForDecision(approval.id, approval.argsHash!, meta, timeoutMs, signal);
}

function waitForDecision(
  approvalId: string,
  argsHash: string,
  metadata: ToolMetadata,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<GateVerdict> {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = async () => {
      for (;;) {
        if (signal?.aborted) {
          await cancelApproval(approvalId, "cancelled while waiting for approval");
          resolve({ decision: "deny", reason: "cancelled while waiting for approval; the action did not run", approvalId, argsHash, metadata });
          return;
        }
        if (Date.now() - started > timeoutMs) {
          await expireApproval(approvalId);
          resolve({ decision: "deny", reason: "approval timed out; the action did not run", approvalId, argsHash, metadata });
          return;
        }
        const row = await getApproval(approvalId);
        if (row?.status === "approved") {
          resolve({ decision: "allow", reason: `approved by ${row.decidedBy ?? "the person"}`, approvalId, argsHash, metadata });
          return;
        }
        if (row?.status === "consumed") {
          resolve({ decision: "deny", reason: "approval already consumed; request a new approval", approvalId, argsHash, metadata });
          return;
        }
        if (row?.status === "rejected") {
          resolve({
            decision: "deny",
            reason: `rejected by ${row.decidedBy ?? "the person"}: ${row.reason ?? "no reason given"}`,
            approvalId,
            argsHash,
            metadata,
          });
          return;
        }
        if (row?.status === "expired" || row?.status === "cancelled") {
          resolve({ decision: "deny", reason: `approval ${row.status}; the action did not run`, approvalId, argsHash, metadata });
          return;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    };
    void poll();
  });
}

/** Atomically approve or reject a queued request. Only ONE concurrent decision can win. */
export async function resolveApproval(
  id: string,
  approved: boolean,
  decidedBy: string,
  reason?: string,
): Promise<PendingApproval | null> {
  const row = await getApproval(id);
  if (!row || row.status !== "pending") return null;
  if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
    await expireApproval(id);
    return null;
  }
  const next: PendingApproval = {
    ...row,
    status: approved ? "approved" : "rejected",
    decidedAt: new Date().toISOString(),
    decidedBy: decidedBy.trim() || "the person",
    reason: reason ? redactSecrets(reason) : undefined,
  };
  const won = await transitionApprovalAtomic(id, "pending", next);
  if (!won) return null; // Concurrent conflicting decision already settled this request.

  if (approved && next.botId && next.argsHash) {
    grantInMemoryToken(next.id, next.botId, next.tool, next.argsHash);
  }
  await audit({
    botId: next.botId,
    botName: next.botName,
    tool: next.tool,
    preview: next.preview,
    argsPreview: next.argsPreview,
    argsHash: next.argsHash,
    approvalId: next.id,
    runId: next.runId,
    taskId: next.taskId,
    attemptId: next.attemptId,
    decision: approved ? "approved" : "rejected",
    decidedBy: next.decidedBy!,
    result: approved ? "approved (pending execution)" : "rejected — the action did NOT run",
  });
  publish({ type: "approvals-changed" });
  return next;
}

export async function expireApproval(id: string): Promise<boolean> {
  const row = await getApproval(id);
  if (!row || row.status !== "pending") return false;
  const next: PendingApproval = {
    ...row,
    status: "expired",
    decidedAt: new Date().toISOString(),
    decidedBy: "timeout",
  };
  const won = await transitionApprovalAtomic(id, "pending", next);
  if (!won) return false;
  await audit({
    botId: next.botId,
    botName: next.botName,
    tool: next.tool,
    preview: next.preview,
    argsPreview: next.argsPreview,
    argsHash: next.argsHash,
    approvalId: next.id,
    runId: next.runId,
    taskId: next.taskId,
    attemptId: next.attemptId,
    decision: "expired",
    decidedBy: "timeout",
    result: "expired — the action did NOT run",
  });
  publish({ type: "approvals-changed" });
  return true;
}

export async function cancelApproval(id: string, reason = "cancelled"): Promise<boolean> {
  const row = await getApproval(id);
  if (!row || row.status !== "pending") return false;
  const next: PendingApproval = {
    ...row,
    status: "cancelled",
    decidedAt: new Date().toISOString(),
    decidedBy: "system",
    reason,
  };
  const won = await transitionApprovalAtomic(id, "pending", next);
  if (!won) return false;
  await audit({
    botId: next.botId,
    botName: next.botName,
    tool: next.tool,
    preview: next.preview,
    argsPreview: next.argsPreview,
    argsHash: next.argsHash,
    approvalId: next.id,
    runId: next.runId,
    taskId: next.taskId,
    attemptId: next.attemptId,
    decision: "cancelled",
    decidedBy: "system",
    result: `cancelled (${reason}) — the action did NOT run`,
  });
  publish({ type: "approvals-changed" });
  return true;
}

/** Verify an approval is still valid, unexpired, matches exact arguments/agent/destination/task/run/attempt,
 * and atomically consume it so it can NEVER be replayed. */
export async function verifyAndConsumeApproval(
  approvalId: string,
  binding: ApprovalBinding,
): Promise<{ ok: true; approval: PendingApproval } | { ok: false; reason: string }> {
  const row = await getApproval(approvalId);
  if (!row) return { ok: false, reason: "Approval record not found." };
  if (row.status === "consumed") return { ok: false, reason: "Approval was already consumed and cannot be reused." };
  if (row.status === "rejected") return { ok: false, reason: "Approval was rejected; execution is forbidden." };
  if (row.status === "expired") return { ok: false, reason: "Approval has expired; request a new approval." };
  if (row.status === "cancelled") return { ok: false, reason: "Approval was cancelled; execution is forbidden." };
  if (row.status !== "approved") return { ok: false, reason: `Approval is still ${row.status}, not approved.` };
  if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
    const expired: PendingApproval = { ...row, status: "expired", reason: "Expired before consumption" };
    await transitionApprovalAtomic(approvalId, "approved", expired);
    return { ok: false, reason: "Approval expired before execution; request a new approval." };
  }
  const expectedHash = computeArgsHash(binding);
  if (row.argsHash && row.argsHash !== expectedHash) {
    await audit({
      botId: binding.botId,
      tool: binding.tool,
      preview: previewFor(binding.tool, binding.args),
      argsPreview: argsPreview(binding.args),
      argsHash: expectedHash,
      approvalId: row.id,
      runId: binding.runId,
      taskId: binding.taskId,
      attemptId: binding.attemptId,
      decision: "denied",
      decidedBy: "gate",
      result: "blocked — action arguments/context changed after approval",
    });
    return {
      ok: false,
      reason: "Action arguments, destination, agent, or execution context changed since approval. A new approval is required.",
    };
  }
  const consumed: PendingApproval = { ...row, status: "consumed", consumedAt: new Date().toISOString() };
  const won = await transitionApprovalAtomic(approvalId, "approved", consumed);
  if (!won) return { ok: false, reason: "Approval was concurrently consumed and cannot be reused." };
  publish({ type: "approvals-changed" });
  return { ok: true, approval: consumed };
}

// ── in-memory pointer to newly approved persisted IDs (DB still enforces consume-once) ─

const g = globalThis as unknown as {
  __nexoraApprovalGrants?: Map<string, string[]>;
};
const grantIndex = (g.__nexoraApprovalGrants ??= new Map<string, string[]>());

function grantKey(botId: string, tool: string, argsHash: string): string {
  return `${botId}|${tool}|${argsHash}`;
}

function grantInMemoryToken(approvalId: string, botId: string, tool: string, argsHash: string): void {
  const k = grantKey(botId, tool, argsHash);
  grantIndex.set(k, [...(grantIndex.get(k) ?? []), approvalId]);
}

function popGrantedApprovalId(botId: string, tool: string, argsHash: string): string | undefined {
  const k = grantKey(botId, tool, argsHash);
  const list = grantIndex.get(k);
  if (!list?.length) return undefined;
  const id = list.shift();
  if (!list.length) grantIndex.delete(k);
  return id;
}

// ── audit log (append-only, secret-redacted) ────────────────────────────

interface AuditInput {
  at?: string;
  botId?: string;
  botName?: string;
  tool: string;
  preview?: string;
  argsPreview?: string;
  argsHash?: string;
  approvalId?: string;
  runId?: string;
  taskId?: string;
  attemptId?: string;
  decision: string;
  decidedBy: string;
  result: string;
}

export async function audit(entry: AuditInput): Promise<void> {
  await appendAudit({
    at: entry.at ?? new Date().toISOString(),
    actor: entry.botName ? `${entry.botName}${entry.botId ? ` (${entry.botId})` : ""}` : (entry.botId ?? "system"),
    action: entry.tool,
    target: entry.preview ? redactSecrets(entry.preview) : undefined,
    argsPreview: entry.argsPreview ? redactSecrets(entry.argsPreview) : undefined,
    argsHash: entry.argsHash,
    approvalId: entry.approvalId,
    runId: entry.runId,
    taskId: entry.taskId,
    attemptId: entry.attemptId,
    decision: entry.decision,
    decidedBy: entry.decidedBy,
    result: redactSecrets(entry.result),
  });
}

export async function auditLog(limit = 200) {
  return listAudit(limit);
}

// ── gate helpers ────────────────────────────────────────────────────────

export interface GateResult {
  blocked: boolean;
  reason?: string;
  approvalId?: string;
  argsHash?: string;
}

/** Decide + mirror into the persisted queue & audit log. */
export function checkAndAudit(request: GateRequest): GateResult {
  const verdict = evaluate(request);
  const hash = computeArgsHash({
    botId: request.botId,
    tool: request.tool,
    args: request.args,
    destination: request.destination,
    taskId: request.taskId,
    runId: request.runId,
    attemptId: request.attemptId,
  });
  if (verdict.decision === "ask") {
    void createPendingApproval(request);
  } else {
    void audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: verdict.decision,
      decidedBy: "gate",
      result: verdict.decision === "allow" ? `allowed (${verdict.reason})` : `denied (${verdict.reason})`,
    });
  }
  return { blocked: verdict.decision === "deny", reason: verdict.reason, argsHash: hash };
}

/** Blocking authorization check for an external or sensitive action: evaluates
 * policy, queues & awaits approval when required, and returns whether blocked. */
export async function gateTaskAction(request: GateRequest, signal?: AbortSignal): Promise<GateResult> {
  const verdict = evaluate(request);
  const hash = computeArgsHash({
    botId: request.botId,
    tool: request.tool,
    args: request.args,
    destination: request.destination,
    taskId: request.taskId,
    runId: request.runId,
    attemptId: request.attemptId,
  });
  if (verdict.decision === "deny") {
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: "denied",
      decidedBy: "policy",
      result: `${verdict.reason} — the action did NOT run`,
    });
    return { blocked: true, reason: verdict.reason, argsHash: hash };
  }
  if (verdict.decision === "allow") {
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: "allowed",
      decidedBy: "gate",
      result: verdict.reason,
    });
    return { blocked: false, reason: verdict.reason, argsHash: hash };
  }
  const final = await requestApproval(request, request.timeoutMs, signal);
  return { blocked: final.decision !== "allow", reason: final.reason, approvalId: final.approvalId, argsHash: final.argsHash };
}

/** Execute a sensitive side-effecting function ONLY after valid authorization +
 * single-use approval consumption, auditing the real outcome AFTER execution. */
export async function executeAuthorized<T>(
  request: GateRequest,
  fn: () => Promise<T>,
  options?: { approvalId?: string; signal?: AbortSignal },
): Promise<{ ok: true; value: T; approvalId?: string } | { ok: false; reason: string; approvalId?: string }> {
  const verdict = evaluate(request);
  const binding: ApprovalBinding = {
    botId: request.botId,
    tool: request.tool,
    args: request.args,
    destination: request.destination,
    taskId: request.taskId,
    runId: request.runId,
    attemptId: request.attemptId,
  };
  const hash = computeArgsHash(binding);

  if (verdict.decision === "deny") {
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: "denied",
      decidedBy: "policy",
      result: `${verdict.reason} — the action did NOT run`,
    });
    return { ok: false, reason: verdict.reason };
  }

  let consumedApprovalId: string | undefined;
  let decidedBy = "gate";

  if (verdict.decision === "ask") {
    let targetId = options?.approvalId;
    if (!targetId) {
      const wait = await requestApproval(request, request.timeoutMs, options?.signal);
      if (wait.decision !== "allow" || !wait.approvalId) {
        return { ok: false, reason: wait.reason, approvalId: wait.approvalId };
      }
      targetId = wait.approvalId;
    }
    const consumed = await verifyAndConsumeApproval(targetId, binding);
    if (!consumed.ok) {
      return { ok: false, reason: consumed.reason, approvalId: targetId };
    }
    consumedApprovalId = consumed.approval.id;
    decidedBy = consumed.approval.decidedBy ?? "the person";
  } else {
    decidedBy = request.level === "full" ? "full access" : request.level === "controlled" ? "controlled allow-list" : "read-only";
  }

  if (options?.signal?.aborted) {
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      approvalId: consumedApprovalId,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: "cancelled",
      decidedBy: "abort",
      result: "aborted before external call — the action did NOT run",
    });
    return { ok: false, reason: "Aborted before external action executed.", approvalId: consumedApprovalId };
  }

  try {
    const value = await fn();
    // Audit ONLY AFTER the external call succeeds.
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      approvalId: consumedApprovalId,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: "executed",
      decidedBy,
      result: "succeeded",
    });
    return { ok: true, value, approvalId: consumedApprovalId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const ambiguous = /timeout|timed out|abort|econnreset|socket hang up|network/i.test(msg);
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      argsHash: hash,
      approvalId: consumedApprovalId,
      runId: request.runId,
      taskId: request.taskId,
      attemptId: request.attemptId,
      decision: ambiguous ? "ambiguous_failure" : "execution_failed",
      decidedBy,
      result: `failed: ${msg.slice(0, 240)}${ambiguous ? " (reconciliation required before retry)" : ""}`,
    });
    throw err;
  }
}

// ── enforceable server-side wrapper for ALL toolsets ────────────────────

export interface ToolOwner {
  botId: string;
  botName: string;
  level: PermissionLevel;
  allowList?: string[];
  /** Optional dynamic context provider reading the latest bot policy, run/task/attempt/signal. */
  getContext?: () => {
    level?: PermissionLevel;
    allowList?: string[];
    runId?: string;
    taskId?: string;
    attemptId?: string;
    conversationId?: string;
    signal?: AbortSignal;
    /** When true and no pre-bound grant exists, wait on Approval Centre instead of throwing immediately. */
    awaitApproval?: boolean;
    timeoutMs?: number;
  };
}

/** Wrap every tool in a hard server-side authorization boundary.
 * Execution CANNOT happen without passing `evaluate()` and — for `ask` tools —
 * verifying & consuming a bound, single-use persisted approval.
 * Execution results are audited ONLY AFTER the underlying call completes. */
export function enforceWrapTools<T extends Record<string, unknown>>(tools: T, owner: ToolOwner): T {
  for (const [name, tool] of Object.entries(tools)) {
    const anyTool = tool as { execute?: (...args: unknown[]) => Promise<unknown>; __nexoraWrapped?: boolean };
    if (typeof anyTool?.execute !== "function" || anyTool.__nexoraWrapped) continue;
    const original = anyTool.execute.bind(tool);
    anyTool.execute = async (...args: unknown[]) => {
      const ctx = owner.getContext?.() ?? {};
      const level = ctx.level ?? owner.level;
      const allowList = ctx.allowList ?? owner.allowList;
      const toolInput = args[0];

      const request: GateRequest = {
        botId: owner.botId,
        botName: owner.botName,
        tool: name,
        args: toolInput,
        level,
        allowList,
        runId: ctx.runId,
        taskId: ctx.taskId,
        attemptId: ctx.attemptId,
        conversationId: ctx.conversationId,
        timeoutMs: ctx.timeoutMs,
      };
      const verdict = evaluate(request);
      const binding: ApprovalBinding = {
        botId: owner.botId,
        tool: name,
        args: toolInput,
        taskId: ctx.taskId,
        runId: ctx.runId,
        attemptId: ctx.attemptId,
      };
      const hash = computeArgsHash(binding);

      if (ctx.signal?.aborted) {
        await audit({
          botId: owner.botId,
          botName: owner.botName,
          tool: name,
          preview: previewFor(name, toolInput),
          argsPreview: argsPreview(toolInput),
          argsHash: hash,
          runId: ctx.runId,
          taskId: ctx.taskId,
          attemptId: ctx.attemptId,
          decision: "cancelled",
          decidedBy: "abort",
          result: "aborted before tool call — the action did NOT run",
        });
        throw new AuthorizationError(`Tool "${name}" aborted before execution.`);
      }

      if (verdict.decision === "deny") {
        await audit({
          botId: owner.botId,
          botName: owner.botName,
          tool: name,
          preview: previewFor(name, toolInput),
          argsPreview: argsPreview(toolInput),
          argsHash: hash,
          runId: ctx.runId,
          taskId: ctx.taskId,
          attemptId: ctx.attemptId,
          decision: "denied",
          decidedBy: "policy",
          result: `${verdict.reason} — the action did NOT run`,
        });
        throw new AuthorizationError(verdict.reason);
      }

      // Fast path for non-sensitive read-only local/public tools.
      if (verdict.metadata.requiredPermission === "none") {
        return original(...args);
      }

      let approvalId: string | undefined;
      let decidedBy = level === "full" ? "full access" : "controlled allow-list";

      if (verdict.decision === "ask") {
        // Check for a single-use bound approval granted via chat card or Approval Centre.
        let candidateId = popGrantedApprovalId(owner.botId, name, hash);
        // Also support matching approvals granted without attempt/task scoping (direct chat cards).
        if (!candidateId) {
          const fallbackHash = computeArgsHash({ botId: owner.botId, tool: name, args: toolInput });
          candidateId = popGrantedApprovalId(owner.botId, name, fallbackHash);
          if (candidateId) {
            const consumed = await verifyAndConsumeApproval(candidateId, { botId: owner.botId, tool: name, args: toolInput });
            if (!consumed.ok) throw new AuthorizationError(consumed.reason, candidateId);
            approvalId = consumed.approval.id;
            decidedBy = consumed.approval.decidedBy ?? "the person";
          }
        } else {
          const consumed = await verifyAndConsumeApproval(candidateId, binding);
          if (!consumed.ok) throw new AuthorizationError(consumed.reason, candidateId);
          approvalId = consumed.approval.id;
          decidedBy = consumed.approval.decidedBy ?? "the person";
        }

        if (!approvalId) {
          if (ctx.awaitApproval) {
            const waited = await requestApproval(request, ctx.timeoutMs, ctx.signal);
            if (waited.decision !== "allow" || !waited.approvalId) {
              throw new AuthorizationError(waited.reason, waited.approvalId);
            }
            const consumed = await verifyAndConsumeApproval(waited.approvalId, binding);
            if (!consumed.ok) throw new AuthorizationError(consumed.reason, waited.approvalId);
            approvalId = consumed.approval.id;
            decidedBy = consumed.approval.decidedBy ?? "the person";
          } else {
            await audit({
              botId: owner.botId,
              botName: owner.botName,
              tool: name,
              preview: previewFor(name, toolInput),
              argsPreview: argsPreview(toolInput),
              argsHash: hash,
              runId: ctx.runId,
              taskId: ctx.taskId,
              attemptId: ctx.attemptId,
              decision: "denied",
              decidedBy: "gate",
              result: "blocked — no valid bound approval for this sensitive tool call",
            });
            throw new AuthorizationError(
              `Blocked "${name}": no valid approved decision bound to these exact arguments.`,
            );
          }
        }
      }

      // Execute underlying tool and audit the real post-execution outcome.
      try {
        const result = await original(...args);
        await audit({
          botId: owner.botId,
          botName: owner.botName,
          tool: name,
          preview: previewFor(name, toolInput),
          argsPreview: argsPreview(toolInput),
          argsHash: hash,
          approvalId,
          runId: ctx.runId,
          taskId: ctx.taskId,
          attemptId: ctx.attemptId,
          decision: "executed",
          decidedBy,
          result: "succeeded",
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const ambiguous = /timeout|timed out|abort|econnreset|socket hang up|network/i.test(msg);
        await audit({
          botId: owner.botId,
          botName: owner.botName,
          tool: name,
          preview: previewFor(name, toolInput),
          argsPreview: argsPreview(toolInput),
          argsHash: hash,
          approvalId,
          runId: ctx.runId,
          taskId: ctx.taskId,
          attemptId: ctx.attemptId,
          decision: ambiguous ? "ambiguous_failure" : "execution_failed",
          decidedBy,
          result: `failed: ${msg.slice(0, 240)}${ambiguous ? " (reconciliation required)" : ""}`,
        });
        throw err;
      }
    };
    anyTool.__nexoraWrapped = true;
  }
  return tools;
}

/** Backward-compatible alias that now enforces authorization strictly instead of audit-only pass-through. */
export const auditWrapTools = enforceWrapTools;
