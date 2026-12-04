import { handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { cancelRun, getRun, listTasks } from "@/lib/server/tasks";

export async function GET(_request: Request, ctx: RouteContext<"/api/runs/[id]">) {
  const { id } = await ctx.params;
  return handle(async () => {
    const run = await getRun(id);
    if (!run) throw new InputError("That run doesn't exist.");
    return { run, tasks: await listTasks(id) };
  });
}

export async function DELETE(_request: Request, ctx: RouteContext<"/api/runs/[id]">) {
  const { id } = await ctx.params;
  return handle(async () => {
    await cancelRun(id);
    return { ok: true };
  });
}
