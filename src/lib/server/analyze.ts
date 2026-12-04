// Real spreadsheet analysis (module F tool registry). Parses a CSV from the
// uploads folder, computes honest statistics (no LLM arithmetic), writes an
// SVG chart into data/charts, and returns everything the agent needs to
// report. Reading uploads and writing charts stay inside the app's data dir,
// so the tool counts as read-only to the permission gate.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DATA_DIR } from "./config";
import { InputError } from "./errors";

export function uploadsDir(): string {
  const dir = join(DATA_DIR, "uploads");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function chartsDir(): string {
  const dir = join(DATA_DIR, "charts");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function listUploads(): string[] {
  return existsSync(uploadsDir()) ? readdirSync(uploadsDir()).filter((f) => !f.startsWith(".")) : [];
}

interface Table {
  headers: string[];
  rows: string[][];
}

function parseCsv(text: string): Table {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim().length);
  if (lines.length < 2) throw new InputError("The file needs a header row and at least one data row.");
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        out.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitLine(lines[0]);
  const rows = lines.slice(1).map(splitLine);
  return { headers, rows };
}

function numericColumns(table: Table): number[] {
  return table.headers
    .map((h, i) => {
      const values = table.rows.map((r) => Number(r[i]?.replace(/[$,%\s]/g, ""))).filter((n) => Number.isFinite(n));
      return values.length >= Math.max(2, Math.floor(table.rows.length * 0.6)) ? i : -1;
    })
    .filter((i) => i >= 0);
}

export interface AnalyzeOptions {
  groupBy?: string;
  chart?: "bar" | "line" | "none";
  /** Metric: sum|mean|min|max|count applied to the first numeric column (or `column`). */
  metric?: "sum" | "mean" | "min" | "max" | "count";
  column?: string;
}

export interface AnalyzeResult {
  file: string;
  rows: number;
  columns: string[];
  numericColumns: string[];
  overall: Record<string, number | string>;
  grouped?: Array<{ key: string; value: number }>;
  chartPath?: string;
  chartUrl?: string;
  notes: string[];
}

function compute(values: number[], metric: AnalyzeOptions["metric"]): number {
  switch (metric) {
    case "mean":
      return values.reduce((a, b) => a + b, 0) / values.length;
    case "min":
      return Math.min(...values);
    case "max":
      return Math.max(...values);
    case "count":
      return values.length;
    default:
      return values.reduce((a, b) => a + b, 0);
  }
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function svgChart(kind: "bar" | "line", data: Array<{ key: string; value: number }>, title: string): string {
  const width = Math.min(720, 120 + data.length * 90);
  const height = 320;
  const pad = { top: 40, right: 20, bottom: 60, left: 70 };
  const max = Math.max(...data.map((d) => d.value), 1);
  const chartW = width - pad.left - pad.right;
  const chartH = height - pad.top - pad.bottom;
  const scale = (v: number) => (v / max) * chartH;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, sans-serif">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="${pad.left}" y="24" font-size="15" fill="#1a1a1a">${escapeXml(title)}</text>`,
    // y grid
    ...[0, 0.25, 0.5, 0.75, 1].map((f) => {
      const y = pad.top + chartH - f * chartH;
      const label = max >= 10 ? Math.round(max * f) : Math.round((max * f) * 100) / 100;
      return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#e5e7eb"/><text x="${pad.left - 8}" y="${y + 4}" font-size="11" fill="#6b7280" text-anchor="end">${label}</text>`;
    }),
  ];
  const step = chartW / data.length;
  if (kind === "bar") {
    data.forEach((d, i) => {
      const h = scale(d.value);
      parts.push(
        `<rect x="${pad.left + i * step + step * 0.15}" y="${pad.top + chartH - h}" width="${step * 0.7}" height="${h}" rx="4" fill="#2f7df6"/>`,
        `<text x="${pad.left + i * step + step / 2}" y="${pad.top + chartH - h - 6}" font-size="11" fill="#374151" text-anchor="middle">${shortNum(d.value)}</text>`,
        `<text x="${pad.left + i * step + step / 2}" y="${height - pad.bottom + 18}" font-size="11" fill="#374151" text-anchor="middle">${escapeXml(truncate(d.key, 12))}</text>`,
      );
    });
  } else {
    const points = data.map((d, i) => `${pad.left + i * step + step / 2},${pad.top + chartH - scale(d.value)}`);
    parts.push(
      `<polyline points="${points.join(" ")}" fill="none" stroke="#2f7df6" stroke-width="2.5"/>`,
      ...data.map((d, i) => `<circle cx="${pad.left + i * step + step / 2}" cy="${pad.top + chartH - scale(d.value)}" r="4" fill="#2f7df6"/>`),
      ...data.map((d, i) => `<text x="${pad.left + i * step + step / 2}" y="${height - pad.bottom + 18}" font-size="11" fill="#374151" text-anchor="middle">${escapeXml(truncate(d.key, 12))}</text>`),
    );
  }
  parts.push("</svg>");
  return parts.join("\n");
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] ?? c);
}

function truncate(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

function shortNum(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  if (Math.abs(n) >= 1_000) return `${Math.round(n / 100) / 10}k`;
  return String(Math.round(n * 100) / 100);
}

/** Run a real analysis over an uploaded CSV. */
export function analyzeFile(fileName: string, options: AnalyzeOptions = {}): AnalyzeResult {
  if (!/^[\w.-]+$/.test(fileName)) throw new InputError("Bad file name.");
  const path = join(uploadsDir(), fileName);
  if (!existsSync(path)) throw new InputError(`Upload "${fileName}" first (data/uploads).`);
  const table = parseCsv(readFileSync(path, "utf8"));
  const notes: string[] = [];

  const numCols = numericColumns(table);
  const numericNames = numCols.map((i) => table.headers[i]);
  const metric = options.metric ?? "sum";
  const targetIdx = options.column
    ? table.headers.findIndex((h) => h.toLowerCase() === options.column!.toLowerCase())
    : (numCols[0] ?? -1);
  if (targetIdx < 0) throw new InputError(`No numeric column${options.column ? ` called "${options.column}"` : ""} to aggregate.`);
  const targetName = table.headers[targetIdx];

  const values = table.rows.map((r) => Number(r[targetIdx]?.replace(/[$,%\s]/g, ""))).filter((n) => Number.isFinite(n));
  const overall: Record<string, number | string> = {
    [`${metric}(${targetName})`]: round(compute(values, metric)),
    count: table.rows.length,
  };
  for (const i of numCols) {
    const col = table.rows.map((r) => Number(r[i]?.replace(/[$,%\s]/g, ""))).filter((n) => Number.isFinite(n));
    overall[`sum(${table.headers[i]})`] = round(compute(col, "sum"));
    overall[`mean(${table.headers[i]})`] = round(compute(col, "mean"));
  }

  let grouped: Array<{ key: string; value: number }> | undefined;
  const groupIdx = options.groupBy ? table.headers.findIndex((h) => h.toLowerCase() === options.groupBy!.toLowerCase()) : -1;
  if (groupIdx >= 0) {
    const buckets = new Map<string, number[]>();
    for (const row of table.rows) {
      const key = row[groupIdx] || "(blank)";
      const v = Number(row[targetIdx]?.replace(/[$,%\s]/g, ""));
      if (!Number.isFinite(v)) continue;
      buckets.set(key, [...(buckets.get(key) ?? []), v]);
    }
    grouped = [...buckets.entries()]
      .map(([key, vals]) => ({ key, value: round(compute(vals, metric)) }))
      .sort((a, b) => b.value - a.value);
    if (grouped.length > 25) {
      notes.push(`Grouped ${grouped.length} values; chart shows the top 12 by ${metric}.`);
      grouped = grouped.slice(0, 25);
    }
  }

  let chartPath: string | undefined;
  let chartUrl: string | undefined;
  const chartKind = options.chart ?? (grouped ? "bar" : "none");
  if (chartKind !== "none" && grouped?.length) {
    const svg = svgChart(chartKind, grouped.slice(0, 12), `${metric}(${targetName}) by ${table.headers[groupIdx]}`);
    const base = fileName.replace(/\.[^.]+$/, "");
    chartPath = join(chartsDir(), `${base}-${metric}-by-${table.headers[groupIdx]}.svg`.replace(/[^\w.-]/g, "_"));
    writeFileSync(chartPath, svg, "utf8");
    chartUrl = `/api/charts/${chartPath.split(/[\\/]/).pop()}`;
  } else if (chartKind !== "none") {
    notes.push("No groupBy column given, so no chart was drawn (a chart needs groups).");
  }

  if (values.length < table.rows.length) {
    notes.push(`${table.rows.length - values.length} row(s) had a non-numeric ${targetName} and were skipped.`);
  }

  return {
    file: fileName,
    rows: table.rows.length,
    columns: table.headers,
    numericColumns: numericNames,
    overall,
    grouped,
    chartPath: chartPath ? resolve(chartPath) : undefined,
    chartUrl,
    notes,
  };
}
