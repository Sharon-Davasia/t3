// Scheduled workflows (PRD module I). Each schedule stores an instruction and
// a recurrence (interval, daily-at-time, weekly-on-weekday-at-time); when a
// schedule comes due, the scheduler starts a Chief-of-Staff run for it, so
// recurring work gets the same plan → DAG → deliverable pipeline. Runs keep
// their history (runs with scheduleId), pause/resume is a flag, missed runs
// catch up once on boot, and failures are reported per schedule.
import { randomUUID } from "node:crypto";
import type { ScheduleRecord, ScheduleRecurrence } from "@/lib/shared/types";
import { getScheduleRow, listScheduleRows, saveScheduleRow, deleteScheduleRow } from "./db";
import { publish } from "./bus";

const POLL_SECONDS = 30;

// ── recurrence math ─────────────────────────────────────────────────────

export function nextRunAt(recurrence: ScheduleRecurrence, from = new Date()): string {
  const base = new Date(from);
  if (recurrence.kind === "interval") {
    return new Date(base.getTime() + recurrence.everyMinutes * 60_000).toISOString();
  }
  const [hours, minutes] = recurrence.atTime.split(":").map(Number);
  const candidate = new Date(base);
  candidate.setHours(hours || 0, minutes || 0, 0, 0);
  if (recurrence.kind === "daily") {
    if (candidate <= base) candidate.setDate(candidate.getDate() + 1);
    return candidate.toISOString();
  }
  // weekly: find the next occurrence of the weekday (0=Sunday)
  const day = candidate.getDay();
  let daysAhead = (recurrence.weekday - day + 7) % 7;
  if (daysAhead === 0 && candidate <= base) daysAhead = 7;
  candidate.setDate(candidate.getDate() + daysAhead);
  return candidate.toISOString();
}

export function isDue(schedule: ScheduleRecord, now = new Date()): boolean {
  return schedule.enabled && new Date(schedule.nextRunAt).getTime() <= now.getTime();
}

// ── store ───────────────────────────────────────────────────────────────

export async function listSchedules(): Promise<ScheduleRecord[]> {
  return listScheduleRows();
}

export async function getSchedule(id: string): Promise<ScheduleRecord | null> {
  return getScheduleRow(id);
}

export async function createSchedule(input: {
  name: string;
  instruction: string;
  recurrence: ScheduleRecurrence;
  conversationId?: string;
  enabled?: boolean;
}): Promise<ScheduleRecord> {
  const schedule: ScheduleRecord = {
    id: randomUUID().slice(0, 8),
    name: input.name.trim().slice(0, 120) || "Scheduled workflow",
    instruction: input.instruction,
    recurrence: input.recurrence,
    enabled: input.enabled ?? true,
    conversationId: input.conversationId,
    nextRunAt: nextRunAt(input.recurrence),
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
  // A recurrence change re-anchors the next run from now.
  if (patch.recurrence && !patch.nextRunAt) next.nextRunAt = nextRunAt(patch.recurrence);
  await saveScheduleRow(next);
  publish({ type: "schedules-changed" });
  return next;
}

export async function deleteSchedule(id: string): Promise<void> {
  await deleteScheduleRow(id);
  publish({ type: "schedules-changed" });
}

// ── firing due schedules ────────────────────────────────────────────────

const g = globalThis as unknown as {
  __opencrewbotScheduler?: { timer?: ReturnType<typeof setInterval>; inFlight: Set<string> };
};
const schedulerState = (g.__opencrewbotScheduler ??= { inFlight: new Set() });

/** Fire every due schedule once. Returns the run ids started. */
export async function runDueSchedules(now = new Date()): Promise<string[]> {
  const runIds: string[] = [];
  for (const schedule of await listSchedules()) {
    if (!isDue(schedule, now) || schedulerState.inFlight.has(schedule.id)) continue;
    schedulerState.inFlight.add(schedule.id);
    const firedAt = new Date().toISOString();
    try {
      // Mark before firing so a slow start can't double-fire.
      await saveScheduleRow({ ...schedule, lastRunAt: firedAt, nextRunAt: nextRunAt(schedule.recurrence, now) });
      const { startRun } = await import("./orchestrator");
      const { run } = await startRun(schedule.instruction, schedule.conversationId);
      const { saveRunRow } = await import("./db");
      const { getRun } = await import("./tasks");
      const fresh = await getRun(run.id);
      if (fresh) await saveRunRow({ ...fresh, scheduleId: schedule.id });
      runIds.push(run.id);
      await saveScheduleRow({ ...(await getScheduleRow(schedule.id))!, lastStatus: "ok", lastError: undefined });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const current = await getScheduleRow(schedule.id);
      if (current) await saveScheduleRow({ ...current, lastStatus: "failed", lastError: message });
    } finally {
      schedulerState.inFlight.delete(schedule.id);
    }
  }
  return runIds;
}

/** One in-process timer. Restarts cleanly after hot reloads (globalThis). */
export function startScheduler(): void {
  if (schedulerState.timer) clearInterval(schedulerState.timer);
  schedulerState.timer = setInterval(() => {
    void runDueSchedules().catch((error) => console.error("[scheduler]", error));
  }, POLL_SECONDS * 1000);
  // Fire anything missed while the app was down, once.
  void runDueSchedules().catch((error) => console.error("[scheduler]", error));
}

/** Manual run: fire now regardless of nextRunAt (FR-I1). */
export async function runScheduleNow(id: string): Promise<{ schedule: ScheduleRecord; runId: string } | null> {
  const schedule = await getScheduleRow(id);
  if (!schedule) return null;
  const runs = await runDueSchedulesForOne(schedule);
  return { schedule: (await getScheduleRow(id))!, runId: runs[0] ?? "" };
}

async function runDueSchedulesForOne(schedule: ScheduleRecord): Promise<string[]> {
  const firedAt = new Date().toISOString();
  try {
    await saveScheduleRow({ ...schedule, lastRunAt: firedAt, nextRunAt: nextRunAt(schedule.recurrence) });
    const { startRun } = await import("./orchestrator");
    const { run } = await startRun(schedule.instruction, schedule.conversationId);
    const { saveRunRow } = await import("./db");
    const { getRun } = await import("./tasks");
    const fresh = await getRun(run.id);
    if (fresh) await saveRunRow({ ...fresh, scheduleId: schedule.id });
    await saveScheduleRow({ ...(await getScheduleRow(schedule.id))!, lastStatus: "ok", lastError: undefined });
    return [run.id];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const current = await getScheduleRow(schedule.id);
    if (current) await saveScheduleRow({ ...current, lastStatus: "failed", lastError: message });
    return [];
  }
}

/** Seed the competitor-monitoring template once (FR-I2), disabled until the
 * person turns it on — nothing recurring should surprise anyone. */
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

// ── templates (FR-I2) ───────────────────────────────────────────────────

export const SCHEDULE_TEMPLATES: Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecurrence }> = [
  {
    id: "competitor-monitoring",
    name: "Competitor monitoring",
    instruction:
      "Check public sources for news about our named competitors this period: pricing or product changes, launches, hiring signals. Produce a short delta report versus the last check with source links, and flag anything urgent.",
    recurrence: { kind: "weekly", weekday: 1, atTime: "09:00" },
  },
  {
    id: "weekly-report",
    name: "Weekly report",
    instruction: "Summarise the past week's runs, decisions and open questions into one report for the person.",
    recurrence: { kind: "weekly", weekday: 5, atTime: "17:00" },
  },
  {
    id: "content-calendar",
    name: "Content calendar refresh",
    instruction: "Draft the next two weeks of content ideas from recent research and campaigns, with a suggested day per post.",
    recurrence: { kind: "weekly", weekday: 3, atTime: "10:00" },
  },
  {
    id: "repo-monitoring",
    name: "Repo monitoring",
    instruction: "Check the watched repository's open issues and recent commits; report anything that needs review.",
    recurrence: { kind: "daily", atTime: "08:30" },
  },
  {
    id: "daily-summary",
    name: "Daily summary",
    instruction: "Write today's short summary: what the team did, what failed, what needs a decision.",
    recurrence: { kind: "daily", atTime: "18:00" },
  },
];
