import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chartsDir } from "@/lib/server/analyze";
import { handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";

/** Serve a generated chart SVG. Charts live in data/charts only. */
export async function GET(_request: Request, ctx: RouteContext<"/api/charts/[fileName]">) {
  const { fileName } = await ctx.params;
  return handle(async () => {
    if (!/^[\w.-]+$/.test(fileName)) throw new InputError("Bad file name.");
    const path = resolve(chartsDir(), fileName);
    if (!path.startsWith(resolve(chartsDir())) || !existsSync(path)) throw new InputError("That chart doesn't exist.");
    const svg = readFileSync(path, "utf8");
    return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" } });
  });
}

