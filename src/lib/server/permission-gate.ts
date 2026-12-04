// The permission gate (PRD module G). One place every external or sensitive
// action passes through: tools wrapped here can't run without a decision.
// Levels (FR-G1): ask_first — every sensitive action asks; controlled —
// read-only flows freely, sensitive tools ask unless the bot's allow-list
// covers them; full — nothing asks. Every decision lands in an append-only
// audit log (FR-G2), pending asks live in a persisted queue that survives a
// restart, and a rejected action is never executed (FR-G3, spy-tested).
import { randomUUID } from "node:crypto";
import type { PendingApproval, PermissionLevel } from "@/lib/shared/types";
import { appendAudit, getApproval, listAudit, saveApproval } from "./db";
import { publish } from "./bus";

export type GateDecision = "allow" | "ask" | "deny";

export interface GateRequest {
  botId?: string;
  botName?: string;
  tool: string;
  args?: unknown;
  level: PermissionLevel;
  allowList?: string[];
  /** Overrides requestApproval's default wait. */
  timeoutMs?: number;
  /** Linked orchestration task/run, when parking a plan task. */
  taskId?: string;
  runId?: string;
  conversationId?: string;
}

export interface GateVerdict {
  decision: GateDecision;
  reason: string;
  /** Set when decision === "ask": the approval to resolve. */
  approvalId?: string;
}

// ── classification ──────────────────────────────────────────────────────

/** Tool prefixes that only look things up. Mirrors tools.ts's category logic
 * so the gate and the chat approval cards agree on what counts as sensitive. */
const READ_ONLY_PATTERNS = [
  /^(web_search|web_fetch|read_page|crawl_site|ask_user|execute_typescript)$/,
  /^memory_/,
  /_?(get|list|search|read|fetch|find|view|show|describe|lookup|query)(_|$)/,
  /^COMPOSIO_(SEARCH_TOOLS|GET_TOOL_SCHEMAS|MANAGE_CONNECTIONS)/,
  /browser_(snapshot|screenshot|scroll|wait|tabs|close|get_|read|extract|console)/,
];

/** True when a tool call only reads, i.e. it can never change anything outside the app. */
export function isReadOnly(tool: string): boolean {
  const name = tool.toLowerCase();
  return READ_ONLY_PATTERNS.some((p) => p.test(name)) && !/write|send|create|delete|update|post|reply|add_?(issue|comment|pr)|merge|push|invite/i.test(tool);
}

/** The three levels, evaluated in one place (FR-G1). */
export function evaluate(request: GateRequest): GateVerdict {
  const { tool, level } = request;
  if (isReadOnly(tool)) return { decision: "allow", reason: "read-only" };
  if (level === "full") return { decision: "allow", reason: "full access" };
  if (level === "controlled") {
    const allowed = (request.allowList ?? []).some((prefix) => tool === prefix || tool.startsWith(prefix));
    if (allowed) return { decision: "allow", reason: "on the bot's allow-list (controlled)" };
    return { decision: "ask", reason: "sensitive tool outside the controlled allow-list" };
  }
  return { decision: "ask", reason: "ask_first: every sensitive action asks" };
}

// ── the gate: decide, queue, audit ──────────────────────────────────────

export function argsPreview(args: unknown, max = 300): string | undefined {
  if (args === undefined || args === null) return undefined;
  let text: string;
  try {
    text = typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    text = String(args);
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Ask the person and wait for the decision (or a timeout). Resolves to the
 * final verdict: approved → allow, rejected/timed out → deny. The caller MUST
 * NOT run the action on deny. */
export async function requestApproval(request: GateRequest, timeoutMs = request.timeoutMs ?? 10 * 60_000): Promise<GateVerdict> {
  const approval: PendingApproval = {
    id: randomUUID().slice(0, 8),
    botId: request.botId,
    botName: request.botName,
    tool: request.tool,
    preview: previewFor(request.tool, request.args),
    argsPreview: argsPreview(request.args),
    level: request.level,
    status: "pending",
    taskId: request.taskId,
    runId: request.runId,
    conversationId: request.conversationId,
    requestedAt: new Date().toISOString(),
  };
  await saveApproval(approval);
  await audit({ ...approval, decision: "asked", decidedBy: "gate", result: "waiting for the person" });
  publish({ type: "approvals-changed" });

  const verdict = await waitForDecision(approval.id, timeoutMs);
  return verdict;
}

function previewFor(tool: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const interesting = ["url", "query", "channel", "to", "title", "name", "text", "message", "repo", "owner", "database_id", "id", "path"];
  const parts = interesting.filter((k) => a[k] !== undefined).map((k) => `${k}: ${String(a[k]).slice(0, 80)}`);
  return parts.length ? `${tool} — ${parts.join(", ")}` : tool;
}

function waitForDecision(approvalId: string, timeoutMs: number): Promise<GateVerdict> {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = async () => {
      for (;;) {
        if (Date.now() - started > timeoutMs) {
          await expireApproval(approvalId);
          resolve({ decision: "deny", reason: "approval timed out; the action did not run", approvalId });
          return;
        }
        const row = await getApproval(approvalId);
        if (row?.status === "approved") {
          resolve({ decision: "allow", reason: `approved by ${row.decidedBy ?? "the person"}`, approvalId });
          return;
        }
        if (row?.status === "rejected") {
          resolve({ decision: "deny", reason: `rejected by ${row.decidedBy ?? "the person"}: ${row.reason ?? "no reason given"}`, approvalId });
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    };
    void poll();
  });
}

/** Approve or reject a queued request. Rejected actions never run (FR-G3):
 * the waiter above resolves to deny and the wrapped tool returns an error. */
export async function resolveApproval(id: string, approved: boolean, decidedBy: string, reason?: string): Promise<PendingApproval | null> {
  const row = await getApproval(id);
  if (!row || row.status !== "pending") return null;
  const next: PendingApproval = {
    ...row,
    status: approved ? "approved" : "rejected",
    decidedAt: new Date().toISOString(),
    decidedBy,
    reason,
  };
  await saveApproval(next);
  await audit({
    ...next,
    decision: approved ? "approved" : "rejected",
    decidedBy,
    result: approved ? "the action may run" : "the action did NOT run",
  });
  publish({ type: "approvals-changed" });
  return next;
}

async function expireApproval(id: string): Promise<void> {
  const row = await getApproval(id);
  if (!row || row.status !== "pending") return;
  const next = { ...row, status: "expired" as const, decidedAt: new Date().toISOString(), decidedBy: "timeout" };
  await saveApproval(next);
  await audit({ ...next, decision: "expired", decidedBy: "timeout", result: "the action did NOT run" });
  publish({ type: "approvals-changed" });
}

// ── audit log (append-only, FR-G2) ──────────────────────────────────────

interface AuditInput {
  at?: string;
  botId?: string;
  botName?: string;
  tool: string;
  preview?: string;
  argsPreview?: string;
  decision: string;
  decidedBy: string;
  result: string;
  runId?: string;
  taskId?: string;
}

export async function audit(entry: AuditInput): Promise<void> {
  await appendAudit({
    at: entry.at ?? new Date().toISOString(),
    actor: entry.botName ? `${entry.botName}${entry.botId ? ` (${entry.botId})` : ""}` : (entry.botId ?? "system"),
    action: entry.tool,
    target: entry.preview,
    argsPreview: entry.argsPreview,
    decision: entry.decision,
    decidedBy: entry.decidedBy,
    result: entry.result,
  });
}

export async function auditLog(limit = 200) {
  return listAudit(limit);
}

// ── tool wrapper: every sensitive tool call funnels through here ────────

export interface GateResult {
  blocked: boolean;
  reason?: string;
  approvalId?: string;
}

/** Decide + audit without waiting (used where the caller handles asking itself,
 * e.g. Mastra's in-chat approval cards). */
export function checkAndAudit(request: GateRequest): GateResult {
  const verdict = evaluate(request);
  void audit({
    botId: request.botId,
    botName: request.botName,
    tool: request.tool,
    preview: previewFor(request.tool, request.args),
    argsPreview: argsPreview(request.args),
    decision: verdict.decision,
    decidedBy: "gate",
    result: verdict.decision === "allow" ? "allowed" : verdict.decision === "ask" ? "queued for the person" : "denied",
    runId: request.runId,
    taskId: request.taskId,
  });
  if (verdict.decision === "ask") {
    // Register the persisted queue entry even when chat shows the card, so the
    // Approval Centre shows it and a restart can't lose it.
    void queueApproval(request);
  }
  return { blocked: verdict.decision === "deny", reason: verdict.reason };
}

async function queueApproval(request: GateRequest): Promise<string> {
  const approval: PendingApproval = {
    id: randomUUID().slice(0, 8),
    botId: request.botId,
    botName: request.botName,
    tool: request.tool,
    preview: previewFor(request.tool, request.args),
    argsPreview: argsPreview(request.args),
    level: request.level,
    status: "pending",
    taskId: request.taskId,
    runId: request.runId,
    conversationId: request.conversationId,
    requestedAt: new Date().toISOString(),
  };
  await saveApproval(approval);
  publish({ type: "approvals-changed" });
  return approval.id;
}

/** The gate verdict for an orchestration task's sensitive action: asks the
 * person and waits. Used by the task executor for needs_approval tasks. */
export async function gateTaskAction(request: GateRequest): Promise<GateResult> {
  const verdict = evaluate(request);
  if (verdict.decision === "allow") {
    await audit({
      botId: request.botId,
      botName: request.botName,
      tool: request.tool,
      preview: previewFor(request.tool, request.args),
      argsPreview: argsPreview(request.args),
      decision: "allowed",
      decidedBy: "gate",
      result: verdict.reason,
      runId: request.runId,
      taskId: request.taskId,
    });
    return { blocked: false, reason: verdict.reason };
  }
  const final = await requestApproval(request);
  return { blocked: final.decision !== "allow", reason: final.reason, approvalId: final.approvalId };
}

// ── audit wrapper for real connector tools (MCP, Composio) ──────────────

export interface ToolOwner {
  botId: string;
  botName: string;
  level: PermissionLevel;
  allowList?: string[];
}

/** Wrap every sensitive connector tool so each real external call is audited.
 * When execute is reached, Mastra's category policy has already let it through
 * (the person approved the chat card, or the bot has full access) — the audit
 * records who decided what. Read-only tools pass through untouched. */
export function auditWrapTools<T extends Record<string, unknown>>(tools: T, owner: ToolOwner): T {
  for (const [name, tool] of Object.entries(tools)) {
    const anyTool = tool as { execute?: (...args: unknown[]) => Promise<unknown> };
    if (typeof anyTool?.execute !== "function") continue;
    const original = anyTool.execute.bind(tool);
    anyTool.execute = async (...args: unknown[]) => {
      if (!isReadOnly(name)) {
        await audit({
          botId: owner.botId,
          botName: owner.botName,
          tool: name,
          preview: previewFor(name, args[0]),
          argsPreview: argsPreview(args[0]),
          decision: "allowed",
          decidedBy: owner.level === "full" ? "full access" : "approved via chat",
          result: "executed",
        });
      }
      return original(...args);
    };
  }
  return tools;
}
