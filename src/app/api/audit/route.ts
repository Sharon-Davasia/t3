import { handle } from "@/lib/server/http";
import { auditLog } from "@/lib/server/permission-gate";

export async function GET(request: Request) {
  return handle(async () => {
    const limit = Number(new URL(request.url).searchParams.get("limit") || 200);
    return { entries: await auditLog(Math.min(Math.max(limit, 1), 1000)) };
  });
}
