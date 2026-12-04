// The execution engine (PRD module D): persistent runs and tasks, a DAG
// driver that runs independent tasks in parallel, retries with backoff,
// timeouts, cancellation, approval parking, and startup recovery. The actual
// work is injected via an ExecutorFn, so the engine stays testable and the
// Chief of Staff (module A) can plug its agent-turn executor in later.
import { randomUUID } from "node:crypto";
import type { RunRecord, RunStatus, TaskDraft, TaskEvent, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { getTaskRow, listRunRows, listTaskRows, saveRunRow, saveTaskRow } from "./db";
import { publish } from "./bus";

const MAX_PARALLEL = Math.max(1, Number(process.env.OPENCREWBOT_MAX_PARALLEL_TASKS || 4));
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 10_000;
const POLL_MS = 300;

export type ExecutorFn = (task: TaskRecord) => Promise<string>;

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Task timed out after ${Math.round(ms / 1000)}s.`);
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
  const rows = await listRunRows(500);
  return rows.find((r) => r.id === id) ?? null;
}

export async function saveRun(run: RunRecord): Promise<void> {
  await saveRunRow(run);
  publish({ type: "runs-changed" });
}

function announce(runId: string) {
  publish({ type: "tasks-changed", runId });
}

async function patchTask(id: string, patch: Omit<Partial<TaskRecord>, "history"> & { history?: TaskEvent }): Promise<TaskRecord> {
  const task = await getTaskRow(id);
  if (!task) throw new Error(`Task ${id} disappeared.`);
  const { history, ...rest } = patch;
  const next: TaskRecord = { ...task, ...rest, updatedAt: new Date().toISOString() };
  if (history) next.history = [...task.history, history];
  await saveTaskRow(next);
  announce(next.runId);
  return next;
}

async function appendHistory(id: string, event: TaskEvent["type"], detail?: string): Promise<void> {
  await patchTask(id, { history: { at: new Date().toISOString(), type: event, detail } });
}

// ── creating runs and tasks ─────────────────────────────────────────────

export async function createRun(input: { title: string; instruction: string; conversationId?: string; plan?: unknown }): Promise<RunRecord> {
  const run: RunRecord = {
    id: randomUUID().slice(0, 8),
    title: input.title.trim().slice(0, 120) || "Untitled run",
    instruction: input.instruction,
    status: input.plan ? "running" : "planning",
    plan: input.plan,
    conversationId: input.conversationId,
    createdAt: new Date().toISOString(),
  };
  await saveRun(run);
  return run;
}

export async function addTasks(runId: string, drafts: TaskDraft[]): Promise<TaskRecord[]> {
  const created: TaskRecord[] = [];
  const now = new Date().toISOString();
  // Phase 1: create every task (deps empty). Phase 2: remap plan-level keys
  // ("t1"…) to the real task ids, so dependency links actually point at tasks.
  const byKey = new Map<string, string>();
  for (const draft of drafts) {
    const task: TaskRecord = {
      id: randomUUID().slice(0, 8),
      runId,
      title: draft.title.trim().slice(0, 200),
      capability: draft.capability,
      agentId: draft.agentId,
      dependsOn: [],
      status: "pending",
      input: draft.input,
      retries: 0,
      maxRetries: draft.maxRetries ?? DEFAULT_MAX_RETRIES,
      timeoutMs: draft.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      needsApproval: Boolean(draft.needsApproval),
      createdAt: now,
      updatedAt: now,
      history: [{ at: now, type: "created", detail: draft.capability }],
    };
    await saveTaskRow(task);
    created.push(task);
    if (draft.key) byKey.set(draft.key, task.id);
  }
  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i];
    // Only deps that map to a task created in this batch are kept; plan
    // validation already rejects unknown ids, and re-plans make fresh keys.
    const kept = [...new Set((draft.dependsOn ?? []).map((k) => byKey.get(k)).filter((id): id is string => Boolean(id)))];
    await patchTask(created[i].id, { dependsOn: kept });
    created[i].dependsOn = kept;
  }
  announce(runId);
  return created;
}

// ── cancellation ────────────────────────────────────────────────────────

const g = globalThis as unknown as {
  __opencrewbotCancel?: Set<string>;
  __opencrewbotExecutor?: ExecutorFn;
  __opencrewbotDrivers?: Map<string, Promise<RunRecord | null>>;
};
const cancelledRuns = (g.__opencrewbotCancel ??= new Set());

/** The executor that actually performs a task (usually an agent turn). The
 * orchestrator registers it once per process; recovery uses it to re-drive. */
export function registerExecutor(fn: ExecutorFn): void {
  g.__opencrewbotExecutor = fn;
}

function executor(): ExecutorFn {
  return (
    g.__opencrewbotExecutor ??
    (async (task) => {
      throw new Error(`No executor registered; task "${task.title}" cannot run.`);
    })
  );
}

/** Cancel a whole run: queued tasks never start, running results are discarded. */
export async function cancelRun(runId: string, reason = "Cancelled by the person."): Promise<void> {
  cancelledRuns.add(runId);
  const run = await getRun(runId);
  const tasks = await listTasks(runId);
  for (const task of tasks) {
    if (isTerminal(task.status)) continue;
    await patchTask(task.id, {
      status: "cancelled",
      completedAt: new Date().toISOString(),
      error: reason,
      history: { at: new Date().toISOString(), type: "cancelled", detail: reason },
    });
  }
  if (run && !isTerminalRun(run.status)) {
    await saveRun({ ...run, status: "cancelled", completedAt: new Date().toISOString(), error: reason });
  }
  announce(runId);
}

/** Cancel one task (and everything that depends on it, by marking the run's driver). */
export async function cancelTask(taskId: string, reason = "Cancelled by the person."): Promise<void> {
  const task = await getTaskRow(taskId);
  if (!task || isTerminal(task.status)) return;
  cancelledRuns.add(task.runId);
  await patchTask(task.id, {
    status: "cancelled",
    completedAt: new Date().toISOString(),
    error: reason,
    history: { at: new Date().toISOString(), type: "cancelled", detail: reason },
  });
}

export const isCancelled = (runId: string) => cancelledRuns.has(runId);

// ── approval hand-off (the queue itself lives in module G) ──────────────

/** A parked task got a decision: approve → runnable again; reject → cancelled.
 * Every decision lands in the append-only audit log (FR-G2). */
export async function decideTaskApproval(taskId: string, approved: boolean, decidedBy: string, reason?: string): Promise<TaskRecord | null> {
  const task = await getTaskRow(taskId);
  if (!task || task.status !== "waiting_approval") return null;
  const { audit } = await import("./permission-gate");
  if (approved) {
    const result = await patchTask(taskId, {
      status: "pending",
      approval: { granted: true, decidedBy, at: new Date().toISOString() },
      history: { at: new Date().toISOString(), type: "approved", detail: `approved by ${decidedBy}` },
    });
    await audit({ botId: task.agentId, tool: `task:${task.title}`, preview: task.input.slice(0, 160), decision: "approved", decidedBy, result: "the task may run", runId: task.runId, taskId: task.id });
    return result;
  }
  const result = await patchTask(taskId, {
    status: "cancelled",
    completedAt: new Date().toISOString(),
    error: reason ?? "Action rejected by the person.",
    approval: { granted: false, decidedBy, at: new Date().toISOString(), reason },
    history: { at: new Date().toISOString(), type: "rejected", detail: `rejected by ${decidedBy}` },
  });
  await audit({ botId: task.agentId, tool: `task:${task.title}`, preview: task.input.slice(0, 160), decision: "rejected", decidedBy, result: "the action did NOT run", runId: task.runId, taskId: task.id });
  return result;
}

// ── running one attempt ────────────────────────────────────────────────

interface AttemptResult {
  retry: boolean;
  status: TaskStatus;
  output?: string;
  error?: string;
}

async function runAttempt(task: TaskRecord): Promise<AttemptResult> {
  await patchTask(task.id, {
    status: "running",
    startedAt: new Date().toISOString(),
    history: { at: new Date().toISOString(), type: "started", detail: `attempt ${task.retries + 1}` },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = executor()(task);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(task.timeoutMs)), task.timeoutMs);
    });
    const output = await Promise.race([work, timeout]);
    if (isCancelled(task.runId)) {
      return { retry: false, status: "cancelled", error: "Cancelled while running." };
    }
    return { retry: false, status: "succeeded", output: String(output) };
  } catch (error) {
    if (isCancelled(task.runId)) {
      return { retry: false, status: "cancelled", error: "Cancelled while running." };
    }
    const timedOut = error instanceof TimeoutError;
    return {
      retry: true,
      status: timedOut ? "timed_out" : "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── the DAG driver ──────────────────────────────────────────────────────

const TERMINAL: TaskStatus[] = ["succeeded", "failed", "cancelled", "timed_out"];
export const isTerminal = (status: TaskStatus) => TERMINAL.includes(status);

function depsSatisfied(task: TaskRecord, tasks: TaskRecord[]): boolean {
  return task.dependsOn.every((depId) => {
    const dep = tasks.find((t) => t.id === depId);
    // A dependency the plan never delivered is treated as satisfied-with-warning;
    // validation (module A) should prevent this.
    return !dep || dep.status === "succeeded";
  });
}

async function finalizeRun(runId: string): Promise<RunRecord | null> {
  const run = await getRun(runId);
  if (!run || isTerminalRun(run.status)) return run;
  const tasks = await listTasks(runId);
  const allDone = tasks.length > 0 && tasks.every((t) => isTerminal(t.status));
  if (!allDone) return null;
  // A run is done when nothing failed outright; cancelled tasks are either
  // interrupted-and-re-planned work or collateral of a failed dependency.
  const failures = tasks.filter((t) => t.status === "failed" || t.status === "timed_out");
  const status: RunStatus = failures.length ? "failed" : "done";
  const error = failures.length
    ? `${failures.length} task(s) did not succeed: ${failures.map((t) => `${t.title} (${t.status})`).join(", ")}`
    : undefined;
  const next: RunRecord = { ...run, status, completedAt: new Date().toISOString(), error };
  await saveRun(next);
  announce(runId);
  return next;
}

export const isTerminalRun = (status: RunStatus) => ["done", "failed", "cancelled"].includes(status);

const drivers = (g.__opencrewbotDrivers ??= new Map());

/** Drive one run to a terminal state. One driver per run at a time: a second
 * call while one is running returns the same promise. Resolves when the run
 * is done/failed/cancelled. */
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
  // A fresh drive clears a stale cancel flag (e.g. set by interruptRun just now).
  cancelledRuns.delete(runId);
  await saveRun({ ...run, status: "running" });

  for (;;) {
    if (isCancelled(runId)) break;
    const tasks = await listTasks(runId);
    if (tasks.every((t) => isTerminal(t.status))) break;

    const runnable = tasks.filter(
      (t) => t.status === "pending" && (t.approval?.granted || !t.needsApproval) && depsSatisfied(t, tasks),
    );
    const parking = tasks.filter((t) => t.status === "pending" && t.needsApproval && !t.approval?.granted);
    for (const task of parking) {
      if (depsSatisfied(task, tasks)) {
        await patchTask(task.id, {
          status: "waiting_approval",
          history: { at: new Date().toISOString(), type: "approval_requested" },
        });
      }
    }
    // Parking changed state; re-loop so the blocked check sees fresh statuses.
    if (parking.length) {
      await sleep(POLL_MS);
      continue;
    }

    if (runnable.length === 0) {
      const blocked = tasks.some(
        (t) => t.status === "running" || (t.status === "waiting_approval" && t.needsApproval),
      );
      // Pending tasks whose deps are already satisfied are waiting on their
      // retry backoff — give them time. Pending tasks whose deps have failed
      // terminally can never run: cancel them, or the driver polls forever.
      const backoffPending = tasks.some(
        (t) => t.status === "pending" && (t.approval?.granted || !t.needsApproval) && depsSatisfied(t, tasks),
      );
      if (!blocked && !backoffPending) {
        const stale = tasks.filter((t) => !isTerminal(t.status));
        for (const t of stale) {
          await patchTask(t.id, {
            status: "cancelled",
            completedAt: new Date().toISOString(),
            error: "Dependencies failed; this task can't run.",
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

/** One attempt of one task; retries are re-scheduled as pending with backoff
 * inside the attempt, and the driver loop picks them up again. */
async function settle(task: TaskRecord): Promise<void> {
  const result = await runAttempt(task);
  const now = new Date().toISOString();
  if (!result.retry) {
    // cancelRun may have marked this task while the work was in flight:
    // a cancelled task keeps its cancelled status and its output is discarded.
    const current = await getTaskRow(task.id);
    if (current && current.status === "cancelled") return;
    if (result.status === "cancelled") {
      if (current && !isTerminal(current.status)) {
        await patchTask(task.id, { status: "cancelled", completedAt: now, error: result.error });
      }
      return;
    }
    await patchTask(task.id, {
      status: "succeeded",
      output: result.output,
      completedAt: now,
      history: { at: now, type: "succeeded" },
    });
    return;
  }

  // Failure or timeout: retry with backoff while budget remains.
  if (task.retries < task.maxRetries && !isCancelled(task.runId)) {
    const retries = task.retries + 1;
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** (retries - 1), BACKOFF_CAP_MS);
    await patchTask(task.id, {
      status: "pending",
      retries,
      error: result.error,
      history: {
        at: now,
        type: result.status === "timed_out" ? "timed_out" : "retry_scheduled",
        detail: `${result.error} → retry ${retries}/${task.maxRetries} in ${delay}ms`,
      },
    });
    await sleep(delay);
    return;
  }
  await patchTask(task.id, {
    status: result.status,
    error: result.error,
    completedAt: now,
    history: { at: now, type: result.status === "timed_out" ? "timed_out" : "failed", detail: result.error },
  });
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ── startup recovery (PRD FR-D3) ────────────────────────────────────────

/** On boot: tasks that were mid-flight when the process died go back to
 * pending (retries preserved); runs re-drive once an executor is registered.
 * waiting_approval tasks stay parked — approvals must survive restarts. */
export async function recoverTasks(): Promise<string[]> {
  const requeued: string[] = [];
  for (const run of await listRunRows(500)) {
    const tasks = await listTasks(run.id);
    for (const task of tasks) {
      if (task.status !== "running") continue;
      const now = new Date().toISOString();
      await patchTask(task.id, {
        status: "pending",
        error: "Interrupted by a server restart; re-queued.",
        history: { at: now, type: "note", detail: "recovered after restart" },
      });
      requeued.push(task.id);
    }
    if (run.status === "running" || run.status === "interrupted") {
      await saveRun({ ...run, status: "interrupted" });
    }
  }
  return requeued;
}

/** Re-drive every interrupted run. Call after registerExecutor on boot. */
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
