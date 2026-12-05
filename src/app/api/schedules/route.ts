import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import {
  createSchedule,
  deleteSchedule,
  listOccurrences,
  listSchedules,
  runScheduleNow,
  SCHEDULE_TEMPLATES,
  updateSchedule,
} from "@/lib/server/scheduler";
import type { RunBudget, ScheduleRecurrence } from "@/lib/shared/types";

export async function GET(request: Request) {
  return handle(async () => {
    const scheduleId = new URL(request.url).searchParams.get("scheduleId") ?? undefined;
    return {
      schedules: await listSchedules(),
      occurrences: await listOccurrences(scheduleId, 100),
      templates: SCHEDULE_TEMPLATES,
    };
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const {
      name,
      instruction,
      recurrence,
      conversationId,
      enabled,
      timezone,
      missedRunPolicy,
      preventOverlap,
      budget,
    } = await body<{
      name?: string;
      instruction?: string;
      recurrence?: ScheduleRecurrence;
      conversationId?: string;
      enabled?: boolean;
      timezone?: string;
      missedRunPolicy?: "catch_up_once" | "skip";
      preventOverlap?: boolean;
      budget?: RunBudget;
    }>(request);
    if (!instruction?.trim()) throw new InputError("The schedule needs an instruction to run.");
    if (!recurrence?.kind) throw new InputError("The schedule needs a recurrence (interval, daily or weekly).");
    return {
      schedule: await createSchedule({
        name: name ?? "Scheduled workflow",
        instruction,
        recurrence,
        conversationId,
        enabled,
        timezone,
        missedRunPolicy,
        preventOverlap,
        budget,
      }),
    };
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

/** Manual run now (Module I). */
export async function PATCH(request: Request) {
  return handle(async () => {
    const { id } = await body<{ id?: string }>(request);
    if (!id) throw new InputError("id is required.");
    const result = await runScheduleNow(id);
    if (!result) throw new InputError("That schedule doesn't exist.");
    return result;
  });
}
