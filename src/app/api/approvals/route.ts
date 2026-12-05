import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { listApprovals } from "@/lib/server/db";
import { listToolMetadata, resolveApproval } from "@/lib/server/permission-gate";
import { decideTaskApproval } from "@/lib/server/tasks";
import { respondToApproval } from "@/lib/server/runtime";

export async function GET(request: Request) {
  return handle(async () => {
    const params = new URL(request.url).searchParams;
    const status = params.get("status");
    const valid = ["pending", "approved", "rejected", "expired", "cancelled"] as const;
    const filter = status && (valid as readonly string[]).includes(status) ? (status as (typeof valid)[number]) : undefined;
    const includeTools = params.get("includeTools") === "1";
    return {
      approvals: await listApprovals(filter),
      ...(includeTools ? { toolPolicies: listToolMetadata() } : {}),
    };
  });
}

/** Approve or reject a queued request. Unified across chat approval cards,
 * the central Approval Centre, and orchestration DAG tasks. Rejected actions
 * execute zero times. */
export async function POST(request: Request) {
  return handle(async () => {
    const { id, approved, decidedBy, reason } = await body<{
      id?: string;
      approved?: boolean;
      decidedBy?: string;
      reason?: string;
    }>(request);
    if (!id || typeof approved !== "boolean") throw new InputError("id and approved (true/false) are required.");
    const by = decidedBy?.trim() || "the person";
    const approval = await resolveApproval(id, approved, by, reason);
    if (!approval) throw new InputError("That request isn't pending any more.");

    // Synchronize linked orchestration task (preventing duplicate resolveApproval calls).
    if (approval.taskId) {
      await decideTaskApproval(approval.taskId, approved, by, reason, { fromApprovalId: id });
    }
    // Synchronize linked in-chat Mastra tool-approval card if one exists.
    if (approval.conversationId && approval.toolCallId && approval.botId) {
      await respondToApproval(approval.conversationId, approval.botId, approval.toolCallId, approved).catch(() => {});
    }
    return { approval };
  });
}
