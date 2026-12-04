// Module A tests: the Chief of Staff. Plans (heuristic in mock mode), plan
// validation, and a full orchestration round-trip on the real task engine.
import { describe, expect, it } from "vitest";
import { PlanValidationError, captureDeliverable, heuristicPlan, interruptRun, startRun, validatePlan } from "@/lib/server/orchestrator";
import { getRun, listTasks, registerExecutor } from "@/lib/server/tasks";
import type { Bot } from "@/lib/shared/types";
import type { Plan } from "@/lib/server/orchestrator";

function roster(): Bot[] {
  const mk = (id: string, name: string, title: string, description: string): Bot => ({
    id,
    name,
    handle: name.toLowerCase(),
    title,
    description,
    instructions: "",
    emoji: "🤖",
    color: "#000",
    model: "mock",
    tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: true },
    connections: [],
    approval: "ask_first",
    pinned: false,
    createdAt: new Date().toISOString(),
  });
  return [
    mk("chief", "Chief", "Planning", "Plans, assigns, monitors, consolidates"),
    mk("scout", "Scout", "Research", "Finds things out with sources"),
    mk("ada", "Ada", "Data Analysis", "Analyses spreadsheets and KPIs"),
    mk("quill", "Quill", "Writing", "Drafts posts, docs and emails"),
  ];
}

describe("heuristic planner (mock mode)", () => {
  it("builds a research→writing→consolidation plan for a market question", () => {
    const plan = heuristicPlan("Research the online education market and draft a campaign for our new course", roster());
    expect(plan.source).toBe("heuristic");
    expect(plan.tasks[0].capability).toBe("research");
    expect(plan.tasks[plan.tasks.length - 1].capability).toBe("consolidation");
    // Consolidation depends on everything before it.
    const last = plan.tasks[plan.tasks.length - 1];
    expect(last.depends_on).toEqual(plan.tasks.slice(0, -1).map((t) => t.id));
  });

  it("includes an analysis task when the instruction mentions data", () => {
    const plan = heuristicPlan("Analyse the sales spreadsheet and write recommendations", roster());
    expect(plan.tasks.some((t) => t.capability === "analysis")).toBe(true);
  });

  it("every planned agent exists in the roster", () => {
    const plan = heuristicPlan("Research competitors and write a report", roster());
    const names = new Set(roster().map((b) => b.name));
    for (const t of plan.tasks) expect(names.has(t.agent)).toBe(true);
  });
});

describe("validatePlan", () => {
  const basePlan: Plan = {
    source: "model",
    tasks: [
      { id: "t1", title: "Research", capability: "research", agent: "Scout", depends_on: [], needs_approval: false, input: "do research" },
      { id: "t2", title: "Write", capability: "writing", agent: "Quill", depends_on: ["t1"], needs_approval: false, input: "write it up" },
      { id: "t3", title: "Consolidate", capability: "consolidation", agent: "Chief", depends_on: ["t1", "t2"], needs_approval: false, input: "merge" },
    ],
  };

  it("maps agents by name and returns drafts", async () => {
    const drafts = await validatePlan(basePlan, roster());
    expect(drafts.map((d) => d.agentId)).toEqual(["scout", "quill", "chief"]);
    expect(drafts[1].dependsOn).toEqual(["t1"]);
  });

  it("rejects cycles", async () => {
    const cyclic: Plan = {
      source: "model",
      tasks: [
        { ...basePlan.tasks[0], depends_on: ["t2"] },
        { ...basePlan.tasks[1], depends_on: ["t1"] },
      ],
    };
    await expect(validatePlan(cyclic, roster())).rejects.toThrow(PlanValidationError);
  });

  it("rejects unknown dependencies and self-dependencies", async () => {
    const unknown: Plan = { source: "model", tasks: [{ ...basePlan.tasks[0], depends_on: ["nope"] }] };
    await expect(validatePlan(unknown, roster())).rejects.toThrow(/unknown task ids/);
    const self: Plan = { source: "model", tasks: [{ ...basePlan.tasks[0], depends_on: ["t1"] }] };
    await expect(validatePlan(self, roster())).rejects.toThrow(/itself|cycle/);
  });

  it("maps an unknown agent name to the closest capability", async () => {
    const plan: Plan = {
      source: "model",
      tasks: [{ id: "t1", title: "Research", capability: "research", agent: "Deep Researcher", depends_on: [], needs_approval: false, input: "x" }],
    };
    const drafts = await validatePlan(plan, roster());
    expect(drafts[0].agentId).toBe("scout");
  });
});

describe("orchestration round-trip (mock mode, real engine)", () => {
  it("plans, runs tasks in parallel, interrupts, re-plans, and delivers", async () => {
    // startRun reads the roster from the DB, so seed the test agents there.
    const { saveBot } = await import("@/lib/server/db");
    for (const bot of roster()) await saveBot(bot);

    registerExecutor(async (task) => {
      // Slow enough to observe parallelism and land an interruption mid-run.
      await new Promise((r) => setTimeout(r, task.capability === "consolidation" ? 50 : 400));
      return `${task.capability} output for "${task.title}" (source: mock)`;
    });

    const { run, plan } = await startRun("Research the market, analyse our data, then draft the campaign");
    expect(plan.source).toBe("heuristic");
    const tasks = await listTasks(run.id);
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    expect(tasks[tasks.length - 1].capability).toBe("consolidation");
    // Plan-level keys (t1, t2…) must have been remapped to real task ids.
    const consolidation = tasks[tasks.length - 1];
    expect(consolidation.dependsOn.length).toBe(tasks.length - 1);
    for (const depId of consolidation.dependsOn) {
      expect(tasks.some((t) => t.id === depId && t.id !== consolidation.id)).toBe(true);
    }

    // Wait for the run to finish (≤ ~5s with parallel batches).
    let final = await getRun(run.id);
    for (let i = 0; i < 50 && (!final || final.status !== "done"); i++) {
      await new Promise((r) => setTimeout(r, 200));
      final = await getRun(run.id);
    }
    expect(final?.status).toBe("done");

    const deliverable = await captureDeliverable(run.id);
    expect(deliverable?.deliverable).toMatch(/consolidation output/);

    // Interruption on a fresh run: new instruction changes the remaining plan.
    registerExecutor(async (task) => {
      if (task.capability === "consolidation") return "consolidated after interruption";
      await new Promise((r) => setTimeout(r, 800));
      return `output for ${task.title} (${task.capability})`;
    });
    const second = await startRun("Research the competitor landscape thoroughly");
    await new Promise((r) => setTimeout(r, 300)); // let one task start
    const interrupted = await interruptRun(second.run.id, "Actually, focus only on pricing and finish quickly");
    expect(interrupted.added.length).toBeGreaterThanOrEqual(1);
    expect(interrupted.run.status).toBe("running");

    let after = await getRun(second.run.id);
    for (let i = 0; i < 60 && (!after || after.status === "running" || after.status === "planning"); i++) {
      await new Promise((r) => setTimeout(r, 200));
      after = await getRun(second.run.id);
    }
    expect(after?.status).toBe("done");
    const all = await listTasks(second.run.id);
    expect(all.some((t) => t.status === "cancelled")).toBe(true); // the old plan was stopped
    expect(all.some((t) => t.status === "succeeded" && t.output?.includes("consolidated after interruption"))).toBe(true);
  }, 30_000);
});
