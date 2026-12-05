import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import {
  createAgentFromDescription,
  previewAgentFromDescription,
  saveNewAgentYaml,
  syncAgentFiles,
} from "@/lib/server/agent-factory";
import { listBots } from "@/lib/server/db";

export async function GET() {
  return handle(async () => ({
    bots: (await listBots()).map((b) => ({
      id: b.id,
      name: b.name,
      handle: b.handle,
      title: b.title,
      approval: b.approval,
      capabilities: b.capabilities ?? [],
      agentSpecPath: b.agentSpecPath,
    })),
  }));
}

/** Create or preview an agent from a natural-language description (Module B),
 * or save a reviewed YAML draft. */
export async function POST(request: Request) {
  return handle(async () => {
    const payload = await body<{
      description?: string;
      preview?: boolean;
      fileName?: string;
      yaml?: string;
      allowFullPermission?: boolean;
    }>(request);

    if (typeof payload.yaml === "string" && payload.fileName) {
      return {
        bot: await saveNewAgentYaml(payload.fileName, payload.yaml, {
          maxPermission: payload.allowFullPermission === true ? "full" : "controlled",
        }),
      };
    }

    if (!payload.description?.trim()) throw new InputError("Describe the agent you want.");
    if (payload.preview) {
      return { preview: await previewAgentFromDescription(payload.description) };
    }
    return { bot: await createAgentFromDescription(payload.description) };
  });
}

/** Re-scan /agents and hot-load changes without a restart. */
export async function PUT() {
  return handle(async () => syncAgentFiles());
}
