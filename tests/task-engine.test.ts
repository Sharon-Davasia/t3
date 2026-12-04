// Module D tests: the execution engine. Each test file runs in its own process
// with its own data dir (tests/setup.ts), so these persist against real SQLite.
import { describe, expect, it } from "vitest";
import {
  addTasks,
  cancelRun,
  createRun,
  decideTaskApproval,
  driveRun,
  getTask,
  listTasks,
  recoverTasks,
  registerExecutor,
  resumeInterruptedRuns,
} from "@/lib/server/tasks";
import type { TaskDraft } from "@/lib/shared/types";

const draft = (title: string, input = title, extra: Partial<TaskDraft> = {}): TaskDraft => ({
  title,
  capability: "test",
  agentId: "agent-1",
  input,
  ...extra,
});

async function newRun(drafts: TaskDraft[]) {
  const run = await createRun({ title: "Test run", instruction: "test instruction" });
  const tasks = await addTasks(run.id, drafts);
  return { run, tasks };
}

describe("task engine", () => {
  it("runs independent tasks concurrently (wall-clock assertion)", async () => {
    let running = 0;
    let peak = 0;
    const { run } = await newRun([draft("a"), draft("b"), draft("c")]);
    registerExecutor(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 300));
      running--;
      return "ok";
    });
    const started = Date.now();
    const finished = await driveRun(run.id);
    const elapsed = Date.now() - started;
    expect(finished?.status).toBe("done");
    expect(peak).toBeGreaterThanOrEqual(2); // genuinely parallel
    expect(elapsed).toBeLessThan(800); // 3×300ms serial ≈ 900ms; parallel ≈ 300ms
  });

  it("runs dependent tasks in order", async () => {
    const order: string[] = [];
    const a = draft("first");
    const b = draft("second", "second", { dependsOn: [] });
    const { run, tasks } = await newRun([a, b]);
    // Link b after a via its dependency on the created task ids.
    const [taskA, taskB] = tasks;
    taskB.dependsOn = [taskA.id];
    const { saveTaskRow } = await import("@/lib/server/db");
    await saveTaskRow(taskB);

    registerExecutor(async (task) => {
      order.push(task.title);
      return `output of ${task.title}`;
    });
    await driveRun(run.id);
    expect(order).toEqual(["first", "second"]);
    const t2 = await getTask(taskB.id);
    expect(t2?.output).toBe("output of second");
  });

  it("retries failures with backoff and then succeeds", async () => {
    let attempts = 0;
    const { run, tasks } = await newRun([draft("flaky")]);
    registerExecutor(async () => {
      attempts++;
      if (attempts < 3) throw new Error("flaky failure");
      return "recovered";
    });
    const finished = await driveRun(run.id);
    expect(finished?.status).toBe("done");
    const task = await getTask(tasks[0].id);
    expect(task?.status).toBe("succeeded");
    expect(task?.output).toBe("recovered");
    expect(task?.retries).toBe(2);
    expect(task?.history.some((h) => h.type === "retry_scheduled")).toBe(true);
  });

  it("marks a task timed_out when retries are exhausted", async () => {
    const { run, tasks } = await newRun([draft("slow", "slow", { timeoutMs: 150, maxRetries: 1 })]);
    registerExecutor(async () => {
      await new Promise((r) => setTimeout(r, 500));
      return "too late";
    });
    const finished = await driveRun(run.id);
    expect(finished?.status).toBe("failed");
    const task = await getTask(tasks[0].id);
    expect(task?.status).toBe("timed_out");
    expect(task?.retries).toBe(1);
    expect(task?.history.filter((h) => h.type === "timed_out").length).toBeGreaterThanOrEqual(2); // first attempt + exhausted
  });

  it("cancels a run: queued tasks never start and results are discarded", async () => {
    const started: string[] = [];
    // MAX_PARALLEL is 4, so five tasks means a second batch that cancel must stop.
    const { run } = await newRun([draft("one"), draft("two"), draft("three"), draft("four"), draft("five")]);
    registerExecutor(async (task) => {
      started.push(task.title);
      await new Promise((r) => setTimeout(r, 250));
      return `ignored ${task.title}`;
    });
    const driving = driveRun(run.id);
    await new Promise((r) => setTimeout(r, 80));
    await cancelRun(run.id, "Stopped on purpose.");
    const finished = await driving;
    expect(finished?.status).toBe("cancelled");
    expect(started.length).toBeLessThan(5); // the second batch never began
    const tasks = await listTasks(run.id);
    expect(tasks.every((t) => t.status === "cancelled")).toBe(true);
    expect(tasks.every((t) => !t.output)).toBe(true); // results discarded, never recorded
  });

  it("parks needs-approval tasks, runs them when approved, cancels when rejected", async () => {
    const { run, tasks } = await newRun([draft("risky", "risky", { needsApproval: true })]);
    registerExecutor(async () => "did the risky thing");
    const driving = driveRun(run.id);
    await new Promise((r) => setTimeout(r, 200));
    const parked = await getTask(tasks[0].id);
    expect(parked?.status).toBe("waiting_approval");

    // Rejected: task is cancelled, executor never called for it.
    const rejected = await decideTaskApproval(tasks[0].id, false, "the person");
    expect(rejected?.status).toBe("cancelled");
    await driving;
    const afterReject = await listTasks(run.id);
    expect(afterReject[0].status).toBe("cancelled");
    expect(afterReject[0].history.some((h) => h.type === "rejected")).toBe(true);

    // A fresh run: approved this time.
    const { run: run2, tasks: tasks2 } = await newRun([draft("risky2", "risky2", { needsApproval: true })]);
    const driving2 = driveRun(run2.id);
    await new Promise((r) => setTimeout(r, 200));
    const approved = await decideTaskApproval(tasks2[0].id, true, "the person");
    expect(approved?.status).toBe("pending");
    await driving2;
    const done = await getTask(tasks2[0].id);
    expect(done?.status).toBe("succeeded");
    expect(done?.output).toBe("did the risky thing");
  });

  it("recovers mid-flight tasks after a simulated crash and re-drives them", async () => {
    const { run, tasks } = await newRun([draft("interrupted"), draft("fresh")]);
    registerExecutor(async () => "ran after restart");
    // Simulate a crash: task 1 was mid-flight when the process died.
    const { saveTaskRow, saveRunRow } = await import("@/lib/server/db");
    const t1 = await getTask(tasks[0].id);
    await saveTaskRow({ ...t1!, status: "running" });
    // And the run was marked running.
    await saveRunRow({ ...run, status: "running" });

    const requeued = await recoverTasks();
    expect(requeued).toContain(tasks[0].id);
    const recovered = await getTask(tasks[0].id);
    expect(recovered?.status).toBe("pending");

    const resumed = await resumeInterruptedRuns();
    expect(resumed.some((r) => r.id === run.id && r.status === "done")).toBe(true);
    const done = await getTask(tasks[0].id);
    expect(done?.status).toBe("succeeded");
    expect(done?.output).toBe("ran after restart");
  });
});
