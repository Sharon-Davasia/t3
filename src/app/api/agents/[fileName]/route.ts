import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { readAgentSpec, writeAgentSpec } from "@/lib/server/agent-factory";

export async function GET(_request: Request, ctx: RouteContext<"/api/agents/[fileName]">) {
  const { fileName } = await ctx.params;
  return handle(async () => readAgentSpec(decodeURIComponent(fileName)));
}

/** Save an edited spec file and hot-load it immediately. */
export async function PUT(request: Request, ctx: RouteContext<"/api/agents/[fileName]">) {
  const { fileName } = await ctx.params;
  return handle(async () => {
    const { content } = await body<{ content?: string }>(request);
    if (typeof content !== "string") throw new InputError("Provide the file content.");
    return writeAgentSpec(decodeURIComponent(fileName), content);
  });
}
