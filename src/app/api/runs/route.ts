import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { interruptRun, startRun } from "@/lib/server/orchestrator";
import { driveRun, listRuns } from "@/lib/server/tasks";
import type { RunBudget } from "@/lib/shared/types";

export async function GET() {
  return handle(async () => ({ runs: await listRuns() }));
}

/** Start a run from one instruction (the Chief of Staff plans and drives it),
 * or force a re-drive of an existing run. */
export async function POST(request: Request) {
  return handle(async () => {
    const { instruction, conversationId, runId, budget } = await body<{
      instruction?: string;
      conversationId?: string;
      runId?: string;
      budget?: RunBudget;
    }>(request);
    if (runId) return { run: await driveRun(runId) };
    const result = await startRun(instruction ?? "", conversationId, { budget });
    return { run: result.run, plan: result.plan, tasks: result.tasks };
  });
}

/** Mid-run interruption: revise the remaining plan with a new instruction while
 * preserving completed work and isolating superseded unfinished tasks. */
export async function PATCH(request: Request) {
  return handle(async () => {
    const { runId, instruction } = await body<{ runId?: string; instruction?: string }>(request);
    if (!runId || !instruction) throw new InputError("runId and instruction are required.");
    const result = await interruptRun(runId, instruction);
    return {
      run: result.run,
      added: result.added,
      preservedTaskIds: result.preserved.map((t) => t.id),
      supersededTaskIds: result.cancelled,
    };
  });
}
