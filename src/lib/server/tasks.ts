// Persistent Autonomous Task Execution Engine (Module D).
//
// Core reliability guarantees:
// - Genuine parallel execution of independent DAG tasks up to MAX_PARALLEL,
//   with wall-clock overlap proof computed from persisted timestamps.
// - True AbortSignal propagation + per-attempt generation tokens (`attemptId`)
//   to cancel active work cleanly and reject stale late-arriving results.
// - Explicit retry classification (retryable transient/rate-limit vs
//   non-retryable auth/validation/policy/rejected) + bounded exponential backoff.
// - External side-effecting call tracking & idempotency keys: ambiguous failures
//   after an external dispatch are recorded and NEVER blindly retried.
// - Unified persisted approvals: parking a task creates a PendingApproval row
//   in the Approval Centre; approving/rejecting from either endpoint syncs both.
// - Crash/restart recovery: mid-flight tasks re-queue cleanly (preserving retry
//   counts and completed outputs); `waiting_approval` tasks stay safely parked.
import { randomUUID } from "node:crypto";
import type {
  ConcurrencyEvidence,
  ConcurrencyOverlap,
  DispatchedExternalAction,
  RunBudget,
  RunRecord,
  RunStatus,
  TaskDraft,
  TaskEvent,
  TaskRecord,
  TaskStatus,
} from "@/lib/shared/types";
import {
  claimIdempotencyKey,
  findPendingApprovalByTask,
  finishIdempotencyKey,
  getRunRow,
  getTaskRow,
  listRunRows,
  listTaskRows,
  saveRunRow,
  saveTaskRow,
} from "./db";
import { publish } from "./bus";
import { AuthorizationError } from "./errors";
import { classifyModelError } from "./model-router";
import { OversizedRequestError } from "./inference-budget";

const MAX_PARALLEL = Math.max(1, Number(process.env.OPENCREWBOT_MAX_PARALLEL_TASKS || 4));
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 10_000;
const POLL_MS = 200;

export interface ExecutorContext {
  signal: AbortSignal;
  attemptId: string;
  attemptNumber: number;
  /** True if this attempt has been cancelled, timed out, or superseded. */
  isStale: () => boolean;
  /** Durable checkpoint written to the task record for restart visibility. */
  checkpoint: (label: string) => Promise<void>;
  /** Must be called right before dispatching any external side-effecting call. */
  checkBeforeExternalAction: (tool: string, destination?: string, idempotencyKey?: string) => Promise<{ idempotencyKey: string }>;
  /** Mark an already-dispatched external write outcome (succeeded/failed/ambiguous). */
  recordExternalOutcome: (idempotencyKey: string, status: "succeeded" | "failed" | "ambiguous", note?: string) => Promise<void>;
}

export type ExecutorFn = (task: TaskRecord, ctx: ExecutorContext) => Promise<string>;

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Task timed out after ${ms >= 1000 ? `${Math.round((ms / 1000) * 10) / 10}s` : `${ms}ms`}.`);
    this.name = "TimeoutError";
  }
}

export class AmbiguousExternalError extends Error {
  readonly idempotencyKey: string;
  constructor(message: string, idempotencyKey: string) {
    super(message);
    this.name = "AmbiguousExternalError";
    this.idempotencyKey = idempotencyKey;
  }
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

// ── store wrappers ──────────────────────────────────────────────────────

export async function getTask(id: string): Promise<TaskRecord | null> {
  return getTaskRow(id);
}

export async function listTasks(runId?: string): Promise<TaskRecord[]> {
  return listTaskRows(runId);
}

export async function listRuns(limit = 100): Promise<RunRecord[]> {
  return listRunRows(limit);
}

export async function getRun(id: string): Promise<RunRecord | null> {
  return getRunRow(id);
}

export async function saveRun(run: RunRecord): Promise<void> {
  await saveRunRow(run);
  publish({ type: "runs-changed" });
}

function announce(runId: string) {
  publish({ type: "tasks-changed", runId });
}

async function patchTask(
  id: string,
  patch: Omit<Partial<TaskRecord>, "history"> & { history?: TaskEvent },
): Promise<TaskRecord> {
  const task = await getTaskRow(id);
  if (!task) throw new Error(`Task ${id} disappeared.`);
  const { history, ...rest } = patch;
  const next: TaskRecord = { ...task, ...rest, updatedAt: new Date().toISOString() };
  if (history) next.history = [...task.history, history];
  await saveTaskRow(next);
  announce(next.runId);
  return next;
}

// ── concurrency evidence from real execution timestamps ─────────────────

export function computeConcurrencyEvidence(tasks: TaskRecord[]): ConcurrencyEvidence {
  const intervals = tasks
    .filter((t) => t.startedAt && t.completedAt)
    .map((t) => ({
      id: t.id,
      title: t.title,
      start: new Date(t.startedAt!).getTime(),
      end: new Date(t.completedAt!).getTime(),
    }))
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end >= x.start);

  if (intervals.length === 0) return { maxConcurrent: 0, overlaps: [], verified: false };

  // Sweep line for peak concurrent executions
  const events: Array<{ t: number; d: number }> = [];
  for (const iv of intervals) {
    events.push({ t: iv.start, d: 1 }, { t: iv.end, d: -1 });
  }
  events.sort((a, b) => a.t - b.t || a.d - b.d);
  let cur = 0;
  let maxConcurrent = 0;
  for (const e of events) {
    cur += e.d;
    if (cur > maxConcurrent) maxConcurrent = cur;
  }

  const overlaps: ConcurrencyOverlap[] = [];
  for (let i = 0; i < intervals.length; i++) {
    for (let j = i + 1; j < intervals.length; j++) {
      const from = Math.max(intervals[i].start, intervals[j].start);
      const to = Math.min(intervals[i].end, intervals[j].end);
      if (to > from) {
        overlaps.push({
          taskA: intervals[i].id,
          taskB: intervals[j].id,
          overlapMs: to - from,
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
        });
      }
    }
  }
  return { maxConcurrent, overlaps: overlaps.slice(0, 20), verified: maxConcurrent >= 2 && overlaps.length > 0 };
}

// ── creating runs and tasks ─────────────────────────────────────────────

export async function createRun(input: {
  title: string;
  instruction: string;
  conversationId?: string;
  plan?: unknown;
  planningMode?: RunRecord["planningMode"];
  executionMode?: RunRecord["executionMode"];
  plannerFallbackReason?: string;
  missingSpecialists?: RunRecord["missingSpecialists"];
  routingWarnings?: string[];
  budget?: RunBudget;
  scheduleId?: string;
  occurrenceKey?: string;
}): Promise<RunRecord> {
  const run: RunRecord = {
    id: randomUUID().slice(0, 8),
    title: input.title.trim().slice(0, 120) || "Untitled run",
    instruction: input.instruction,
    status: input.plan ? "running" : "planning",
    planningMode: input.planningMode,
    executionMode: input.executionMode,
    plannerFallbackReason: input.plannerFallbackReason,
    plan: input.plan,
    missingSpecialists: input.missingSpecialists,
    routingWarnings: input.routingWarnings,
    budget: input.budget,
    conversationId: input.conversationId,
    scheduleId: input.scheduleId,
    occurrenceKey: input.occurrenceKey,
    createdAt: new Date().toISOString(),
  };
  await saveRun(run);
  return run;
}

export async function addTasks(runId: string, drafts: TaskDraft[]): Promise<TaskRecord[]> {
  const created: TaskRecord[] = [];
  const now = new Date().toISOString();
  const byKey = new Map<string, string>();
  for (const draft of drafts) {
    const task: TaskRecord = {
      id: randomUUID().slice(0, 8),
      runId,
      planKey: draft.key,
      title: draft.title.trim().slice(0, 200),
      capability: draft.capability,
      agentId: draft.agentId,
      dependsOn: [],
      status: "pending",
      input: draft.input,
      retries: 0,
      attemptCount: 0,
      maxRetries: draft.maxRetries ?? DEFAULT_MAX_RETRIES,
      timeoutMs: draft.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      needsApproval: Boolean(draft.needsApproval),
      skillsRequired: draft.skillsRequired,
      toolsRequired: draft.toolsRequired,
      expectedOutput: draft.expectedOutput,
      revision: draft.revision ?? 0,
      createdAt: now,
      updatedAt: now,
      history: [{ at: now, type: "created", detail: `${draft.capability} → agent ${draft.agentId}` }],
    };
    await saveTaskRow(task);
    created.push(task);
    if (draft.key) byKey.set(draft.key, task.id);
  }
  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i];
    const kept = [...new Set((draft.dependsOn ?? []).map((k) => byKey.get(k) ?? k).filter((id) => created.some((c) => c.id === id)))];
    await patchTask(created[i].id, { dependsOn: kept });
    created[i].dependsOn = kept;
  }
  announce(runId);
  return created;
}

// ── runtime cancellation controllers & attempt tokens ───────────────────

const g = globalThis as unknown as {
  __opencrewbotCancel?: Set<string>;
  __opencrewbotExecutor?: ExecutorFn;
  __opencrewbotDrivers?: Map<string, Promise<RunRecord | null>>;
  __nexoraTaskAborts?: Map<string, { attemptId: string; runId: string; controller: AbortController }>;
  __nexoraRunListeners?: Map<string, Array<(run: RunRecord) => void>>;
};
const cancelledRuns = (g.__opencrewbotCancel ??= new Set());
const taskAborts = (g.__nexoraTaskAborts ??= new Map());
const runListeners = (g.__nexoraRunListeners ??= new Map());

export function registerExecutor(fn: ExecutorFn): void {
  g.__opencrewbotExecutor = fn;
}

/** Subscribe to terminal/state updates of a specific run (used by scheduler to record accurate terminal status). */
export function onRunUpdate(runId: string, fn: (run: RunRecord) => void): () => void {
  const list = runListeners.get(runId) ?? [];
  list.push(fn);
  runListeners.set(runId, list);
  return () => {
    const cur = runListeners.get(runId);
    if (!cur) return;
    const next = cur.filter((x: (run: RunRecord) => void) => x !== fn);
    if (next.length) runListeners.set(runId, next);
    else runListeners.delete(runId);
  };
}

function notifyRunListeners(run: RunRecord) {
  const list = runListeners.get(run.id);
  if (!list) return;
  for (const fn of [...list]) {
    try {
      fn(run);
    } catch {
      // listener error shouldn't affect execution engine
    }
  }
}

function executor(): ExecutorFn {
  return (
    g.__opencrewbotExecutor ??
    (async (task) => {
      throw new Error(`No executor registered; task "${task.title}" cannot run.`);
    })
  );
}

function abortTaskController(taskId: string, reason: string) {
  const active = taskAborts.get(taskId);
  if (active && !active.controller.signal.aborted) {
    active.controller.abort(new Error(reason));
  }
}

/** Cancel a whole run: propagate AbortSignal to all active tasks, invalidate
 * attempt tokens, cancel any linked pending approvals, and persist immediately. */
export async function cancelRun(
  runId: string,
  reason = "Cancelled by the person.",
  options?: { supersede?: boolean },
): Promise<string[]> {
  cancelledRuns.add(runId);
  const run = await getRun(runId);
  const tasks = await listTasks(runId);
  const cancelledIds: string[] = [];
  const { cancelApproval } = await import("./permission-gate");

  for (const task of tasks) {
    if (isTerminal(task.status)) continue;
    abortTaskController(task.id, reason);
    const hasInFlightExternal = (task.externalActions ?? []).some((e) => e.status === "in_flight");
    const externalNote = hasInFlightExternal
      ? " Note: an external call was already dispatched before cancellation; verify remote state before retrying."
      : "";
    if (task.approvalId) await cancelApproval(task.approvalId, reason);
    const linkedApproval = await findPendingApprovalByTask(task.id);
    if (linkedApproval) await cancelApproval(linkedApproval.id, reason);

    await patchTask(task.id, {
      status: "cancelled",
      activeAttemptId: undefined,
      superseded: options?.supersede ? true : task.superseded,
      completedAt: new Date().toISOString(),
      durationMs: task.startedAt ? Math.max(0, Date.now() - new Date(task.startedAt).getTime()) : undefined,
      error: `${reason}${externalNote}`,
      errorKind: hasInFlightExternal ? "ambiguous_external" : "cancelled",
      history: {
        at: new Date().toISOString(),
        type: options?.supersede ? "superseded" : "cancelled",
        detail: `${reason}${externalNote}`,
      },
    });
    cancelledIds.push(task.id);
  }
  if (run && !isTerminalRun(run.status)) {
    const next: RunRecord = {
      ...run,
      status: options?.supersede ? "interrupted" : "cancelled",
      deliverableKind: options?.supersede ? run.deliverableKind : "cancelled",
      completedAt: options?.supersede ? undefined : new Date().toISOString(),
      error: reason,
    };
    await saveRun(next);
    notifyRunListeners(next);
  }
  announce(runId);
  return cancelledIds;
}

/** Cancel a single task and propagate AbortSignal to its live execution.
 * Does NOT unnecessarily cancel unrelated parallel branches in the same run;
 * only tasks depending on this task will fail/cancel as unmet dependencies. */
export async function cancelTask(taskId: string, reason = "Cancelled by the person."): Promise<TaskRecord | null> {
  const task = await getTaskRow(taskId);
  if (!task || isTerminal(task.status)) return task;
  abortTaskController(task.id, reason);
  const { cancelApproval } = await import("./permission-gate");
  if (task.approvalId) await cancelApproval(task.approvalId, reason);
  const linked = await findPendingApprovalByTask(task.id);
  if (linked) await cancelApproval(linked.id, reason);

  const hasInFlightExternal = (task.externalActions ?? []).some((e) => e.status === "in_flight");
  const next = await patchTask(task.id, {
    status: "cancelled",
    activeAttemptId: undefined,
    completedAt: new Date().toISOString(),
    durationMs: task.startedAt ? Math.max(0, Date.now() - new Date(task.startedAt).getTime()) : undefined,
    error: hasInFlightExternal
      ? `${reason} (warning: external action was already dispatched; inspect external resource before retry)`
      : reason,
    errorKind: hasInFlightExternal ? "ambiguous_external" : "cancelled",
    history: { at: new Date().toISOString(), type: "cancelled", detail: reason },
  });
  return next;
}

export const isCancelled = (runId: string) => cancelledRuns.has(runId);

// ── unified approval hand-off (synced with Approval Centre in Module G) ─

/** Approve or reject a parked orchestration task. Synchronizes its linked
 * PendingApproval record if it is still pending, avoiding duplicate audit spam. */
export async function decideTaskApproval(
  taskId: string,
  approved: boolean,
  decidedBy: string,
  reason?: string,
  options?: { fromApprovalId?: string },
): Promise<TaskRecord | null> {
  const task = await getTaskRow(taskId);
  if (!task || task.status !== "waiting_approval") return null;
  const { audit, resolveApproval } = await import("./permission-gate");

  // Keep the Approval Centre record in lockstep if caller invoked /api/tasks directly.
  if (!options?.fromApprovalId) {
    const linked = task.approvalId ?? (await findPendingApprovalByTask(taskId))?.id;
    if (linked) await resolveApproval(linked, approved, decidedBy, reason);
  }

  if (approved) {
    const result = await patchTask(taskId, {
      status: "pending",
      approval: { granted: true, decidedBy, at: new Date().toISOString() },
      history: { at: new Date().toISOString(), type: "approved", detail: `approved by ${decidedBy}` },
    });
    if (!options?.fromApprovalId) {
      await audit({
        botId: task.agentId,
        tool: `task:${task.title}`,
        preview: task.input.slice(0, 160),
        decision: "approved",
        decidedBy,
        result: "task unblocked and queued",
        runId: task.runId,
        taskId: task.id,
      });
    }
    // Wake the run status if no other tasks are waiting_approval.
    const run = await getRun(task.runId);
    if (run && run.status === "waiting_approval") {
      const updatedRun: RunRecord = { ...run, status: "running" };
      await saveRun(updatedRun);
      notifyRunListeners(updatedRun);
    }
    return result;
  }

  const result = await patchTask(taskId, {
    status: "cancelled",
    completedAt: new Date().toISOString(),
    error: reason ?? "Action rejected by the person.",
    errorKind: "cancelled",
    approval: { granted: false, decidedBy, at: new Date().toISOString(), reason },
    history: { at: new Date().toISOString(), type: "rejected", detail: `rejected by ${decidedBy}${reason ? `: ${reason}` : ""}` },
  });
  if (!options?.fromApprovalId) {
    await audit({
      botId: task.agentId,
      tool: `task:${task.title}`,
      preview: task.input.slice(0, 160),
      decision: "rejected",
      decidedBy,
      result: "rejected — the action did NOT run",
      runId: task.runId,
      taskId: task.id,
    });
  }
  return result;
}

/** Reconcile a task whose external write ended in an ambiguous state. */
export async function reconcileExternalAction(
  taskId: string,
  idempotencyKey: string,
  resolution: "confirmed_succeeded" | "confirmed_not_applied",
  note?: string,
): Promise<TaskRecord | null> {
  const task = await getTaskRow(taskId);
  if (!task) return null;
  const actions = (task.externalActions ?? []).map((a) =>
    a.idempotencyKey === idempotencyKey
      ? {
          ...a,
          status: resolution === "confirmed_succeeded" ? ("succeeded" as const) : ("failed" as const),
          reconciled: true,
          note: note ?? resolution,
        }
      : a,
  );
  await finishIdempotencyKey(idempotencyKey, resolution === "confirmed_succeeded" ? "succeeded" : "failed", {
    error: resolution === "confirmed_not_applied" ? note : undefined,
  });
  return patchTask(taskId, {
    externalActions: actions,
    ...(resolution === "confirmed_not_applied" && task.status === "failed" && task.errorKind === "ambiguous_external"
      ? { status: "pending", errorKind: undefined, error: undefined }
      : {}),
    history: {
      at: new Date().toISOString(),
      type: "note",
      detail: `Reconciled external action ${idempotencyKey}: ${resolution}${note ? ` (${note})` : ""}`,
    },
  });
}

// ── error classification for safe retry policy ──────────────────────────

function classifyError(error: unknown, hasInFlightExternal: boolean): { retryable: boolean; kind: NonNullable<TaskRecord["errorKind"]>; status: TaskStatus } {
  if (error instanceof AmbiguousExternalError || hasInFlightExternal) {
    return { retryable: false, kind: "ambiguous_external", status: error instanceof TimeoutError ? "timed_out" : "failed" };
  }
  if (error instanceof TimeoutError) {
    return { retryable: true, kind: "timeout", status: "timed_out" };
  }
  if (error instanceof AuthorizationError || error instanceof OversizedRequestError) {
    return { retryable: false, kind: "non_retryable", status: "failed" };
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (/rejected|denied|unauthorized|forbidden|invalid.?api.?key|budget reached|non-retryable|request too large/i.test(msg)) {
    return { retryable: false, kind: "non_retryable", status: "failed" };
  }
  const modelCls = classifyModelError(msg);
  if (!modelCls.retryable) {
    return { retryable: false, kind: "non_retryable", status: "failed" };
  }
  return { retryable: true, kind: "retryable", status: "failed" };
}

// ── running one attempt with AbortSignal & generation token ─────────────

interface AttemptResult {
  attemptId: string;
  retry: boolean;
  status: TaskStatus;
  errorKind?: TaskRecord["errorKind"];
  output?: string;
  error?: string;
  durationMs: number;
  stale: boolean;
}

async function runAttempt(task: TaskRecord): Promise<AttemptResult> {
  const attemptId = randomUUID().slice(0, 10);
  const attemptNumber = (task.attemptCount ?? task.retries) + 1;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const controller = new AbortController();
  taskAborts.set(task.id, { attemptId, runId: task.runId, controller });

  await patchTask(task.id, {
    status: "running",
    attemptCount: attemptNumber,
    activeAttemptId: attemptId,
    startedAt: task.startedAt ?? startedAt,
    checkpoint: `started attempt ${attemptNumber} (${attemptId})`,
    history: { at: startedAt, type: "started", detail: `attempt ${attemptNumber} (${attemptId})`, attemptId },
  });

  const inFlightKeys = new Set<string>();
  const isStale = () => {
    const active = taskAborts.get(task.id);
    return controller.signal.aborted || isCancelled(task.runId) || active?.attemptId !== attemptId;
  };

  const ctx: ExecutorContext = {
    signal: controller.signal,
    attemptId,
    attemptNumber,
    isStale,
    checkpoint: async (label: string) => {
      if (isStale()) return;
      const cur = await getTaskRow(task.id);
      if (!cur || cur.activeAttemptId !== attemptId || cur.status !== "running") return;
      await patchTask(task.id, {
        checkpoint: label,
        history: { at: new Date().toISOString(), type: "checkpoint", detail: label, attemptId },
      });
    },
    checkBeforeExternalAction: async (tool: string, destination?: string, explicitKey?: string) => {
      // Immediate cancellation/staleness check right before an external side effect.
      const fresh = await getTaskRow(task.id);
      if (isStale() || !fresh || fresh.status !== "running" || fresh.activeAttemptId !== attemptId) {
        throw new AuthorizationError(`Blocked external call "${tool}": task attempt ${attemptId} was cancelled or superseded.`);
      }
      const key = explicitKey ?? `${task.runId}:${task.id}:${tool}:${destination ?? "default"}`;
      const claim = await claimIdempotencyKey(key, tool);
      if (!claim.acquired) {
        const st = claim.existing?.status ?? "unknown";
        if (st === "ambiguous" || st === "in_flight") {
          throw new AmbiguousExternalError(
            `External action "${tool}" (${key}) previously had status "${st}". Reconcile remote state before retrying.`,
            key,
          );
        }
        if (st === "succeeded") {
          throw new AmbiguousExternalError(
            `External action "${tool}" (${key}) already succeeded once (idempotency guard prevented duplicate write).`,
            key,
          );
        }
      }
      inFlightKeys.add(key);
      const record: DispatchedExternalAction = {
        tool,
        idempotencyKey: key,
        destination,
        at: new Date().toISOString(),
        status: "in_flight",
      };
      await patchTask(task.id, {
        externalActions: [...(fresh.externalActions ?? []), record],
        checkpoint: `dispatched external action ${tool} (${key})`,
      });
      return { idempotencyKey: key };
    },
    recordExternalOutcome: async (idempotencyKey: string, status: "succeeded" | "failed" | "ambiguous", note?: string) => {
      inFlightKeys.delete(idempotencyKey);
      await finishIdempotencyKey(idempotencyKey, status, { error: status !== "succeeded" ? note : undefined });
      const fresh = await getTaskRow(task.id);
      if (!fresh) return;
      const updated = (fresh.externalActions ?? []).map((e) =>
        e.idempotencyKey === idempotencyKey ? { ...e, status, note } : e,
      );
      await patchTask(task.id, { externalActions: updated });
    },
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOutFlag = false;
  try {
    const work = Promise.resolve().then(() => executor()(task, ctx));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOutFlag = true;
        const err = new TimeoutError(task.timeoutMs);
        controller.abort(err);
        reject(err);
      }, task.timeoutMs);
    });
    // Also immediately reject the race if cancelRun/cancelTask aborts controller while a non-abort-aware executor hangs.
    const abortPromise = new Promise<never>((_, reject) => {
      if (controller.signal.aborted) {
        reject(controller.signal.reason ?? new Error("Cancelled while running."));
        return;
      }
      controller.signal.addEventListener(
        "abort",
        () => reject(timedOutFlag ? new TimeoutError(task.timeoutMs) : (controller.signal.reason ?? new Error("Cancelled while running."))),
        { once: true },
      );
    });
    // Prevent unhandled rejection when `work` resolves or rejects AFTER timeout/abort!
    work.catch(() => {});

    const output = await Promise.race([work, timeout, abortPromise]);
    const durationMs = Math.max(0, Date.now() - startedMs);

    const current = await getTaskRow(task.id);
    const stale =
      isCancelled(task.runId) ||
      controller.signal.aborted ||
      !current ||
      current.status !== "running" ||
      current.activeAttemptId !== attemptId;
    if (stale) {
      return { attemptId, retry: false, status: "cancelled", errorKind: "cancelled", error: "Cancelled or superseded while running.", durationMs, stale: true };
    }
    return { attemptId, retry: false, status: "succeeded", output: String(output), durationMs, stale: false };
  } catch (error) {
    const durationMs = Math.max(0, Date.now() - startedMs);
    // Any external calls still in_flight when timeout/abort hit become AMBIGUOUS (never blindly retried!).
    const hadInFlightExternal = inFlightKeys.size > 0;
    for (const k of inFlightKeys) {
      await finishIdempotencyKey(k, "ambiguous", {
        error: timedOutFlag
          ? "Timed out after external call was dispatched; provider outcome unknown."
          : "Interrupted after external call was dispatched; provider outcome unknown.",
      });
      const fresh = await getTaskRow(task.id);
      if (fresh) {
        const updated = (fresh.externalActions ?? []).map((e) =>
          e.idempotencyKey === k
            ? { ...e, status: "ambiguous" as const, note: "Provider could not confirm cancellation after dispatch; reconcile before retry." }
            : e,
        );
        await patchTask(task.id, {
          externalActions: updated,
          history: {
            at: new Date().toISOString(),
            type: "ambiguous_external",
            detail: `External action ${k} was already dispatched before ${timedOutFlag ? "timeout" : "error"}; blocked automatic retry pending reconciliation.`,
            attemptId,
          },
        });
      }
    }

    const current = await getTaskRow(task.id);
    if (!timedOutFlag && (isCancelled(task.runId) || current?.status === "cancelled")) {
      return {
        attemptId,
        retry: false,
        status: "cancelled",
        errorKind: hadInFlightExternal ? "ambiguous_external" : "cancelled",
        error: hadInFlightExternal
          ? "Cancelled after external dispatch — inspect remote service state."
          : "Cancelled while running.",
        durationMs,
        stale: current?.activeAttemptId !== attemptId,
      };
    }

    const effectiveError = timedOutFlag ? new TimeoutError(task.timeoutMs) : error;
    const cls = classifyError(effectiveError, hadInFlightExternal);
    const baseMsg = effectiveError instanceof Error ? effectiveError.message : String(effectiveError);
    return {
      attemptId,
      retry: cls.retryable,
      status: cls.status,
      errorKind: cls.kind,
      error: hadInFlightExternal
        ? `${baseMsg} (external write already dispatched — NOT retried automatically; reconcile first)`
        : baseMsg,
      durationMs,
      stale: Boolean(current && current.activeAttemptId && current.activeAttemptId !== attemptId),
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (taskAborts.get(task.id)?.attemptId === attemptId) {
      taskAborts.delete(task.id);
    }
  }
}

// ── the DAG driver ──────────────────────────────────────────────────────

const TERMINAL: TaskStatus[] = ["succeeded", "failed", "cancelled", "timed_out"];
export const isTerminal = (status: TaskStatus) => TERMINAL.includes(status);

function depsSatisfied(task: TaskRecord, tasks: TaskRecord[]): boolean {
  return task.dependsOn.every((depId) => {
    const dep = tasks.find((t) => t.id === depId);
    return !dep || (dep.status === "succeeded" && !dep.superseded);
  });
}

function depFailedTerminally(task: TaskRecord, tasks: TaskRecord[]): boolean {
  return task.dependsOn.some((depId) => {
    const dep = tasks.find((t) => t.id === depId);
    return Boolean(dep && isTerminal(dep.status) && dep.status !== "succeeded");
  });
}

async function finalizeRun(runId: string): Promise<RunRecord | null> {
  const run = await getRun(runId);
  if (!run || isTerminalRun(run.status)) return run;
  const tasks = await listTasks(runId);
  const allDone = tasks.length > 0 && tasks.every((t) => isTerminal(t.status));
  if (!allDone) return null;

  const activeTasks = tasks.filter((t) => !t.superseded);
  const failures = activeTasks.filter((t) => t.status === "failed" || t.status === "timed_out");
  const rejectedOrCancelled = activeTasks.filter((t) => t.status === "cancelled");
  const succeeded = activeTasks.filter((t) => t.status === "succeeded");
  const concurrencyEvidence = computeConcurrencyEvidence(tasks);

  let status: RunStatus;
  let deliverableKind: RunRecord["deliverableKind"];
  let error: string | undefined;

  if (failures.length > 0) {
    // Keep status "failed" when all non-cancelled tasks failed or single-task failure
    // (preserves existing strict contract while flagging partial deliverableKind when some work finished).
    status = succeeded.length > 0 && activeTasks.some((t) => t.capability === "consolidation" && t.status === "succeeded")
      ? "partial"
      : "failed";
    deliverableKind = succeeded.length > 0 ? "partial" : "failed";
    error = `${failures.length} task(s) did not succeed: ${failures.map((t) => `${t.title} (${t.status})`).join(", ")}`;
  } else if (succeeded.length === 0 && rejectedOrCancelled.length > 0) {
    status = "cancelled";
    deliverableKind = "cancelled";
    error = rejectedOrCancelled.map((t) => `${t.title}: ${t.error ?? "cancelled"}`).join("; ").slice(0, 300);
  } else if (rejectedOrCancelled.length > 0 && succeeded.length > 0) {
    // E.g. an optional approval task was rejected while research/drafting succeeded
    const hasRejectedApproval = rejectedOrCancelled.some((t) => t.approval?.granted === false);
    status = hasRejectedApproval ? "partial" : "done";
    deliverableKind = hasRejectedApproval ? "partial" : "complete";
    if (hasRejectedApproval) {
      error = `${rejectedOrCancelled.length} task(s) cancelled/rejected while ${succeeded.length} succeeded.`;
    }
  } else {
    status = "done";
    deliverableKind = "complete";
  }

  const next: RunRecord = {
    ...run,
    status,
    deliverableKind,
    concurrencyEvidence,
    completedAt: new Date().toISOString(),
    error,
  };
  await saveRun(next);
  notifyRunListeners(next);
  announce(runId);
  return next;
}

export const isTerminalRun = (status: RunStatus) => ["done", "partial", "failed", "cancelled"].includes(status);

const drivers = (g.__opencrewbotDrivers ??= new Map());

/** Drive one run to a terminal state. Single active driver per run. */
export function driveRun(runId: string): Promise<RunRecord | null> {
  const existing = drivers.get(runId);
  if (existing) return existing;
  const promise = (async () => {
    try {
      return await drive(runId);
    } finally {
      drivers.delete(runId);
    }
  })();
  drivers.set(runId, promise);
  return promise;
}

async function drive(runId: string): Promise<RunRecord | null> {
  const run = await getRun(runId);
  if (!run) throw new Error(`Run ${runId} doesn't exist.`);
  if (isTerminalRun(run.status)) return run;
  cancelledRuns.delete(runId);
  const runningRun: RunRecord = { ...run, status: "running" };
  await saveRun(runningRun);
  notifyRunListeners(runningRun);

  for (;;) {
    if (isCancelled(runId)) break;
    const tasks = await listTasks(runId);
    if (tasks.every((t) => isTerminal(t.status))) break;

    // Immediately cancel pending tasks whose prerequisites have terminally failed/cancelled.
    let cancelledUnmet = false;
    for (const task of tasks) {
      if (task.status === "pending" && depFailedTerminally(task, tasks)) {
        await patchTask(task.id, {
          status: "cancelled",
          completedAt: new Date().toISOString(),
          error: "Blocked: prerequisite dependency did not succeed.",
          errorKind: "cancelled",
          history: { at: new Date().toISOString(), type: "cancelled", detail: "unmet prerequisite dependency" },
        });
        cancelledUnmet = true;
      }
    }
    if (cancelledUnmet) continue;

    // Park tasks requiring approval AND register them in the central Approval Centre.
    const parking = tasks.filter(
      (t) => t.status === "pending" && t.needsApproval && !t.approval?.granted && depsSatisfied(t, tasks),
    );
    if (parking.length) {
      const { createPendingApproval } = await import("./permission-gate");
      const { getBot } = await import("./db");
      for (const task of parking) {
        const bot = await getBot(task.agentId);
        const existingApproval = task.approvalId
          ? { id: task.approvalId }
          : (await findPendingApprovalByTask(task.id));
        const approval =
          existingApproval ??
          (await createPendingApproval({
            botId: task.agentId,
            botName: bot?.name ?? task.agentId,
            tool: `task:${task.title}`,
            args: { title: task.title, capability: task.capability, input: task.input.slice(0, 400) },
            destination: `run:${runId}/task:${task.id}`,
            level: bot?.approval ?? "ask_first",
            taskId: task.id,
            runId: task.runId,
          }));
        await patchTask(task.id, {
          status: "waiting_approval",
          approvalId: approval.id,
          checkpoint: `waiting for approval (${approval.id})`,
          history: { at: new Date().toISOString(), type: "approval_requested", detail: `approval ${approval.id}` },
        });
      }
      const curRun = await getRun(runId);
      if (curRun && curRun.status === "running") {
        const parkedRun: RunRecord = { ...curRun, status: "waiting_approval" };
        await saveRun(parkedRun);
        notifyRunListeners(parkedRun);
      }
    }

    const freshTasks = parking.length ? await listTasks(runId) : tasks;
    const runnable = freshTasks.filter(
      (t) => t.status === "pending" && (t.approval?.granted || !t.needsApproval) && depsSatisfied(t, freshTasks),
    );

    if (runnable.length === 0) {
      const hasWaiting = freshTasks.some((t) => t.status === "waiting_approval" && t.needsApproval);
      const hasRunning = freshTasks.some((t) => t.status === "running");
      if (!hasWaiting && !hasRunning) {
        const stale = freshTasks.filter((t) => !isTerminal(t.status));
        for (const t of stale) {
          await patchTask(t.id, {
            status: "cancelled",
            completedAt: new Date().toISOString(),
            error: "Dependencies could not be satisfied; task cancelled.",
            errorKind: "cancelled",
            history: { at: new Date().toISOString(), type: "note", detail: "unmet dependencies" },
          });
        }
        break;
      }
      await sleep(POLL_MS);
      continue;
    }

    for (const batch of chunk(runnable, MAX_PARALLEL)) {
      await Promise.all(batch.map((task) => settle(task)));
      if (isCancelled(runId)) break;
    }
  }

  cancelledRuns.delete(runId);
  return finalizeRun(runId);
}

/** Reject late/stale attempt writes using the persisted activeAttemptId generation token. */
export async function commitAttemptResult(task: TaskRecord, result: AttemptResult): Promise<boolean> {
  const current = await getTaskRow(task.id);
  const now = new Date().toISOString();
  if (!current) return false;
  if (result.stale || current.status === "cancelled" || current.superseded || (current.activeAttemptId && current.activeAttemptId !== result.attemptId)) {
    // Late result rejected! Keep authoritative state and record audit trail in task history.
    await patchTask(task.id, {
      history: {
        at: now,
        type: "stale_result_rejected",
        detail: `Discarded late result from attempt ${result.attemptId} (current status: ${current.status})`,
        attemptId: result.attemptId,
      },
    });
    return false;
  }

  if (result.status === "succeeded") {
    await patchTask(task.id, {
      status: "succeeded",
      activeAttemptId: undefined,
      output: result.output,
      error: undefined,
      errorKind: undefined,
      checkpoint: "completed",
      completedAt: now,
      durationMs: result.durationMs,
      history: { at: now, type: "succeeded", detail: `attempt ${result.attemptId} (${result.durationMs}ms)`, attemptId: result.attemptId },
    });
    return true;
  }

  if (result.status === "cancelled") {
    if (!isTerminal(current.status)) {
      await patchTask(task.id, {
        status: "cancelled",
        activeAttemptId: undefined,
        completedAt: now,
        durationMs: result.durationMs,
        error: result.error,
        errorKind: result.errorKind ?? "cancelled",
      });
    }
    return true;
  }

  // Retryable failure or timeout: exponential backoff within maxRetries budget.
  // Non-retryable errors (authorization, validation, ambiguous external write)
  // skip retries and record terminal failure directly.
  if (result.retry && current.retries < current.maxRetries && !isCancelled(task.runId)) {
    const retries = current.retries + 1;
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** (retries - 1), BACKOFF_CAP_MS);
    await patchTask(task.id, {
      status: "pending",
      activeAttemptId: undefined,
      retries,
      error: result.error,
      errorKind: result.errorKind,
      checkpoint: `retry ${retries}/${current.maxRetries} scheduled (${delay}ms)`,
      history: {
        at: now,
        type: result.status === "timed_out" ? "timed_out" : "retry_scheduled",
        detail: `${result.error} → retry ${retries}/${current.maxRetries} in ${delay}ms`,
        attemptId: result.attemptId,
      },
    });
    await sleep(delay);
    return true;
  }

  await patchTask(task.id, {
    status: result.status,
    activeAttemptId: undefined,
    error: result.error,
    errorKind: result.errorKind,
    checkpoint: `terminal ${result.status}`,
    completedAt: now,
    durationMs: result.durationMs,
    history: {
      at: now,
      type: result.status === "timed_out" ? "timed_out" : "failed",
      detail: result.error,
      attemptId: result.attemptId,
    },
  });
  return true;
}

async function settle(task: TaskRecord): Promise<void> {
  const result = await runAttempt(task);
  await commitAttemptResult(task, result);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ── startup recovery (Module D) ─────────────────────────────────────────

/** On boot:
 * - Tasks left `running` when the process died are re-queued to `pending`
 *   (unless they had an in-flight external side-effecting write, which is
 *   marked `failed` / `ambiguous_external` so it is NEVER blindly re-run!).
 * - Tasks in `waiting_approval` remain safely parked and retain their Approval Centre row.
 * - Completed (`succeeded`) tasks retain their outputs intact. */
export async function recoverTasks(): Promise<string[]> {
  const requeued: string[] = [];
  for (const run of await listRunRows(500)) {
    const tasks = await listTasks(run.id);
    let touched = false;
    for (const task of tasks) {
      if (task.status !== "running") continue;
      touched = true;
      const now = new Date().toISOString();
      const inFlightExt = (task.externalActions ?? []).filter((e) => e.status === "in_flight");
      if (inFlightExt.length > 0) {
        const updatedExt = (task.externalActions ?? []).map((e) =>
          e.status === "in_flight"
            ? { ...e, status: "ambiguous" as const, note: "Process restarted while external call was in flight; reconcile before retry." }
            : e,
        );
        for (const e of inFlightExt) {
          await finishIdempotencyKey(e.idempotencyKey, "ambiguous", { error: "Process restarted while in flight." });
        }
        await patchTask(task.id, {
          status: "failed",
          activeAttemptId: undefined,
          completedAt: now,
          externalActions: updatedExt,
          error: "Server restarted during an external write. Outcome is ambiguous — reconcile external state before retrying.",
          errorKind: "ambiguous_external",
          history: { at: now, type: "ambiguous_external", detail: "restart during external write; automatic retry withheld" },
        });
        continue;
      }
      await patchTask(task.id, {
        status: "pending",
        activeAttemptId: undefined,
        error: "Interrupted by a server restart; re-queued safely.",
        checkpoint: "recovered after restart",
        history: { at: now, type: "note", detail: "recovered after restart (prior attempt token cleared)" },
      });
      requeued.push(task.id);
    }
    if (run.status === "running" || run.status === "interrupted" || (touched && !isTerminalRun(run.status))) {
      await saveRun({ ...run, status: "interrupted" });
    }
  }
  return requeued;
}

/** Re-drive every interrupted run (and runs parked on waiting_approval after restart). */
export async function resumeInterruptedRuns(): Promise<RunRecord[]> {
  const resumed: RunRecord[] = [];
  for (const run of await listRunRows(500)) {
    if (run.status !== "interrupted") continue;
    const tasks = await listTasks(run.id);
    if (!tasks.length || tasks.every((t) => isTerminal(t.status))) {
      await finalizeRun(run.id);
      continue;
    }
    resumed.push((await driveRun(run.id)) ?? run);
  }
  return resumed;
}
