import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { cancelTask, decideTaskApproval, listTasks, reconcileExternalAction } from "@/lib/server/tasks";

export async function GET(request: Request) {
  return handle(async () => {
    const runId = new URL(request.url).searchParams.get("runId") ?? undefined;
    const tasks = runId ? await listTasks(runId) : await listTasks();
    return { tasks };
  });
}

/** Approve/reject a parked task, cancel a task, or reconcile an ambiguous external action. */
export async function POST(request: Request) {
  return handle(async () => {
    const { taskId, approved, decidedBy, reason, cancel, reconcile } = await body<{
      taskId?: string;
      approved?: boolean;
      decidedBy?: string;
      reason?: string;
      cancel?: boolean;
      reconcile?: { idempotencyKey: string; resolution: "confirmed_succeeded" | "confirmed_not_applied"; note?: string };
    }>(request);
    if (!taskId) throw new InputError("taskId is required.");
    if (cancel) return { task: await cancelTask(taskId, reason) };
    if (reconcile?.idempotencyKey) {
      const task = await reconcileExternalAction(taskId, reconcile.idempotencyKey, reconcile.resolution, reconcile.note);
      if (!task) throw new InputError("That task doesn't exist.");
      return { task };
    }
    if (typeof approved !== "boolean") throw new InputError("approved (true/false) is required.");
    const task = await decideTaskApproval(taskId, approved, decidedBy || "the person", reason);
    if (!task) throw new InputError("That task isn't waiting for approval.");
    return { task };
  });
}
