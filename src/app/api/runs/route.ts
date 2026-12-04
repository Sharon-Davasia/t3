import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { interruptRun, startRun } from "@/lib/server/orchestrator";
import { driveRun, listRuns } from "@/lib/server/tasks";

export async function GET() {
  return handle(async () => ({ runs: await listRuns() }));
}

/** Start a run from one instruction (the Chief of Staff plans and drives it),
 * or force a re-drive of an existing run. */
export async function POST(request: Request) {
  return handle(async () => {
    const { instruction, conversationId, runId } = await body<{ instruction?: string; conversationId?: string; runId?: string }>(request);
    if (runId) return { run: await driveRun(runId) };
    const result = await startRun(instruction ?? "", conversationId);
    return { run: result.run, plan: result.plan, tasks: result.tasks };
  });
}

/** Mid-run interruption: revise the remaining plan with a new instruction. */
export async function PATCH(request: Request) {
  return handle(async () => {
    const { runId, instruction } = await body<{ runId?: string; instruction?: string }>(request);
    if (!runId || !instruction) throw new InputError("runId and instruction are required.");
    const result = await interruptRun(runId, instruction);
    return { run: result.run, added: result.added };
  });
}
