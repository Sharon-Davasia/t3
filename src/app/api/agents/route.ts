import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { createAgentFromDescription, syncAgentFiles } from "@/lib/server/agent-factory";
import { listBots } from "@/lib/server/db";

export async function GET() {
  return handle(async () => ({ bots: (await listBots()).map((b) => ({ id: b.id, name: b.name, handle: b.handle, title: b.title, agentSpecPath: b.agentSpecPath })) }));
}

/** Create an agent from a natural-language description (FR-B1). */
export async function POST(request: Request) {
  return handle(async () => {
    const { description } = await body<{ description?: string }>(request);
    if (!description) throw new InputError("Describe the agent you want.");
    return { bot: await createAgentFromDescription(description) };
  });
}

/** Re-scan /agents and hot-load changes without a restart (FR-B3). */
export async function PUT() {
  return handle(async () => syncAgentFiles());
}
