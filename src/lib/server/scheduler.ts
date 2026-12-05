// Scheduled Autonomous Workflows (Module I).
//
// Reliability fixes & semantics:
// - NEVER marks a schedule "completed" merely because startRun() returned!
//   Distinguishes: triggered -> planning -> running -> waiting_approval ->
//   completed | partial | failed | cancelled, reflecting the TERMINAL run state.
// - Duplicate prevention via durable SQLite occurrence keys (`schedule_occurrences`
//   with INSERT OR IGNORE on `${scheduleId}:${scheduledFor}`).
// - Overlap prevention (`preventOverlap`, default true): skips launching a new
//   occurrence if the previous run is still active (`planning|running|waiting_approval`).
// - Missed-run behavior on boot: `catch_up_once` (default — fires one occurrence
//   and advances nextRunAt forward, avoiding thundering catch-up bursts) or `skip`.
// - Timezone handling: all timestamps persisted in UTC ISO-8601; `daily`/`weekly`
//   wall-clock anchors use server local clock with explicit `timezone` metadata.
// - Inherits the exact same tool permissions, approval gates, and model budgets
//   as manually launched Chief-of-Staff runs.
import { randomUUID } from "node:crypto";
import type { RunBudget, RunRecord, ScheduleOccurrenceRecord, ScheduleRecord, ScheduleRecurrence, ScheduleRunState } from "@/lib/shared/types";
import {
  claimScheduleOccurrence,
  deleteScheduleRow,
  getRunRow,
  getScheduleRow,
  listScheduleOccurrences,
  listScheduleRows,
  saveScheduleRow,
  updateScheduleOccurrence,
} from "./db";
import { publish } from "./bus";
import { driveRun, isTerminalRun, onRunUpdate } from "./tasks";

const DEFAULT_POLL_MS = Math.max(1000, Number(process.env.SCHEDULER_POLL_MS || 15_000));
const DEFAULT_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// ── recurrence math ─────────────────────────────────────────────────────

export function nextRunAt(recurrence: ScheduleRecurrence, from = new Date()): string {
  const base = new Date(from);
  if (recurrence.kind === "interval") {
    const mins = Math.max(0.05, Number(recurrence.everyMinutes) || 1); // >= 3s for explicit live demos
    return new Date(base.getTime() + Math.round(mins * 60_000)).toISOString();
  }
  const [hours, minutes] = recurrence.atTime.split(":").map(Number);
  const candidate = new Date(base);
  candidate.setHours(hours || 0, minutes || 0, 0, 0);
  if (recurrence.kind === "daily") {
    if (candidate <= base) candidate.setDate(candidate.getDate() + 1);
    return candidate.toISOString();
  }
  const day = candidate.getDay();
  let daysAhead = (recurrence.weekday - day + 7) % 7;
  if (daysAhead === 0 && candidate <= base) daysAhead = 7;
  candidate.setDate(candidate.getDate() + daysAhead);
  return candidate.toISOString();
}

export function isDue(schedule: ScheduleRecord, now = new Date()): boolean {
  return schedule.enabled && new Date(schedule.nextRunAt).getTime() <= now.getTime();
}

export function mapRunStatusToScheduleState(runStatus: RunRecord["status"]): ScheduleRunState {
  switch (runStatus) {
    case "planning":
      return "planning";
    case "running":
    case "interrupted":
      return "running";
    case "waiting_approval":
      return "waiting_approval";
    case "done":
      return "completed";
    case "partial":
      return "partial";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

// ── store ───────────────────────────────────────────────────────────────

export async function listSchedules(): Promise<ScheduleRecord[]> {
  return listScheduleRows();
}

export async function getSchedule(id: string): Promise<ScheduleRecord | null> {
  return getScheduleRow(id);
}

export async function listOccurrences(scheduleId?: string, limit = 100): Promise<ScheduleOccurrenceRecord[]> {
  return listScheduleOccurrences(scheduleId, limit);
}

export async function createSchedule(input: {
  name: string;
  instruction: string;
  recurrence: ScheduleRecurrence;
  conversationId?: string;
  enabled?: boolean;
  timezone?: string;
  missedRunPolicy?: "catch_up_once" | "skip";
  preventOverlap?: boolean;
  budget?: RunBudget;
}): Promise<ScheduleRecord> {
  const schedule: ScheduleRecord = {
    id: randomUUID().slice(0, 8),
    name: input.name.trim().slice(0, 120) || "Scheduled workflow",
    instruction: input.instruction,
    recurrence: input.recurrence,
    enabled: input.enabled ?? true,
    conversationId: input.conversationId,
    timezone: input.timezone ?? DEFAULT_TIMEZONE,
    missedRunPolicy: input.missedRunPolicy ?? "catch_up_once",
    preventOverlap: input.preventOverlap ?? true,
    budget: input.budget,
    nextRunAt: nextRunAt(input.recurrence),
    occurrenceCount: 0,
    createdAt: new Date().toISOString(),
  };
  await saveScheduleRow(schedule);
  publish({ type: "schedules-changed" });
  return schedule;
}

export async function updateSchedule(id: string, patch: Partial<ScheduleRecord>): Promise<ScheduleRecord | null> {
  const existing = await getScheduleRow(id);
  if (!existing) return null;
  const next: ScheduleRecord = { ...existing, ...patch, id: existing.id, createdAt: existing.createdAt };
  if (patch.recurrence && !patch.nextRunAt) next.nextRunAt = nextRunAt(patch.recurrence);
  await saveScheduleRow(next);
  publish({ type: "schedules-changed" });
  return next;
}

export async function deleteSchedule(id: string): Promise<void> {
  await deleteScheduleRow(id);
  publish({ type: "schedules-changed" });
}

// ── lifecycle synchronization with terminal run outcomes ────────────────

async function syncScheduleFromRun(scheduleId: string, occurrenceKey: string, run: RunRecord): Promise<void> {
  const state = mapRunStatusToScheduleState(run.status);
  await updateScheduleOccurrence(occurrenceKey, { runId: run.id, status: state });
  const current = await getScheduleRow(scheduleId);
  if (!current || (current.lastRunId && current.lastRunId !== run.id)) return;
  const terminal = isTerminalRun(run.status);
  await saveScheduleRow({
    ...current,
    lastStatus: state,
    lastError: state === "failed" || state === "partial" || state === "cancelled" ? (run.error ?? undefined) : undefined,
    ...(terminal ? { lastCompletedAt: run.completedAt ?? new Date().toISOString() } : {}),
  });
  publish({ type: "schedules-changed" });
}

function attachRunWatcher(scheduleId: string, occurrenceKey: string, runId: string): void {
  const unsub = onRunUpdate(runId, (run) => {
    void syncScheduleFromRun(scheduleId, occurrenceKey, run).catch(() => {});
    if (isTerminalRun(run.status)) unsub();
  });
  // Also await driveRun completion directly so fast runs that finish before listener fires still reconcile!
  void driveRun(runId)
    .then(async (finalRun) => {
      const { captureDeliverable } = await import("./orchestrator");
      const captured = (await captureDeliverable(runId)) ?? finalRun ?? (await getRunRow(runId));
      if (captured) await syncScheduleFromRun(scheduleId, occurrenceKey, captured);
    })
    .catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      await updateScheduleOccurrence(occurrenceKey, { status: "failed" });
      const cur = await getScheduleRow(scheduleId);
      if (cur && cur.lastRunId === runId) {
        await saveScheduleRow({ ...cur, lastStatus: "failed", lastError: msg, lastCompletedAt: new Date().toISOString() });
        publish({ type: "schedules-changed" });
      }
    })
    .finally(() => unsub());
}

// ── firing due schedules with duplicate + overlap prevention ────────────

const g = globalThis as unknown as {
  __opencrewbotScheduler?: { timer?: ReturnType<typeof setInterval>; inFlight: Set<string> };
};
const schedulerState = (g.__opencrewbotScheduler ??= { inFlight: new Set() });

async function hasActiveOverlap(schedule: ScheduleRecord): Promise<boolean> {
  if (schedule.preventOverlap === false) return false;
  if (!schedule.lastRunId) return false;
  const prev = await getRunRow(schedule.lastRunId);
  if (!prev) return false;
  return !isTerminalRun(prev.status);
}

async function launchOccurrence(
  schedule: ScheduleRecord,
  occurrenceKey: string,
  scheduledFor: string,
  now: Date,
  advanceSchedule: boolean,
): Promise<string | null> {
  // Atomic durable claim prevents duplicate execution across overlapping polls or restarts.
  const claimed = await claimScheduleOccurrence(occurrenceKey, schedule.id, scheduledFor, "triggered");
  if (!claimed) return null;

  // Prevent unintended overlapping executions when the prior run is still active.
  if (await hasActiveOverlap(schedule)) {
    await updateScheduleOccurrence(occurrenceKey, { status: "skipped_overlap" });
    if (advanceSchedule) {
      await saveScheduleRow({
        ...schedule,
        nextRunAt: nextRunAt(schedule.recurrence, now),
        lastError: `Skipped occurrence (${scheduledFor}) because previous run ${schedule.lastRunId} is still active.`,
      });
      publish({ type: "schedules-changed" });
    }
    return null;
  }

  const firedAt = now.toISOString();
  const nextAt = advanceSchedule ? nextRunAt(schedule.recurrence, now) : schedule.nextRunAt;
  await saveScheduleRow({
    ...schedule,
    lastRunAt: firedAt,
    nextRunAt: nextAt,
    lastStatus: "planning",
    lastError: undefined,
    occurrenceCount: (schedule.occurrenceCount ?? 0) + 1,
  });
  await updateScheduleOccurrence(occurrenceKey, { status: "planning" });
  publish({ type: "schedules-changed" });

  try {
    const { startRun } = await import("./orchestrator");
    const { run } = await startRun(schedule.instruction, schedule.conversationId, {
      budget: schedule.budget,
      scheduleId: schedule.id,
      occurrenceKey,
    });
    const cur = (await getScheduleRow(schedule.id)) ?? schedule;
    // IMPORTANT: mark "running" (NOT "completed"!) — watcher updates terminal status once driveRun settles.
    await saveScheduleRow({
      ...cur,
      lastRunId: run.id,
      lastStatus: mapRunStatusToScheduleState(run.status),
      lastError: undefined,
    });
    await updateScheduleOccurrence(occurrenceKey, { runId: run.id, status: mapRunStatusToScheduleState(run.status) });
    publish({ type: "schedules-changed" });
    attachRunWatcher(schedule.id, occurrenceKey, run.id);
    return run.id;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateScheduleOccurrence(occurrenceKey, { status: "failed" });
    const current = await getScheduleRow(schedule.id);
    if (current) {
      await saveScheduleRow({
        ...current,
        lastStatus: "failed",
        lastError: message,
        lastCompletedAt: new Date().toISOString(),
      });
      publish({ type: "schedules-changed" });
    }
    return null;
  }
}

/** Fire every due schedule once using durable occurrence keys. */
export async function runDueSchedules(now = new Date(), options?: { isBoot?: boolean }): Promise<string[]> {
  const runIds: string[] = [];
  for (const schedule of await listSchedules()) {
    if (!isDue(schedule, now) || schedulerState.inFlight.has(schedule.id)) continue;
    // On boot, honour `missedRunPolicy: "skip"` by advancing nextRunAt forward without executing missed slots.
    if (options?.isBoot && schedule.missedRunPolicy === "skip") {
      await saveScheduleRow({ ...schedule, nextRunAt: nextRunAt(schedule.recurrence, now) });
      publish({ type: "schedules-changed" });
      continue;
    }
    schedulerState.inFlight.add(schedule.id);
    try {
      const occurrenceKey = `${schedule.id}:${schedule.nextRunAt}`;
      const runId = await launchOccurrence(schedule, occurrenceKey, schedule.nextRunAt, now, true);
      if (runId) runIds.push(runId);
    } finally {
      schedulerState.inFlight.delete(schedule.id);
    }
  }
  return runIds;
}

/** Reconcile any schedules whose `lastRunId` finished while no watcher was attached (e.g. across restart). */
async function reconcilePendingSchedules(): Promise<void> {
  for (const s of await listSchedules()) {
    if (!s.lastRunId) continue;
    if (s.lastStatus && ["completed", "partial", "failed", "cancelled"].includes(s.lastStatus)) continue;
    const run = await getRunRow(s.lastRunId);
    if (!run) continue;
    const key = run.occurrenceKey ?? `${s.id}:recovered:${run.id}`;
    if (isTerminalRun(run.status)) {
      await syncScheduleFromRun(s.id, key, run);
    } else {
      attachRunWatcher(s.id, key, run.id);
    }
  }
}

/** Start the single in-process scheduler timer (restarts cleanly across hot reloads). */
export function startScheduler(pollMs = DEFAULT_POLL_MS): void {
  if (schedulerState.timer) clearInterval(schedulerState.timer);
  schedulerState.timer = setInterval(() => {
    void runDueSchedules().catch((error) => console.error("[scheduler]", error));
  }, pollMs);
  void reconcilePendingSchedules()
    .then(() => runDueSchedules(new Date(), { isBoot: true }))
    .catch((error) => console.error("[scheduler]", error));
}

export function stopScheduler(): void {
  if (schedulerState.timer) {
    clearInterval(schedulerState.timer);
    schedulerState.timer = undefined;
  }
}

/** Manual trigger: runs immediately regardless of paused status or nextRunAt. */
export async function runScheduleNow(id: string): Promise<{ schedule: ScheduleRecord; runId: string; skippedOverlap?: boolean } | null> {
  const schedule = await getScheduleRow(id);
  if (!schedule) return null;
  if (schedulerState.inFlight.has(id)) {
    return { schedule, runId: "", skippedOverlap: true };
  }
  schedulerState.inFlight.add(id);
  try {
    const now = new Date();
    const occurrenceKey = `${schedule.id}:manual:${randomUUID().slice(0, 8)}`;
    const runId = await launchOccurrence(schedule, occurrenceKey, now.toISOString(), now, false);
    return {
      schedule: (await getScheduleRow(id))!,
      runId: runId ?? "",
      skippedOverlap: !runId && (await hasActiveOverlap(schedule)),
    };
  } finally {
    schedulerState.inFlight.delete(id);
  }
}

/** Seed the competitor-monitoring template once (disabled until explicitly turned on). */
export async function seedTemplates(): Promise<void> {
  const existing = await listScheduleRows();
  if (existing.some((s) => s.name === SCHEDULE_TEMPLATES[0].name)) return;
  const template = SCHEDULE_TEMPLATES[0];
  await createSchedule({
    name: template.name,
    instruction: template.instruction,
    recurrence: template.recurrence,
    enabled: false,
  });
}

export const SCHEDULE_TEMPLATES: Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecurrence }> = [
  {
    id: "competitor-monitoring",
    name: "Competitor monitoring",
    instruction:
      "Monitor public sources for competitor updates across our business lines (product launches, published pricing changes, positioning moves). Produce a concise delta report with source URLs, access dates, and mark unavailable pricing as unknown.",
    recurrence: { kind: "weekly", weekday: 1, atTime: "09:00" },
  },
  {
    id: "weekly-report",
    name: "Weekly executive report",
    instruction: "Summarise the past week's completed runs, decisions, pending approvals, and failures into one executive status report.",
    recurrence: { kind: "weekly", weekday: 5, atTime: "17:00" },
  },
  {
    id: "content-calendar",
    name: "Content calendar refresh",
    instruction: "Draft the next two weeks of channel-ready content concepts grounded in recent audience research and campaign memory.",
    recurrence: { kind: "weekly", weekday: 3, atTime: "10:00" },
  },
  {
    id: "repo-monitoring",
    name: "Repository health monitoring",
    instruction: "Inspect the watched GitHub repository's open issues and key source files; surface prioritized risks and improvement proposals (no external writes without approval).",
    recurrence: { kind: "daily", atTime: "08:30" },
  },
  {
    id: "daily-summary",
    name: "Daily operations summary",
    instruction: "Write today's concise operations digest: runs completed, partial or failed tasks, approvals pending or rejected, and token/cost totals.",
    recurrence: { kind: "daily", atTime: "18:00" },
  },
];
