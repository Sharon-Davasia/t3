import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { cancelTask, decideTaskApproval, getTask, listTasks } from "@/lib/server/tasks";

export async function GET(request: Request) {
  return handle(async () => {
    const runId = new URL(request.url).searchParams.get("runId") ?? undefined;
    const tasks = runId ? await listTasks(runId) : await listTasks();
    return { tasks };
  });
}

/** Approve or reject a parked task, or cancel one. */
export async function POST(request: Request) {
  return handle(async () => {
    const { taskId, approved, decidedBy, reason, cancel } = await body<{
      taskId?: string;
      approved?: boolean;
      decidedBy?: string;
      reason?: string;
      cancel?: boolean;
    }>(request);
    if (!taskId) throw new InputError("taskId is required.");
    if (cancel) return { task: await cancelTask(taskId, reason) };
    if (typeof approved !== "boolean") throw new InputError("approved (true/false) is required.");
    const task = await decideTaskApproval(taskId, approved, decidedBy || "the person", reason);
    if (!task) throw new InputError("That task isn't waiting for approval.");
    return { task };
  });
}
