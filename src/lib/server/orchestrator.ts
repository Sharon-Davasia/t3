// The Chief of Staff (PRD module A). One complex instruction becomes a
// validated JSON plan, the plan becomes a run of tasks in the execution
// engine (module D), independent tasks run in parallel through agent turns,
// and a consolidation step merges everything into one deliverable.
//
// Plans come from the model when a key is configured; without keys (mock
// mode) a deterministic heuristic planner stands in, labelled [MOCK] like the
// rest of mock mode. Mid-run interruptions cancel the remaining work, re-plan
// from what's already done plus the new instruction, and keep going (FR-A5).
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import type { Bot, RunRecord, TaskDraft, TaskRecord } from "@/lib/shared/types";
import { getBot, listBots } from "./db";
import { InputError } from "./errors";
import { isMock } from "./config";
import { modelChain } from "./model-router";
import { createMockModel } from "./mock-model";
import { registerExecutor, createRun, addTasks, driveRun, listTasks, getTask, cancelRun, getRun, saveRun } from "./tasks";
import { runTurn } from "./runtime";
import { messageText } from "./rooms";
import { skillsSectionForTask } from "./skills";
import { publish } from "./bus";

// ── the plan schema (PRD FR-A1 / CLAUDE.md conventions) ─────────────────

const taskPlanItem = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  capability: z.string().min(1),
  agent: z.string().min(1),
  depends_on: z.array(z.string()).default([]),
  needs_approval: z.boolean().default(false),
  model_hint: z.string().optional(),
  input: z.string().min(1).optional(),
  instruction: z.string().min(1).optional(),
});

const planSchema = z.object({ tasks: z.array(taskPlanItem).min(1).max(12) });

export interface PlanTask {
  id: string;
  title: string;
  capability: string;
  agent: string;
  depends_on: string[];
  needs_approval: boolean;
  model_hint?: string;
  input: string;
}

export interface Plan {
  tasks: PlanTask[];
  source: "model" | "heuristic";
}

export { heuristicPlan };

function parsePlan(text: string): Plan | null {
  // Tolerate code fences and prose around the JSON.
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const json: unknown = JSON.parse(match[0]);
    const parsed = planSchema.safeParse(json);
    if (!parsed.success) return null;
    return {
      source: "model",
      tasks: parsed.data.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        capability: t.capability,
        agent: t.agent,
        depends_on: t.depends_on,
        needs_approval: t.needs_approval,
        model_hint: t.model_hint,
        input: t.input ?? t.instruction ?? t.title,
      })),
    };
  } catch {
    return null;
  }
}

/** Ask the model for a plan, retrying with the validation error (repair retry,
 * PRD §12). Returns null after the retries so the caller can fall back. */
async function planWithModel(instruction: string, roster: Bot[], retries = 2): Promise<Plan | null> {
  const chief = await chiefOfStaff();
  const agent = new Agent({
    id: "chief-of-staff-planner",
    name: "Chief of Staff",
    instructions: PLANNER_PROMPT,
    model: () => modelChain(chief?.modelConfig, chief?.model ?? "nebius/MiniMaxAI/MiniMax-M3"),
  });
  const prompt = [
    `Instruction from the person: ${instruction}`,
    "",
    "Available agents:",
    ...roster.map((b) => `- ${b.name} (${b.title || "teammate"}): ${b.description}`),
  ].join("\n");
  let feedback = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const answer = await agent.generate(`${prompt}${feedback}`);
      const plan = parsePlan(answer.text);
      if (plan) return plan;
      feedback = `\n\nYour previous reply was not valid against the schema. Reply with ONLY the JSON object: {"tasks":[{"id","title","capability","agent","depends_on","needs_approval","input"}]}. Errors: ${
        answer.text.slice(0, 300)
      }`;
    } catch {
      return null; // provider failure: fall back to the heuristic planner
    }
  }
  return null;
}

const PLANNER_PROMPT = `You are the Chief of Staff of an AI team. Turn the person's instruction into a short JSON work plan.

Rules:
- Reply with ONLY a JSON object, no prose: {"tasks": [...]}
- Each task: {"id": "t1", "title": "Short name", "capability": "research|analysis|writing|code-review|operations|verification|consolidation", "agent": "<exact agent name from the roster>", "depends_on": ["ids of tasks that must finish first"], "needs_approval": false, "input": "The exact instruction this agent should carry out, with all context it needs"}
- 2-6 tasks. Independent tasks get no depends_on so they can run in parallel.
- Always finish with one consolidation task (capability "consolidation") that depends on every other task; its agent should be you, the Chief of Staff, and its input tells it to merge everything into one deliverable with source references.
- Tasks that would act outside this machine (sending messages, posting, opening pull requests) get needs_approval: true.
- Give each task's input enough detail that the agent can do it without seeing this conversation.`;

// ── heuristic planner (mock mode stand-in, labelled [MOCK]) ─────────────

/** Deterministic plan for offline runs: capability by keyword, one research →
 * analysis/writing chain, always ending in consolidation. */
function heuristicPlan(instruction: string, roster: Bot[]): Plan {
  const text = instruction.toLowerCase();
  const pick = (capability: string, fallbackNames: string[]): Bot =>
    roster.find((b) => b.title.toLowerCase().includes(capability)) ??
    roster.find((b) => fallbackNames.some((n) => b.name.toLowerCase().includes(n) || b.handle.includes(n))) ??
    roster[0];

  const researcher = pick("research", ["research", "scout"]);
  const analyst = pick("analysis", ["analyst", "data"]);
  const writer = pick("writ", ["writ", "quill", "strategist", "market"]);
  const chief =
    roster.find((b) => b.name.toLowerCase().includes("chief")) ??
    roster.find((b) => b.title.toLowerCase().includes("planning")) ??
    roster[0];

  const tasks: PlanTask[] = [];
  const wantsResearch = /research|market|competitor|trend|find out|landscape|pricing|audience/.test(text);
  const wantsAnalysis = /analy|spreadsheet|csv|sales|numbers|kpi|revenue|metrics|data/.test(text);
  const wantsWriting = /campaign|calendar|write|post|email|content|draft|announce|launch|presentation/.test(text);

  let n = 0;
  const nextId = () => `t${++n}`;
  // Anything that would act outside this machine asks first (FR-G1 / PRD A1).
  const needsApproval = /post|send|publish|tweet|email out|create issue|open pr|slack|notion page|calendar invite|dm\b/.test(text);
  if (wantsResearch) {
    // "search for …" also triggers the scripted mock model to run the real
    // web_search tool, so mock-mode runs still gather real, citable results.
    // Strip quote characters so the trigger phrase stays a single clean pair.
    const topic = instruction
      .replace(/[""]/g, "")
      .replace(/^(research|analyse|analyze|draft|build|write)\s+/i, "")
      .slice(0, 100);
    tasks.push({
      id: nextId(),
      title: "Research and gather evidence",
      capability: "research",
      agent: researcher.name,
      depends_on: [],
      needs_approval: false,
      input: `Research what this instruction needs and report findings with sources: "${instruction}". Search for "${topic}". Cite the URLs you used; mark anything you couldn't verify.`,
    });
  }
  if (wantsAnalysis) {
    tasks.push({
      id: nextId(),
      title: "Analyse the numbers",
      capability: "analysis",
      agent: analyst.name,
      depends_on: wantsResearch ? [tasks[0].id] : [],
      needs_approval: false,
      input: `Analyse the data this instruction refers to and report the calculations, trends and recommendations: "${instruction}".`,
    });
  }
  if (wantsWriting || (!wantsResearch && !wantsAnalysis)) {
    tasks.push({
      id: nextId(),
      title: needsApproval ? "Draft and publish the announcement" : "Draft the deliverable sections",
      capability: "writing",
      agent: writer.name,
      depends_on: tasks.length ? [tasks[tasks.length - 1].id] : [],
      needs_approval: needsApproval,
      input: needsApproval
        ? `Draft the announcement for "${instruction}", then POST/SEND it exactly as asked. Publishing happens outside this machine, so this step waits for approval.`
        : `Draft the work this instruction asks for: "${instruction}".`,
    });
  }
  tasks.push({
    id: nextId(),
    title: "Consolidate into one deliverable",
    capability: "consolidation",
    agent: chief.name,
    depends_on: tasks.map((t) => t.id),
    needs_approval: false,
    input: `Merge every task output below into ONE deliverable that answers the original instruction, with a short executive summary and source references: "${instruction}".`,
  });
  return { tasks, source: "heuristic" };
}

// ── validation (PRD FR-A2) ──────────────────────────────────────────────

export class PlanValidationError extends InputError {}

/** Validate: no cycles (Kahn), deps exist, agents resolvable. Returns drafts
 * keyed to real bot ids, mapping unknown agents by capability. */
export async function validatePlan(plan: Plan, roster: Bot[]): Promise<TaskDraft[]> {
  const byName = new Map<string, Bot>();
  for (const b of roster) {
    byName.set(b.name.toLowerCase(), b);
    byName.set(b.handle.toLowerCase(), b);
  }
  const ids = new Set(plan.tasks.map((t) => t.id));
  for (const t of plan.tasks) {
    if (t.depends_on.some((d) => !ids.has(d))) {
      throw new PlanValidationError(`Task "${t.title}" depends on unknown task ids.`);
    }
  }
  // Kahn's algorithm: repeatedly remove tasks whose deps are all resolved.
  const remaining = new Set(ids);
  const pending = [...ids];
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (const id of [...pending]) {
      const t = plan.tasks.find((x) => x.id === id)!;
      if (t.depends_on.every((d) => !remaining.has(d) || d === id)) {
        remaining.delete(id);
        pending.splice(pending.indexOf(id), 1);
        progress = true;
      }
    }
  }
  if (pending.length) throw new PlanValidationError(`The plan has a dependency cycle involving: ${pending.join(", ")}.`);
  // Self-dependency check.
  for (const t of plan.tasks) {
    if (t.depends_on.includes(t.id)) throw new PlanValidationError(`Task "${t.title}" depends on itself.`);
  }

  const drafts: TaskDraft[] = [];
  for (const t of plan.tasks) {
    const direct = byName.get(t.agent.toLowerCase());
    const bot = direct ?? (await agentForCapability(t.capability, roster));
    drafts.push({
      key: t.id,
      title: t.title,
      capability: t.capability,
      agentId: bot.id,
      dependsOn: t.depends_on,
      input: t.input,
      needsApproval: t.needs_approval,
    });
  }
  return drafts;
}

const CAPABILITY_TITLES: Record<string, string[]> = {
  research: ["research", "market"],
  analysis: ["analys", "data"],
  writing: ["writ", "content", "market"],
  "code-review": ["dev", "code"],
  verification: ["verif", "critic"],
  operations: ["operations", "schedul"],
  consolidation: ["chief", "planning"],
};

async function agentForCapability(capability: string, roster: Bot[]): Promise<Bot> {
  const keys = CAPABILITY_TITLES[capability] ?? [capability.slice(0, 6)];
  for (const key of keys) {
    const hit = roster.find((b) => `${b.title} ${b.description} ${b.name}`.toLowerCase().includes(key));
    if (hit) return hit;
  }
  return roster[0];
}

// ── running the plan (FR-A3/A4/A6) ──────────────────────────────────────

export async function chiefOfStaff(): Promise<Bot | null> {
  const roster = await listBots();
  return roster.find((b) => b.name.toLowerCase().includes("chief")) ?? roster.find((b) => b.title.toLowerCase().includes("planning")) ?? roster[0] ?? null;
}

export interface StartRunResult {
  run: RunRecord;
  plan: Plan;
  tasks: TaskRecord[];
}

/** One complex instruction in, one orchestrated run out. Returns once the plan
 * is made and tasks are queued; execution continues in the background. */
export async function startRun(instruction: string, conversationId?: string): Promise<StartRunResult> {
  const content = instruction.trim();
  if (!content) throw new InputError("Give the team an instruction first.");
  const roster = await listBots();
  if (!roster.length) throw new InputError("Create an agent before starting work.");

  const plan = isMock() ? heuristicPlan(content, roster) : ((await planWithModel(content, roster)) ?? heuristicPlan(content, roster));
  const drafts = await validatePlan(plan, roster);
  const run = await createRun({ title: content.slice(0, 80), instruction: content, conversationId, plan });
  const tasks = await addTasks(run.id, drafts);
  publish({ type: "runs-changed" });
  // The DAG runs in the background; the UI watches /api/runs and SSE events.
  void driveRun(run.id).then(() => captureDeliverable(run.id)).catch(() => {});
  return { run, plan, tasks };
}

// ── mid-run interruption (FR-A5) ────────────────────────────────────────

export interface InterruptResult {
  run: RunRecord;
  added: TaskRecord[];
}

/** New instruction arrives while a run is going: stop the remaining tasks,
 * re-plan from finished outputs + the new instruction, and continue. */
export async function interruptRun(runId: string, newInstruction: string): Promise<InterruptResult> {
  const run = await getRun(runId);
  if (!run) throw new InputError("That run doesn't exist.");
  if (!newInstruction.trim()) throw new InputError("Say what should change.");
  const before = await listTasks(runId);
  const completed = before.filter((t) => t.status === "succeeded");
  if (before.every((t) => t.status === "succeeded" || t.status === "failed" || t.status === "cancelled" || t.status === "timed_out")) {
    throw new InputError("That run already finished — start a new one instead.");
  }

  // Stop the current plan and let its driver fully settle before re-planning,
  // so the old loop can't clobber the revised run.
  await cancelRun(runId, "Interrupted by a new instruction.");
  await driveRun(runId);

  const roster = await listBots();
  const context = [
    `Original instruction: ${run.instruction}`,
    "",
    "Completed work so far:",
    ...completed.map((t) => `- [${t.title}] ${t.output?.slice(0, 1200) ?? "(no output)"}`),
    "",
    `NEW instruction from the person (highest priority): ${newInstruction}`,
  ].join("\n");

  const plan = isMock() ? heuristicPlan(context, roster) : ((await planWithModel(context, roster)) ?? heuristicPlan(context, roster));
  const drafts = await validatePlan(plan, roster);
  const added = await addTasks(runId, drafts);
  const current = (await getRun(runId))!;
  await saveRun({ ...current, status: "running", completedAt: undefined, error: undefined });
  publish({ type: "runs-changed" });
  void driveRun(runId).then(() => captureDeliverable(runId)).catch(() => {});
  return { run: (await getRun(runId))!, added };
}

// ── the executor: one task = one agent turn ─────────────────────────────

const MAX_CONTEXT_CHARS = 2400;

function taskPrompt(task: TaskRecord, deps: TaskRecord[], agentSkills: string[] = []): string {
  const lines = [`# Your task: ${task.title}`, task.input];
  const skills = skillsSectionForTask(`${task.title} ${task.input}`, agentSkills);
  if (skills) lines.push("", skills);
  const finished = deps.filter((d) => d.status === "succeeded" && d.output?.trim());
  if (finished.length) {
    lines.push("", "# Context from teammates' finished work");
    for (const d of finished) {
      lines.push(`## ${d.title} (${d.capability})`, d.output!.slice(0, MAX_CONTEXT_CHARS));
    }
  }
  if (task.capability === "consolidation") {
    lines.push(
      "",
      "Merge the inputs into ONE deliverable: an executive summary first, then the substance, then sources. Don't repeat every detail — synthesise.",
    );
  }
  return lines.join("\n\n");
}

export function runConversationId(runId: string): string {
  return `run:${runId}`;
}

/** Wire the task engine to agent turns. Registered once per process on boot. */
export function registerOrchestrationExecutor(): void {
  // MOCK_TASK_DELAY_MS slows every orchestrated turn: it widens the "running"
  // window for crash-recovery demos and tests. Default 0 (no delay).
  const mockDelay = Math.max(0, Number(process.env.MOCK_TASK_DELAY_MS || 0));
  registerExecutor(async (task) => {
    if (mockDelay > 0) await new Promise((r) => setTimeout(r, mockDelay));
    const bot = (await getBot(task.agentId)) ?? (await agentForCapability(task.capability, await listBots()));
    const deps: TaskRecord[] = [];
    for (const depId of task.dependsOn) {
      const dep = await getTask(depId);
      if (dep) deps.push(dep);
    }
    // Agent spec skills + keyword-matched skills from /skills (module F).
    const agentSkillNames = bot.skills ?? [];
    const conversationId = runConversationId(task.runId);
    const reply = await runTurn({
      bot,
      conversationId,
      content: taskPrompt(task, deps, agentSkillNames),
      route: { by: "mention" },
      runId: task.runId,
      taskId: task.id,
    });
    if (!reply) throw new Error("The agent turn was cancelled before it started.");
    if (reply.status === "error") throw new Error(reply.error ?? "The agent turn failed.");
    if (reply.status === "stopped") throw new Error("The agent turn was stopped.");
    const text = messageText(reply);
    if (!text.trim()) throw new Error("The agent returned an empty reply.");
    return text;
  });
}

// ── deliverable (FR-A6) ─────────────────────────────────────────────────

/** When a run finishes, fold its final deliverable onto the run record and
 * note the outcome in task-history memory. */
export async function captureDeliverable(runId: string): Promise<RunRecord | null> {
  const run = await getRun(runId);
  if (!run) return null;
  const tasks = await listTasks(runId);
  const consolidation = [...tasks].reverse().find((t) => t.capability === "consolidation" && t.status === "succeeded");
  if (consolidation?.output && !run.deliverable) {
    const next: RunRecord = { ...run, deliverable: consolidation.output };
    await saveRun(next);
    publish({ type: "runs-changed" });
    const { recordTaskHistory } = await import("./memory");
    recordTaskHistory(run.id, run.title, "done", `Deliverable ready: ${consolidation.output.slice(0, 200)}`);
    return next;
  }
  if (run.status === "failed" && !run.deliverable) {
    const { recordTaskHistory } = await import("./memory");
    recordTaskHistory(run.id, run.title, "failed", run.error ?? "unknown failure");
  }
  return run;
}

/** Boot wiring: register the executor, re-queue interrupted tasks, then
 * re-drive interrupted runs in the background — boot must never block on
 * run completion, or every API request stalls behind recovery. */
export async function bootOrchestrator(): Promise<void> {
  registerOrchestrationExecutor();
  const { recoverTasks, resumeInterruptedRuns } = await import("./tasks");
  await recoverTasks();
  void resumeInterruptedRuns()
    .then((resumed) => Promise.all(resumed.map((r) => captureDeliverable(r.id))))
    .catch((error) => console.error("[orchestrator] resume:", error));
}
