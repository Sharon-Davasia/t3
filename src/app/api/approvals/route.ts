import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { listApprovals } from "@/lib/server/db";
import { resolveApproval } from "@/lib/server/permission-gate";
import { decideTaskApproval } from "@/lib/server/tasks";

export async function GET(request: Request) {
  return handle(async () => {
    const status = new URL(request.url).searchParams.get("status");
    const valid = ["pending", "approved", "rejected", "expired"] as const;
    const filter = status && (valid as readonly string[]).includes(status) ? (status as (typeof valid)[number]) : undefined;
    return { approvals: await listApprovals(filter) };
  });
}

/** Approve or reject a queued request. Rejected actions never run: any linked
 * orchestration task is cancelled and the waiting tool call gets a denial. */
export async function POST(request: Request) {
  return handle(async () => {
    const { id, approved, decidedBy, reason } = await body<{ id?: string; approved?: boolean; decidedBy?: string; reason?: string }>(request);
    if (!id || typeof approved !== "boolean") throw new InputError("id and approved (true/false) are required.");
    const by = decidedBy?.trim() || "the person";
    const approval = await resolveApproval(id, approved, by, reason);
    if (!approval) throw new InputError("That request isn't pending any more.");
    // If the gate was parking a plan task, apply the same decision to the task.
    if (approval.taskId) await decideTaskApproval(approval.taskId, approved, by, reason);
    return { approval };
  });
}
