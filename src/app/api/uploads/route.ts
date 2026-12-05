import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { analyzeFile, listUploads, uploadsDir } from "@/lib/server/analyze";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ALLOWED_EXT = /\.(csv|tsv|xlsx)$/i;

export async function GET() {
  return handle(async () => ({ files: listUploads() }));
}

/** Upload a CSV, TSV, or base64-encoded XLSX file into data/uploads for deterministic analysis. */
export async function POST(request: Request) {
  return handle(async () => {
    const { name, content, encoding } = await body<{
      name?: string;
      content?: string;
      encoding?: "utf8" | "base64";
    }>(request);
    if (!name || !/^[\w.-]+$/.test(name) || name.includes("..")) throw new InputError("Provide a safe file name.");
    if (!ALLOWED_EXT.test(name)) throw new InputError("Supported upload types are .csv, .tsv, and .xlsx.");
    if (typeof content !== "string" || !content.trim()) throw new InputError("Provide the file content.");
    if (encoding === "base64" || name.toLowerCase().endsWith(".xlsx")) {
      const buf = Buffer.from(content, "base64");
      if (buf.byteLength === 0 || buf.byteLength > 5_000_000) throw new InputError("Keep uploads between 1 byte and 5 MB.");
      writeFileSync(join(uploadsDir(), name), buf);
    } else {
      if (Buffer.byteLength(content, "utf8") > 5_000_000) throw new InputError("Keep uploads under 5 MB.");
      writeFileSync(join(uploadsDir(), name), content, "utf8");
    }
    return { file: name, files: listUploads() };
  });
}

/** Run a deterministic analysis over an uploaded dataset (returns tables, validation, funnel, and SVG chart). */
export async function PUT(request: Request) {
  return handle(async () => {
    const { file, metric, column, groupBy, chart } = await body<{
      file?: string;
      metric?: string;
      column?: string;
      groupBy?: string;
      chart?: string;
    }>(request);
    if (!file) throw new InputError("file is required.");
    return analyzeFile(file, {
      metric: metric as "sum" | "mean" | "min" | "max" | "count" | undefined,
      column,
      groupBy,
      chart: chart as "bar" | "line" | "funnel" | "none" | undefined,
    });
  });
}
