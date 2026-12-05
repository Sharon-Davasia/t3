// Module I tests: scheduled workflows. Recurrence math, due firing through
// the real orchestrator (mock mode), pause/resume, manual run, and run
// history linked to the schedule.
import { describe, expect, it } from "vitest";
import { createSchedule, isDue, listSchedules, nextRunAt, runDueSchedules, runScheduleNow, updateSchedule } from "@/lib/server/scheduler";
import { listRuns, listTasks } from "@/lib/server/tasks";
import { getRun } from "@/lib/server/tasks";

describe("scheduler (module I)", () => {
  it("computes next run times for interval, daily and weekly recurrences", () => {
    const from = new Date("2026-11-28T10:00:00.000Z"); // a Saturday (weekday 6)
    expect(nextRunAt({ kind: "interval", everyMinutes: 30 }, from)).toBe("2026-11-28T10:30:00.000Z");
    // daily at 09:00 (local): next day when the time has passed
    const nextDaily = new Date(nextRunAt({ kind: "daily", atTime: "09:00" }, from));
    expect(nextDaily.getHours()).toBe(9);
    expect(nextDaily.getMinutes()).toBe(0);
    expect(nextDaily.getDate()).toBe(28 + (from.getHours() >= 9 ? 1 : 0));
    // daily later today: still today
    const laterToday = new Date(nextRunAt({ kind: "daily", atTime: "23:00" }, from));
    expect(laterToday.getHours()).toBe(23);
    // weekly on Monday (1): the next Monday, at the local hour
    const nextMonday = new Date(nextRunAt({ kind: "weekly", weekday: 1, atTime: "09:00" }, from));
    expect(nextMonday.getDay()).toBe(1);
    expect(nextMonday.getHours()).toBe(9);
  });

  it("isDue respects the enabled flag", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(isDue({ id: "x", name: "", instruction: "", recurrence: { kind: "interval", everyMinutes: 5 }, enabled: true, nextRunAt: past, createdAt: past })).toBe(true);
    expect(isDue({ id: "x", name: "", instruction: "", recurrence: { kind: "interval", everyMinutes: 5 }, enabled: false, nextRunAt: past, createdAt: past })).toBe(false);
  });

  it("fires a due schedule through the real orchestrator and records history", async () => {
    const { saveBot } = await import("@/lib/server/db");
    await saveBot({
      id: "chiefx", name: "Chief", handle: "chief", title: "Planning", description: "plans", instructions: "",
      emoji: "🧭", color: "#000", model: "mock",
      tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: false },
      connections: [], approval: "ask_first", pinned: false, createdAt: new Date().toISOString(),
    });
    const { registerExecutor } = await import("@/lib/server/tasks");
    registerExecutor(async (task) => `scheduled work output for ${task.capability}`);

    const past = new Date(Date.now() - 5 * 60_000);
    const schedule = await createSchedule({
      name: "Every-5-minutes check",
      instruction: "Check competitors and write a one-line delta report",
      recurrence: { kind: "interval", everyMinutes: 5 },
    });
    // Backdate so it's due right now.
    await updateSchedule(schedule.id, { nextRunAt: past.toISOString(), enabled: true });

    const runIds = await runDueSchedules();
    expect(runIds).toHaveLength(1);
    const run = await getRun(runIds[0]);
    expect(run?.scheduleId).toBe(schedule.id);

    // Wait for the run to finish (mock mode, small plan).
    let final = run;
    for (let i = 0; i < 40 && final && final.status !== "done" && final.status !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      final = (await getRun(runIds[0])) ?? final;
    }
    expect(final?.status).toBe("done");

    const after = (await listSchedules()).find((s) => s.id === schedule.id);
    expect(after?.lastRunAt).toBeTruthy();
    expect(after?.lastStatus).toBe("completed");
    expect(after?.lastCompletedAt).toBeTruthy();
    expect(after ? after.nextRunAt > new Date().toISOString() : false).toBe(true); // rescheduled forward

    // History: the run is linked to the schedule.
    const history = (await listRuns(50)).filter((r) => r.scheduleId === schedule.id);
    expect(history.length).toBe(1);
    const tasks = await listTasks(schedule.id === history[0].id ? history[0].id : runIds[0]);
    expect(tasks.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it("paused schedules never fire; manual run works even when paused", async () => {
    const schedule = await createSchedule({
      name: "Paused check",
      instruction: "Do nothing",
      recurrence: { kind: "interval", everyMinutes: 1 },
      enabled: false,
    });
    await updateSchedule(schedule.id, { nextRunAt: new Date(Date.now() - 120_000).toISOString() });
    const runIds = await runDueSchedules();
    expect(runIds).toHaveLength(0); // paused → nothing fired

    const { registerExecutor } = await import("@/lib/server/tasks");
    registerExecutor(async () => "manual output");
    const manual = await runScheduleNow(schedule.id);
    expect(manual?.runId).toBeTruthy(); // manual run fires regardless of pause
  }, 15_000);
});
