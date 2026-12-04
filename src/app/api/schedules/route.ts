import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { createSchedule, listSchedules, runScheduleNow, SCHEDULE_TEMPLATES, updateSchedule, deleteSchedule } from "@/lib/server/scheduler";
import type { ScheduleRecurrence } from "@/lib/shared/types";

export async function GET() {
  return handle(async () => ({ schedules: await listSchedules(), templates: SCHEDULE_TEMPLATES }));
}

export async function POST(request: Request) {
  return handle(async () => {
    const { name, instruction, recurrence, conversationId, enabled } = await body<{
      name?: string;
      instruction?: string;
      recurrence?: ScheduleRecurrence;
      conversationId?: string;
      enabled?: boolean;
    }>(request);
    if (!instruction?.trim()) throw new InputError("The schedule needs an instruction to run.");
    if (!recurrence?.kind) throw new InputError("The schedule needs a recurrence (interval, daily or weekly).");
    return { schedule: await createSchedule({ name: name ?? "Scheduled workflow", instruction, recurrence, conversationId, enabled }) };
  });
}

/** Pause/resume or edit any schedule field. */
export async function PUT(request: Request) {
  return handle(async () => {
    const { id, ...patch } = await body<{ id?: string } & Record<string, unknown>>(request);
    if (!id) throw new InputError("id is required.");
    const updated = await updateSchedule(id, patch as never);
    if (!updated) throw new InputError("That schedule doesn't exist.");
    return { schedule: updated };
  });
}

export async function DELETE(request: Request) {
  return handle(async () => {
    const { id } = await body<{ id?: string }>(request);
    if (!id) throw new InputError("id is required.");
    await deleteSchedule(id);
    return { ok: true };
  });
}

/** Manual run now (FR-I1). */
export async function PATCH(request: Request) {
  return handle(async () => {
    const { id } = await body<{ id?: string }>(request);
    if (!id) throw new InputError("id is required.");
    const result = await runScheduleNow(id);
    if (!result) throw new InputError("That schedule doesn't exist.");
    return result;
  });
}

