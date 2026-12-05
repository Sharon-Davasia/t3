import { connection } from "next/server";
import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { listModels } from "@/lib/server/models";
import { preflightProvider } from "@/lib/server/model-router";
import { appStatus } from "@/lib/server/config";

export async function GET(request: Request) {
  await connection();
  const fresh = new URL(request.url).searchParams.has("refresh");
  return handle(async () => ({
    models: await listModels(fresh),
    providers: appStatus().providers,
    mock: appStatus().mock,
  }));
}

/** Optional capability/connectivity preflight check for one LLM provider. */
export async function POST(request: Request) {
  return handle(async () => {
    const { provider } = await body<{ provider?: string }>(request);
    if (!provider?.trim()) throw new InputError("provider is required.");
    return { preflight: await preflightProvider(provider.trim()) };
  });
}
