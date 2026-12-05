import { connection } from "next/server";
import { handle } from "@/lib/server/http";
import { usageSummary } from "@/lib/server/db";
import { listInferenceDiagnostics } from "@/lib/server/inference-budget";

export async function GET(request: Request) {
  await connection();
  const since = new URL(request.url).searchParams.get("since") ?? undefined;
  return handle(async () => ({
    ...(await usageSummary(since || undefined)),
    diagnostics: listInferenceDiagnostics(50),
  }));
}
