// Deterministic spreadsheet & funnel analysis engine (Module F).
// Supports CSV (skipping leading '#' metadata comments) and lightweight .xlsx
// (first worksheet parsed via Node built-in zlib without heavyweight deps).
// Computes exact aggregations, missing-value diagnostics, funnel conversion
// rates with division-by-zero guards, segment comparisons, time-series period
// deltas, downloadable CSV/Markdown tables, and Nexora-styled SVG charts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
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
  return existsSync(uploadsDir())
    ? readdirSync(uploadsDir())
        .filter((f) => !f.startsWith(".") && /\.(csv|tsv|xlsx)$/i.test(f))
        .sort()
    : [];
}

function safeFilePath(baseDir: string, fileName: string): string {
  if (!fileName || !/^[\w.-]+$/.test(fileName) || fileName.includes("..")) {
    throw new InputError("Provide a safe file name (alphanumeric, dots, underscores, hyphens only).");
  }
  const base = resolve(baseDir);
  const full = resolve(join(base, fileName));
  if (!full.startsWith(`${base}${sep}`)) throw new InputError("Blocked unsafe path.");
  return full;
}

interface Table {
  headers: string[];
  rows: string[][];
  comments: string[];
  malformedRowCount: number;
}

/** Parse RFC-4180 style CSV/TSV while skipping leading `#` provenance comments. */
export function parseCsv(text: string, delimiter = ","): Table {
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  const comments: string[] = [];
  const dataLines: string[] = [];
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (dataLines.length === 0 && trimmed.startsWith("#")) {
      comments.push(trimmed.replace(/^#+\s*/, ""));
      continue;
    }
    dataLines.push(line);
  }
  if (dataLines.length < 2) {
    throw new InputError("The spreadsheet needs a header row and at least one data row.");
  }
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
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delimiter) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitLine(dataLines[0]).map((h, i) => h || `column_${i + 1}`);
  let malformedRowCount = 0;
  const rows = dataLines.slice(1).map((line) => {
    const cells = splitLine(line);
    if (cells.length !== headers.length) malformedRowCount++;
    while (cells.length < headers.length) cells.push("");
    return cells.slice(0, headers.length);
  });
  return { headers, rows, comments, malformedRowCount };
}

/** Minimal zero-dependency ZIP entry reader for standard .xlsx workbooks. */
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory (signature 0x06054b50)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new InputError("Invalid XLSX archive (missing ZIP central directory).");
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let pos = cdOffset;
  for (let i = 0; i < cdCount && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) entries.set(name, slice);
    else if (method === 8) {
      try {
        entries.set(name, inflateRawSync(slice));
      } catch {
        // skip unreadable entry
      }
    }
  }
  return entries;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function colLettersToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, idx - 1);
}

/** Parse the first worksheet of an .xlsx file into a Table. */
export function parseXlsx(buf: Buffer): Table {
  const entries = readZipEntries(buf);
  const sheetBuf = entries.get("xl/worksheets/sheet1.xml");
  if (!sheetBuf) throw new InputError("Could not find xl/worksheets/sheet1.xml inside the XLSX file.");
  const sharedStrings: string[] = [];
  const ssBuf = entries.get("xl/sharedStrings.xml");
  if (ssBuf) {
    const ssXml = ssBuf.toString("utf8");
    for (const m of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const text = [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join("");
      sharedStrings.push(text);
    }
  }
  const xml = sheetBuf.toString("utf8");
  const grid: string[][] = [];
  let maxCols = 0;
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cMatch[1];
      const inner = cMatch[2];
      const rAttr = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1];
      const tAttr = attrs.match(/\bt="([^"]+)"/i)?.[1];
      const colIdx = rAttr ? colLettersToIndex(rAttr) : row.length;
      while (row.length <= colIdx) row.push("");
      if (tAttr === "inlineStr") {
        row[colIdx] = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join("").trim();
      } else {
        const v = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? "";
        row[colIdx] = tAttr === "s" ? (sharedStrings[Number(v)] ?? "").trim() : unescapeXml(v).trim();
      }
      maxCols = Math.max(maxCols, row.length);
    }
    if (row.some((c) => c.length > 0)) grid.push(row);
  }
  if (grid.length < 2) throw new InputError("The XLSX worksheet needs a header row and at least one data row.");
  const headers = grid[0].map((h, i) => h || `column_${i + 1}`);
  while (headers.length < maxCols) headers.push(`column_${headers.length + 1}`);
  const rows = grid.slice(1).map((r) => {
    const copy = [...r];
    while (copy.length < headers.length) copy.push("");
    return copy.slice(0, headers.length);
  });
  return { headers, rows, comments: [], malformedRowCount: 0 };
}

/** Parse a currency/comma/percent formatted number strictly. Returns null on blank or non-numeric. */
export function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(na|n\/a|null|none|nan|-|—)$/i.test(trimmed)) return null;
  const normalized = trimmed.replace(/[₹$€£,\s%]/g, "");
  if (!/^[-+]?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Division-by-zero safe ratio returning percentage rounded to 2 decimals, or null when denominator <= 0. */
export function safePct(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return round((numerator / denominator) * 100);
}

/** Division-by-zero safe quotient rounded to 2 decimals, or null when denominator === 0. */
export function safeDiv(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return round(numerator / denominator);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function numericColumns(table: Table): number[] {
  return table.headers
    .map((_, i) => {
      const valid = table.rows.map((r) => parseNumber(r[i])).filter((n): n is number => n !== null);
      const nonEmpty = table.rows.filter((r) => (r[i] ?? "").trim().length > 0).length;
      if (nonEmpty === 0) return -1;
      return valid.length >= Math.max(1, Math.ceil(nonEmpty * 0.6)) ? i : -1;
    })
    .filter((i) => i >= 0);
}

function findCol(headers: string[], patterns: RegExp[]): number {
  for (const p of patterns) {
    const idx = headers.findIndex((h) => p.test(h.trim().toLowerCase()));
    if (idx >= 0) return idx;
  }
  return -1;
}

export interface AnalyzeOptions {
  groupBy?: string;
  chart?: "bar" | "line" | "funnel" | "none";
  metric?: "sum" | "mean" | "min" | "max" | "count";
  column?: string;
}

export interface FunnelMetrics {
  columns: {
    leads?: string;
    applications?: string;
    enrolments?: string;
    revenue?: string;
  };
  totals: {
    leads: number;
    applications: number;
    enrolments: number;
    revenue: number;
  };
  conversionRates: {
    leadToApplicationPct: number | null;
    applicationToEnrolmentPct: number | null;
    overallLeadToEnrolmentPct: number | null;
  };
  unitEconomics: {
    revenuePerLead: number | null;
    revenuePerApplication: number | null;
    revenuePerEnrolment: number | null;
  };
  bottleneck: {
    stage: string;
    dropOffCount: number;
    dropOffPct: number | null;
  } | null;
  chartUrl?: string;
}

export interface SegmentRow {
  segment: string;
  rows: number;
  leads?: number;
  applications?: number;
  enrolments?: number;
  revenue?: number;
  leadToAppPct?: number | null;
  appToEnrolPct?: number | null;
  overallConvPct?: number | null;
  revenuePerEnrolment?: number | null;
  revenueSharePct?: number | null;
}

export interface TimeSeriesPoint {
  period: string;
  rows: number;
  value: number;
  delta: number | null;
  deltaPct: number | null;
  enrolments?: number;
  leads?: number;
}

export interface AnalyzeResult {
  file: string;
  format: "csv" | "tsv" | "xlsx";
  isSyntheticFlagged: boolean;
  comments: string[];
  rows: number;
  columns: string[];
  numericColumns: string[];
  validation: {
    missingByColumn: Record<string, number>;
    invalidNumericByColumn: Record<string, number>;
    malformedRows: number;
  };
  overall: Record<string, number | string | null>;
  grouped?: Array<{ key: string; value: number }>;
  groupedDetailed?: Array<{ key: string; value: number; count: number; sharePct: number | null }>;
  funnel?: FunnelMetrics;
  segments?: Record<string, SegmentRow[]>;
  timeSeries?: { column: string; metric: string; points: TimeSeriesPoint[]; chartUrl?: string };
  chartPath?: string;
  chartUrl?: string;
  charts: Array<{ title: string; kind: string; url: string }>;
  markdownTable?: string;
  tableCsv?: string;
  notes: string[];
}

function compute(values: number[], metric: AnalyzeOptions["metric"]): number {
  if (!values.length) return 0;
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

// ── Nexora-styled deterministic SVG chart generator ─────────────────────

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] ?? c);
}

function truncate(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

function shortNum(n: number): string {
  if (Math.abs(n) >= 10_000_000) return `${round(n / 1_000_000)}M`;
  if (Math.abs(n) >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  if (Math.abs(n) >= 1_000) return `${Math.round(n / 100) / 10}k`;
  return String(round(n));
}

function svgChart(kind: "bar" | "line", data: Array<{ key: string; value: number }>, title: string): string {
  const width = Math.max(480, Math.min(820, 140 + data.length * 88));
  const height = 340;
  const pad = { top: 52, right: 28, bottom: 68, left: 78 };
  const max = Math.max(...data.map((d) => d.value), 1);
  const chartW = width - pad.left - pad.right;
  const chartH = height - pad.top - pad.bottom;
  const scale = (v: number) => Math.max(0, (v / max) * chartH);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, system-ui, -apple-system, sans-serif">`,
    `<rect width="100%" height="100%" rx="12" fill="#FFFFFF" stroke="#E0E4EC" stroke-width="1"/>`,
    `<text x="${pad.left}" y="28" font-size="14" font-weight="600" fill="#101522">${escapeXml(title)}</text>`,
    `<text x="${width - pad.right}" y="28" font-size="10" fill="#697386" text-anchor="end">Nexora Deterministic Analytics</text>`,
    ...[0, 0.25, 0.5, 0.75, 1].map((f) => {
      const y = pad.top + chartH - f * chartH;
      const label = shortNum(max * f);
      return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#E0E4EC" stroke-dasharray="${f === 0 ? "0" : "3 3"}"/><text x="${pad.left - 10}" y="${y + 4}" font-size="11" fill="#697386" text-anchor="end">${escapeXml(label)}</text>`;
    }),
  ];
  const step = chartW / Math.max(1, data.length);
  if (kind === "bar") {
    data.forEach((d, i) => {
      const h = scale(d.value);
      const fill = i === 0 ? "#5269AC" : i === 1 ? "#6B82C4" : "#8FA4DB";
      parts.push(
        `<rect x="${pad.left + i * step + step * 0.16}" y="${pad.top + chartH - h}" width="${Math.max(12, step * 0.68)}" height="${h}" rx="6" fill="${fill}"><title>${escapeXml(d.key)}: ${escapeXml(String(d.value))}</title></rect>`,
        `<text x="${pad.left + i * step + step / 2}" y="${pad.top + chartH - h - 7}" font-size="11" font-weight="600" fill="#101522" text-anchor="middle">${escapeXml(shortNum(d.value))}</text>`,
        `<text x="${pad.left + i * step + step / 2}" y="${height - pad.bottom + 20}" font-size="11" fill="#697386" text-anchor="middle">${escapeXml(truncate(d.key, 15))}</text>`,
      );
    });
  } else {
    const points = data.map((d, i) => `${pad.left + i * step + step / 2},${pad.top + chartH - scale(d.value)}`);
    const area = [
      `${pad.left + step / 2},${pad.top + chartH}`,
      ...points,
      `${pad.left + (data.length - 1) * step + step / 2},${pad.top + chartH}`,
    ].join(" ");
    parts.push(
      `<polygon points="${area}" fill="#ACBFFF" fill-opacity="0.22"/>`,
      `<polyline points="${points.join(" ")}" fill="none" stroke="#5269AC" stroke-width="2.5" stroke-linejoin="round"/>`,
      ...data.map((d, i) => `<circle cx="${pad.left + i * step + step / 2}" cy="${pad.top + chartH - scale(d.value)}" r="4.5" fill="#FFFFFF" stroke="#5269AC" stroke-width="2.5"/>`),
      ...data.map((d, i) => `<text x="${pad.left + i * step + step / 2}" y="${pad.top + chartH - scale(d.value) - 10}" font-size="10.5" font-weight="600" fill="#101522" text-anchor="middle">${escapeXml(shortNum(d.value))}</text>`),
      ...data.map((d, i) => `<text x="${pad.left + i * step + step / 2}" y="${height - pad.bottom + 20}" font-size="11" fill="#697386" text-anchor="middle">${escapeXml(truncate(d.key, 12))}</text>`),
    );
  }
  parts.push("</svg>");
  return parts.join("\n");
}

function svgFunnelChart(stages: Array<{ label: string; value: number; pct: number | null }>, title: string): string {
  const width = 680;
  const height = 270;
  const max = Math.max(...stages.map((s) => s.value), 1);
  const colors = ["#5269AC", "#6B82C4", "#101522"];
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, system-ui, sans-serif">`,
    `<rect width="100%" height="100%" rx="12" fill="#FFFFFF" stroke="#E0E4EC" stroke-width="1"/>`,
    `<text x="28" y="32" font-size="14" font-weight="600" fill="#101522">${escapeXml(title)}</text>`,
    `<text x="${width - 28}" y="32" font-size="10" fill="#697386" text-anchor="end">Computed Funnel Conversion</text>`,
  ];
  stages.forEach((s, i) => {
    const y = 64 + i * 62;
    const barW = Math.max(18, (s.value / max) * 410);
    const pctText = s.pct === null ? "—" : `${s.pct}% of top`;
    parts.push(
      `<text x="28" y="${y + 24}" font-size="12" font-weight="600" fill="#101522">${escapeXml(s.label)}</text>`,
      `<rect x="175" y="${y + 4}" width="410" height="32" rx="6" fill="#F5F6FA"/>`,
      `<rect x="175" y="${y + 4}" width="${barW}" height="32" rx="6" fill="${colors[i % colors.length]}"/>`,
      `<text x="598" y="${y + 18}" font-size="12" font-weight="600" fill="#101522">${escapeXml(s.value.toLocaleString())}</text>`,
      `<text x="598" y="${y + 33}" font-size="10.5" fill="#697386">${escapeXml(pctText)}</text>`,
    );
  });
  parts.push("</svg>");
  return parts.join("\n");
}

function writeChartFile(name: string, svg: string): { path: string; url: string } {
  const safe = name.replace(/[^\w.-]/g, "_");
  const path = join(chartsDir(), safe);
  writeFileSync(path, svg, "utf8");
  return { path: resolve(path), url: `/api/charts/${safe}` };
}

function toCsvEscape(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Run full deterministic spreadsheet analysis over an uploaded CSV, TSV, or XLSX file. */
export function analyzeFile(fileName: string, options: AnalyzeOptions = {}): AnalyzeResult {
  const path = safeFilePath(uploadsDir(), fileName);
  if (!existsSync(path)) throw new InputError(`Upload "${fileName}" first (data/uploads).`);

  const lower = fileName.toLowerCase();
  const format: "csv" | "tsv" | "xlsx" = lower.endsWith(".xlsx") ? "xlsx" : lower.endsWith(".tsv") ? "tsv" : "csv";
  const table =
    format === "xlsx"
      ? parseXlsx(readFileSync(path))
      : parseCsv(readFileSync(path, "utf8"), format === "tsv" ? "\t" : ",");

  const notes: string[] = [];
  const isSyntheticFlagged =
    /synthetic|sample|demo/i.test(fileName) || table.comments.some((c) => /synthetic|sample|not real/i.test(c));
  if (isSyntheticFlagged) {
    notes.push("Dataset is explicitly flagged as SYNTHETIC / SAMPLE data (not real private business performance).");
  }
  if (table.malformedRowCount > 0) {
    notes.push(`${table.malformedRowCount} row(s) had a column count mismatch and were padded/trimmed to header length.`);
  }

  // Row/column validation and missing-value audit
  const missingByColumn: Record<string, number> = {};
  const invalidNumericByColumn: Record<string, number> = {};
  const numCols = numericColumns(table);
  const numColSet = new Set(numCols);

  table.headers.forEach((h, i) => {
    let missing = 0;
    let invalidNum = 0;
    for (const r of table.rows) {
      const raw = (r[i] ?? "").trim();
      if (!raw || /^(na|n\/a|null|none|-|—)$/i.test(raw)) {
        missing++;
      } else if (numColSet.has(i) && parseNumber(raw) === null) {
        invalidNum++;
      }
    }
    if (missing > 0) missingByColumn[h] = missing;
    if (invalidNum > 0) invalidNumericByColumn[h] = invalidNum;
  });

  const numericNames = numCols.map((i) => table.headers[i]);
  const metric = options.metric ?? "sum";
  const targetIdx = options.column
    ? table.headers.findIndex((h) => h.toLowerCase() === options.column!.toLowerCase())
    : (findCol(table.headers, [/revenue|sales|amount|arr|mrr|value/]) >= 0
        ? findCol(table.headers, [/revenue|sales|amount|arr|mrr|value/])
        : (numCols[0] ?? -1));
  if (targetIdx < 0) {
    throw new InputError(`No numeric column${options.column ? ` called "${options.column}"` : ""} available to aggregate.`);
  }
  const targetName = table.headers[targetIdx];

  const targetValues = table.rows.map((r) => parseNumber(r[targetIdx])).filter((n): n is number => n !== null);
  const overall: Record<string, number | string | null> = {
    [`${metric}(${targetName})`]: targetValues.length ? round(compute(targetValues, metric)) : null,
    count: table.rows.length,
    validRows: targetValues.length,
  };
  for (const i of numCols) {
    const col = table.rows.map((r) => parseNumber(r[i])).filter((n): n is number => n !== null);
    overall[`sum(${table.headers[i]})`] = col.length ? round(compute(col, "sum")) : null;
    overall[`mean(${table.headers[i]})`] = col.length ? round(compute(col, "mean")) : null;
    overall[`min(${table.headers[i]})`] = col.length ? round(compute(col, "min")) : null;
    overall[`max(${table.headers[i]})`] = col.length ? round(compute(col, "max")) : null;
  }

  if (targetValues.length < table.rows.length) {
    notes.push(`${table.rows.length - targetValues.length} row(s) had blank or invalid numeric "${targetName}" values and were excluded from aggregation.`);
  }

  const base = fileName.replace(/\.[^.]+$/, "");
  const charts: Array<{ title: string; kind: string; url: string }> = [];

  // Grouping & primary chart
  let grouped: AnalyzeResult["grouped"];
  let groupedDetailed: AnalyzeResult["groupedDetailed"];
  const groupIdx = options.groupBy
    ? table.headers.findIndex((h) => h.toLowerCase() === options.groupBy!.toLowerCase())
    : findCol(table.headers, [/product.?line|product|segment|category|lead.?source|channel/]);
  const explicitOrDefaultGroup = options.groupBy ? groupIdx : groupIdx;
  if (explicitOrDefaultGroup >= 0) {
    const buckets = new Map<string, number[]>();
    for (const row of table.rows) {
      const key = (row[explicitOrDefaultGroup] ?? "").trim() || "(blank)";
      const v = parseNumber(row[targetIdx]);
      if (v === null) continue;
      buckets.set(key, [...(buckets.get(key) ?? []), v]);
    }
    const rawGrouped = [...buckets.entries()]
      .map(([key, vals]) => ({ key, value: round(compute(vals, metric)), count: vals.length }))
      .sort((a, b) => b.value - a.value);
    const totalVal = metric === "sum" ? rawGrouped.reduce((a, b) => a + b.value, 0) : 0;
    groupedDetailed = rawGrouped.map((g) => ({
      ...g,
      sharePct: metric === "sum" ? safePct(g.value, totalVal) : null,
    }));
    if (groupedDetailed.length > 25) {
      notes.push(`Grouped ${groupedDetailed.length} values; table capped at 25 and chart shows top 12 by ${metric}.`);
      groupedDetailed = groupedDetailed.slice(0, 25);
    }
    grouped = groupedDetailed.map(({ key, value }) => ({ key, value }));
  }

  let chartPath: string | undefined;
  let chartUrl: string | undefined;
  const chartKind = options.chart ?? (grouped?.length ? "bar" : "none");
  if (chartKind !== "none" && chartKind !== "funnel" && grouped?.length && explicitOrDefaultGroup >= 0) {
    const title = `${metric}(${targetName}) by ${table.headers[explicitOrDefaultGroup]}`;
    const svg = svgChart(chartKind, grouped.slice(0, 12), title);
    const written = writeChartFile(`${base}-${metric}-by-${table.headers[explicitOrDefaultGroup]}.svg`, svg);
    chartPath = written.path;
    chartUrl = written.url;
    charts.push({ title, kind: chartKind, url: written.url });
  } else if (options.chart && options.chart !== "none" && options.chart !== "funnel" && !grouped?.length) {
    notes.push("No groupBy column found, so no grouped chart was drawn.");
  }

  // Deterministic funnel & conversion analysis (when funnel columns exist)
  const leadsIdx = findCol(table.headers, [/qualified.?leads/, /^leads$/, /inquir|prospect/]);
  const appsIdx = findCol(table.headers, [/application|demo|proposal|opportunity|trial/]);
  const enrolsIdx = findCol(table.headers, [/enrol|enroll|purchase|closed.?won|conversion|units|deals/]);
  const revIdx = findCol(table.headers, [/revenue|sales|amount|arr|mrr/]);

  let funnel: FunnelMetrics | undefined;
  if (leadsIdx >= 0 && (appsIdx >= 0 || enrolsIdx >= 0)) {
    const sumCol = (idx: number) =>
      idx >= 0 ? round(table.rows.map((r) => parseNumber(r[idx])).filter((n): n is number => n !== null).reduce((a, b) => a + b, 0)) : 0;
    const leads = sumCol(leadsIdx);
    const applications = sumCol(appsIdx);
    const enrolments = sumCol(enrolsIdx);
    const revenue = sumCol(revIdx);

    const l2a = appsIdx >= 0 ? safePct(applications, leads) : null;
    const a2e = appsIdx >= 0 && enrolsIdx >= 0 ? safePct(enrolments, applications) : null;
    const l2e = enrolsIdx >= 0 ? safePct(enrolments, leads) : null;

    // Identify biggest percentage drop-off bottleneck safely
    const dropCandidates: Array<{ stage: string; dropOffCount: number; dropOffPct: number | null }> = [];
    if (appsIdx >= 0 && leads > 0) {
      const drop = round(Math.max(0, leads - applications));
      dropCandidates.push({ stage: `${table.headers[leadsIdx]} → ${table.headers[appsIdx]}`, dropOffCount: drop, dropOffPct: safePct(drop, leads) });
    }
    if (appsIdx >= 0 && enrolsIdx >= 0 && applications > 0) {
      const drop = round(Math.max(0, applications - enrolments));
      dropCandidates.push({ stage: `${table.headers[appsIdx]} → ${table.headers[enrolsIdx]}`, dropOffCount: drop, dropOffPct: safePct(drop, applications) });
    }
    dropCandidates.sort((a, b) => (b.dropOffPct ?? -1) - (a.dropOffPct ?? -1));

    const stages = [
      { label: table.headers[leadsIdx], value: leads, pct: leads > 0 ? 100 : null },
      ...(appsIdx >= 0 ? [{ label: table.headers[appsIdx], value: applications, pct: l2a }] : []),
      ...(enrolsIdx >= 0 ? [{ label: table.headers[enrolsIdx], value: enrolments, pct: l2e }] : []),
    ];
    let funnelChartUrl: string | undefined;
    if (options.chart !== "none" && stages.length >= 2) {
      const fTitle = `Conversion Funnel — ${fileName}`;
      const written = writeChartFile(`${base}-funnel.svg`, svgFunnelChart(stages, fTitle));
      funnelChartUrl = written.url;
      charts.push({ title: fTitle, kind: "funnel", url: written.url });
      if (!chartUrl) {
        chartUrl = written.url;
        chartPath = written.path;
      }
    }

    funnel = {
      columns: {
        leads: table.headers[leadsIdx],
        ...(appsIdx >= 0 ? { applications: table.headers[appsIdx] } : {}),
        ...(enrolsIdx >= 0 ? { enrolments: table.headers[enrolsIdx] } : {}),
        ...(revIdx >= 0 ? { revenue: table.headers[revIdx] } : {}),
      },
      totals: { leads, applications, enrolments, revenue },
      conversionRates: {
        leadToApplicationPct: l2a,
        applicationToEnrolmentPct: a2e,
        overallLeadToEnrolmentPct: l2e,
      },
      unitEconomics: {
        revenuePerLead: revIdx >= 0 ? safeDiv(revenue, leads) : null,
        revenuePerApplication: revIdx >= 0 && appsIdx >= 0 ? safeDiv(revenue, applications) : null,
        revenuePerEnrolment: revIdx >= 0 && enrolsIdx >= 0 ? safeDiv(revenue, enrolments) : null,
      },
      bottleneck: dropCandidates[0] ?? null,
      chartUrl: funnelChartUrl,
    };
  }

  // Segment comparison tables (product_line, lead_source, funnel_stage, region, etc.)
  const segmentIndices = table.headers
    .map((h, i) =>
      !numColSet.has(i) && /(product|source|channel|segment|region|stage|tier|campaign)/i.test(h) ? i : -1,
    )
    .filter((i) => i >= 0)
    .slice(0, 4);

  const segments: Record<string, SegmentRow[]> = {};
  const totalRevenueAll =
    revIdx >= 0 ? table.rows.map((r) => parseNumber(r[revIdx]) ?? 0).reduce((a, b) => a + b, 0) : 0;

  for (const sIdx of segmentIndices) {
    const colName = table.headers[sIdx];
    const map = new Map<string, { rows: number; leads: number; apps: number; enrols: number; rev: number }>();
    for (const r of table.rows) {
      const k = (r[sIdx] ?? "").trim() || "(blank)";
      const cur = map.get(k) ?? { rows: 0, leads: 0, apps: 0, enrols: 0, rev: 0 };
      cur.rows++;
      if (leadsIdx >= 0) cur.leads += parseNumber(r[leadsIdx]) ?? 0;
      if (appsIdx >= 0) cur.apps += parseNumber(r[appsIdx]) ?? 0;
      if (enrolsIdx >= 0) cur.enrols += parseNumber(r[enrolsIdx]) ?? 0;
      if (revIdx >= 0) cur.rev += parseNumber(r[revIdx]) ?? 0;
      map.set(k, cur);
    }
    if (map.size > 0 && map.size <= 30) {
      segments[colName] = [...map.entries()]
        .map(([segment, s]) => ({
          segment,
          rows: s.rows,
          ...(leadsIdx >= 0 ? { leads: round(s.leads) } : {}),
          ...(appsIdx >= 0 ? { applications: round(s.apps) } : {}),
          ...(enrolsIdx >= 0 ? { enrolments: round(s.enrols) } : {}),
          ...(revIdx >= 0 ? { revenue: round(s.rev), revenueSharePct: safePct(s.rev, totalRevenueAll) } : {}),
          ...(leadsIdx >= 0 && appsIdx >= 0 ? { leadToAppPct: safePct(s.apps, s.leads) } : {}),
          ...(appsIdx >= 0 && enrolsIdx >= 0 ? { appToEnrolPct: safePct(s.enrols, s.apps) } : {}),
          ...(leadsIdx >= 0 && enrolsIdx >= 0 ? { overallConvPct: safePct(s.enrols, s.leads) } : {}),
          ...(revIdx >= 0 && enrolsIdx >= 0 ? { revenuePerEnrolment: safeDiv(s.rev, s.enrols) } : {}),
        }))
        .sort((a, b) => (b.revenue ?? b.enrolments ?? b.rows) - (a.revenue ?? a.enrolments ?? a.rows));
    }
  }

  // Time-series trend with period-over-period deltas
  const timeIdx = findCol(table.headers, [/month|period|quarter|week|date|year/]);
  let timeSeries: AnalyzeResult["timeSeries"];
  if (timeIdx >= 0) {
    const tMap = new Map<string, { rows: number; val: number; leads: number; enrols: number }>();
    for (const r of table.rows) {
      const p = (r[timeIdx] ?? "").trim();
      if (!p) continue;
      const v = parseNumber(r[targetIdx]);
      if (v === null) continue;
      const cur = tMap.get(p) ?? { rows: 0, val: 0, leads: 0, enrols: 0 };
      cur.rows++;
      cur.val += v;
      if (leadsIdx >= 0) cur.leads += parseNumber(r[leadsIdx]) ?? 0;
      if (enrolsIdx >= 0) cur.enrols += parseNumber(r[enrolsIdx]) ?? 0;
      tMap.set(p, cur);
    }
    const ordered = [...tMap.entries()].sort(([a], [b]) => a.localeCompare(b));
    if (ordered.length >= 2) {
      const points: TimeSeriesPoint[] = ordered.map(([period, cur], idx) => {
        const value = round(cur.val);
        const prev = idx > 0 ? round(ordered[idx - 1][1].val) : null;
        const delta = prev !== null ? round(value - prev) : null;
        const deltaPct = prev !== null ? safePct(value - prev, prev) : null;
        return {
          period,
          rows: cur.rows,
          value,
          delta,
          deltaPct,
          ...(leadsIdx >= 0 ? { leads: round(cur.leads) } : {}),
          ...(enrolsIdx >= 0 ? { enrolments: round(cur.enrols) } : {}),
        };
      });
      let tsChartUrl: string | undefined;
      if (options.chart !== "none") {
        const tsTitle = `${targetName} Trend by ${table.headers[timeIdx]}`;
        const written = writeChartFile(
          `${base}-trend-by-${table.headers[timeIdx]}.svg`,
          svgChart("line", points.slice(-16).map((p) => ({ key: p.period, value: p.value })), tsTitle),
        );
        tsChartUrl = written.url;
        charts.push({ title: tsTitle, kind: "line", url: written.url });
      }
      timeSeries = { column: table.headers[timeIdx], metric: targetName, points, chartUrl: tsChartUrl };
    }
  }

  // Downloadable Markdown & CSV summary table
  let markdownTable: string | undefined;
  let tableCsv: string | undefined;
  if (groupedDetailed?.length && explicitOrDefaultGroup >= 0) {
    const gHeader = table.headers[explicitOrDefaultGroup];
    const mHeader = `${metric}(${targetName})`;
    markdownTable = [
      `| ${gHeader} | ${mHeader} | Rows | Share (%) |`,
      `| --- | ---: | ---: | ---: |`,
      ...groupedDetailed.map((g) => `| ${g.key} | ${g.value.toLocaleString()} | ${g.count} | ${g.sharePct !== null ? `${g.sharePct}%` : "—"} |`),
    ].join("\n");
    tableCsv = [
      [gHeader, mHeader, "rows", "share_pct"].map(toCsvEscape).join(","),
      ...groupedDetailed.map((g) => [g.key, g.value, g.count, g.sharePct ?? ""].map(toCsvEscape).join(",")),
    ].join("\n");
  }

  return {
    file: fileName,
    format,
    isSyntheticFlagged,
    comments: table.comments,
    rows: table.rows.length,
    columns: table.headers,
    numericColumns: numericNames,
    validation: {
      missingByColumn,
      invalidNumericByColumn,
      malformedRows: table.malformedRowCount,
    },
    overall,
    grouped,
    groupedDetailed,
    funnel,
    segments: Object.keys(segments).length ? segments : undefined,
    timeSeries,
    chartPath,
    chartUrl,
    charts,
    markdownTable,
    tableCsv,
    notes,
  };
}
