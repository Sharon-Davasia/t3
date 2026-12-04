import { connection } from "next/server";
import { handle } from "@/lib/server/http";
import { usageSummary } from "@/lib/server/db";

export async function GET(request: Request) {
  await connection();
  const since = new URL(request.url).searchParams.get("since") ?? undefined;
  return handle(async () => usageSummary(since || undefined));
}
