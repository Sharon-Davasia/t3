import { NextResponse } from "next/server";
import { boot } from "@/lib/server/service";
import { InputError } from "@/lib/server/errors";
import { exportRunDeliverable } from "@/lib/server/orchestrator";

const VALID_FORMATS = new Set(["md", "json", "csv", "slides"]);

/** Export a run deliverable as Markdown report, JSON bundle, CSV task table,
 * or structured slide deck outline. */
export async function GET(request: Request, ctx: RouteContext<"/api/runs/[id]/export">) {
  try {
    await boot();
    const { id } = await ctx.params;
    const raw = (new URL(request.url).searchParams.get("format") || "md").toLowerCase();
    if (!VALID_FORMATS.has(raw)) {
      return NextResponse.json({ error: "format must be md, json, csv, or slides." }, { status: 400 });
    }
    const exported = await exportRunDeliverable(id, raw as "md" | "json" | "csv" | "slides");
    return new NextResponse(exported.body, {
      status: 200,
      headers: {
        "Content-Type": exported.contentType,
        "Content-Disposition": `attachment; filename="${exported.fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const status = error instanceof InputError ? 400 : 500;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status });
  }
}
