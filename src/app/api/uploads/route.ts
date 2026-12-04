import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { analyzeFile, listUploads, uploadsDir } from "@/lib/server/analyze";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function GET() {
  return handle(async () => ({ files: listUploads() }));
}

/** Upload a file (CSV) into data/uploads for analysis. */
export async function POST(request: Request) {
  return handle(async () => {
    const { name, content } = await body<{ name?: string; content?: string }>(request);
    if (!name || !/^[\w.-]+$/.test(name) || name.includes("..")) throw new InputError("Provide a safe file name.");
    if (typeof content !== "string" || !content.trim()) throw new InputError("Provide the file content.");
    if (content.length > 5_000_000) throw new InputError("Keep uploads under 5 MB.");
    writeFileSync(join(uploadsDir(), name), content, "utf8");
    return { file: name, files: listUploads() };
  });
}

/** Run a real analysis over an uploaded file. */
export async function PUT(request: Request) {
  return handle(async () => {
    const { file, metric, column, groupBy, chart } = await body<{ file?: string; metric?: string; column?: string; groupBy?: string; chart?: string }>(request);
    if (!file) throw new InputError("file is required.");
    return analyzeFile(file, {
      metric: metric as "sum" | "mean" | "min" | "max" | "count" | undefined,
      column,
      groupBy,
      chart: chart as "bar" | "line" | "none" | undefined,
    });
  });
}
