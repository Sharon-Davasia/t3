// Provider- and model-aware inference budgeting, prompt compaction, shared
// rate-limit coordination, and sanitized inference diagnostics.
//
// IMPORTANT: Default Groq limits (TPM=8000, maxRequestTokens=7000,
// maxOutputTokens=1024) are configurable account defaults for tight free/on-demand
// tiers — NOT universal provider limits. Override via .env variables
// (NEXORA_GROQ_TPM, NEXORA_<PROVIDER>_TPM, NEXORA_MODEL_<MODEL>_TPM, or
// NEXORA_MODEL_LIMITS_JSON) without changing code.
//
// Design:
// - Enforced directly at the LanguageModelV2 boundary (`doGenerate` & `doStream`)
//   so EVERY outgoing inference call (planner, AgentController, DMs, multi-step
//   research tool loops, fallback switches, room collaboration, scheduled runs)
//   respects the selected model's actual limits regardless of caller options.
// - Never retries an identical oversized request repeatedly; applies progressive
//   evidence-preserving context compaction (keeping security instructions & URLs)
//   and throws OversizedRequestError if it still cannot fit so fallback chains
//   can try an eligible alternate model.
// - Rate-limits inference dispatch separately so independent DAG tasks still run
//   concurrently with real overlapping execution timestamps.
import { randomUUID } from "node:crypto";
import type { InferenceDiagnostic } from "@/lib/shared/types";
import { redactSecrets } from "./memory-files";

// ── configurable provider / model limits ────────────────────────────────

export interface InferenceLimitConfig {
  provider: string;
  modelRef: string;
  /** Tokens-per-minute quota (null = unbounded locally). */
  tpm: number | null;
  /** Requests-per-minute quota (null = unbounded locally). */
  rpm: number | null;
  /** Maximum total tokens allowed for a single call (input + schemas + reasoning + output). */
  maxRequestTokens: number | null;
  /** Requested completion token cap propagated to `maxOutputTokens` (`max_tokens`). */
  maxOutputTokens: number;
  /** Minimum output tokens allowed during aggressive compaction step-down. */
  minOutputTokens: number;
  /** Conservative safety headroom for reasoning-enabled models when estimating calls. */
  reasoningBufferTokens: number;
  /** True when limits came from a per-model override (gets its own limiter bucket). */
  modelSpecificBucket: boolean;
  /** Human-readable sanitized config source label. */
  source: string;
}

interface LimitOverride {
  tpm?: number | null;
  rpm?: number | null;
  maxRequestTokens?: number | null;
  maxOutputTokens?: number;
  minOutputTokens?: number;
  reasoningBufferTokens?: number;
}

const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_GROQ_TPM = 8000;
const DEFAULT_GROQ_MAX_REQUEST_TOKENS = 7000;
const DEFAULT_GROQ_RPM = 30;
const DEFAULT_MAX_WAIT_MS = 65_000;
const WINDOW_MS = 60_000;

function parseOptionalPositiveInt(raw: string | undefined): number | null | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  if (n <= 0) return null; // Explicit 0 disables that cap
  return Math.floor(n);
}

function normalizeEnvKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function isReasoningModel(ref: string): boolean {
  return /\b(gpt-oss|qwen3|deepseek|r1|o1|o3|o4|thinking|kimi-k3|nemotron-3|minimax-m3)\b/i.test(ref);
}

function parseModelLimitsJson(): Record<string, LimitOverride> {
  const raw = process.env.NEXORA_MODEL_LIMITS_JSON?.trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, LimitOverride>;
  } catch {
    return {};
  }
}

function splitRef(ref: string): { provider: string; model: string } {
  const i = ref.indexOf("/");
  if (i <= 0) return { provider: ref || "unknown", model: ref || "unknown" };
  return { provider: ref.slice(0, i).toLowerCase(), model: ref.slice(i + 1) };
}

/** Resolve effective configurable inference limits for a specific `<provider>/<model>` ref. */
export function effectiveLimitsForModel(modelRef: string): InferenceLimitConfig {
  const { provider, model } = splitRef(modelRef);
  const globalOut = parseOptionalPositiveInt(process.env.NEXORA_MAX_OUTPUT_TOKENS);
  let maxOutputTokens = typeof globalOut === "number" ? globalOut : DEFAULT_MAX_OUTPUT_TOKENS;
  let tpm: number | null = null;
  let rpm: number | null = null;
  let maxRequestTokens: number | null = null;
  let minOutputTokens = 256;
  let reasoningBufferTokens = isReasoningModel(modelRef) ? 160 : 0;
  let modelSpecificBucket = false;
  const sources: string[] = [];

  // 1. Account-level defaults for tight providers (explicitly overridable via env)
  if (provider === "groq") {
    tpm = DEFAULT_GROQ_TPM;
    maxRequestTokens = DEFAULT_GROQ_MAX_REQUEST_TOKENS;
    rpm = DEFAULT_GROQ_RPM;
    // On Groq, `max_tokens` already encompasses reasoning + answer tokens,
    // so only a small tokenizer drift buffer is needed beyond input + max_tokens.
    reasoningBufferTokens = isReasoningModel(modelRef) ? 120 : 0;
    sources.push("groq-account-default");
  }

  // 2. Per-provider env vars: NEXORA_<PROVIDER>_TPM / _RPM / _MAX_REQUEST_TOKENS / _MAX_OUTPUT_TOKENS
  const pKey = normalizeEnvKey(provider);
  const provTpm = parseOptionalPositiveInt(process.env[`NEXORA_${pKey}_TPM`]);
  const provRpm = parseOptionalPositiveInt(process.env[`NEXORA_${pKey}_RPM`]);
  const provMaxReq = parseOptionalPositiveInt(process.env[`NEXORA_${pKey}_MAX_REQUEST_TOKENS`]);
  const provMaxOut = parseOptionalPositiveInt(process.env[`NEXORA_${pKey}_MAX_OUTPUT_TOKENS`]);

  if (provTpm !== undefined) {
    tpm = provTpm;
    sources.push(`env:NEXORA_${pKey}_TPM`);
    // If operator raised/lowered TPM without explicitly overriding MAX_REQUEST_TOKENS, scale safely.
    if (provMaxReq === undefined) {
      maxRequestTokens = provTpm === null ? null : Math.max(512, Math.floor(provTpm * 0.875));
    }
  }
  if (provRpm !== undefined) {
    rpm = provRpm;
    sources.push(`env:NEXORA_${pKey}_RPM`);
  }
  if (provMaxReq !== undefined) {
    maxRequestTokens = provMaxReq;
    sources.push(`env:NEXORA_${pKey}_MAX_REQUEST_TOKENS`);
  }
  if (typeof provMaxOut === "number") {
    maxOutputTokens = provMaxOut;
    sources.push(`env:NEXORA_${pKey}_MAX_OUTPUT_TOKENS`);
  }

  // 3. Per-model JSON overrides: NEXORA_MODEL_LIMITS_JSON
  const jsonMap = parseModelLimitsJson();
  const jsonHit = jsonMap[modelRef] ?? jsonMap[model];
  if (jsonHit && typeof jsonHit === "object") {
    if (jsonHit.tpm !== undefined) {
      tpm = jsonHit.tpm === null || jsonHit.tpm <= 0 ? null : Math.floor(jsonHit.tpm);
      modelSpecificBucket = true;
      if (jsonHit.maxRequestTokens === undefined) {
        maxRequestTokens = tpm === null ? null : Math.max(512, Math.floor(tpm * 0.875));
      }
    }
    if (jsonHit.rpm !== undefined) {
      rpm = jsonHit.rpm === null || jsonHit.rpm <= 0 ? null : Math.floor(jsonHit.rpm);
      modelSpecificBucket = true;
    }
    if (jsonHit.maxRequestTokens !== undefined) {
      maxRequestTokens =
        jsonHit.maxRequestTokens === null || jsonHit.maxRequestTokens <= 0 ? null : Math.floor(jsonHit.maxRequestTokens);
    }
    if (typeof jsonHit.maxOutputTokens === "number" && jsonHit.maxOutputTokens > 0) {
      maxOutputTokens = Math.floor(jsonHit.maxOutputTokens);
    }
    if (typeof jsonHit.minOutputTokens === "number" && jsonHit.minOutputTokens >= 64) {
      minOutputTokens = Math.floor(jsonHit.minOutputTokens);
    }
    if (typeof jsonHit.reasoningBufferTokens === "number" && jsonHit.reasoningBufferTokens >= 0) {
      reasoningBufferTokens = Math.floor(jsonHit.reasoningBufferTokens);
    }
    sources.push("env:NEXORA_MODEL_LIMITS_JSON");
  }

  // 4. Per-model env vars: NEXORA_MODEL_<PROVIDER>_<MODEL>_TPM, etc.
  const mKey = normalizeEnvKey(modelRef);
  const mTpm = parseOptionalPositiveInt(process.env[`NEXORA_MODEL_${mKey}_TPM`]);
  const mRpm = parseOptionalPositiveInt(process.env[`NEXORA_MODEL_${mKey}_RPM`]);
  const mMaxReq = parseOptionalPositiveInt(process.env[`NEXORA_MODEL_${mKey}_MAX_REQUEST_TOKENS`]);
  const mMaxOut = parseOptionalPositiveInt(process.env[`NEXORA_MODEL_${mKey}_MAX_OUTPUT_TOKENS`]);
  if (mTpm !== undefined) {
    tpm = mTpm;
    modelSpecificBucket = true;
    if (mMaxReq === undefined) {
      maxRequestTokens = mTpm === null ? null : Math.max(512, Math.floor(mTpm * 0.875));
    }
    sources.push(`env:NEXORA_MODEL_${mKey}_TPM`);
  }
  if (mRpm !== undefined) {
    rpm = mRpm;
    modelSpecificBucket = true;
    sources.push(`env:NEXORA_MODEL_${mKey}_RPM`);
  }
  if (mMaxReq !== undefined) {
    maxRequestTokens = mMaxReq;
    sources.push(`env:NEXORA_MODEL_${mKey}_MAX_REQUEST_TOKENS`);
  }
  if (typeof mMaxOut === "number") {
    maxOutputTokens = mMaxOut;
    sources.push(`env:NEXORA_MODEL_${mKey}_MAX_OUTPUT_TOKENS`);
  }

  // Never allow maxRequestTokens to exceed a configured TPM quota.
  if (tpm !== null && (maxRequestTokens === null || maxRequestTokens > tpm)) {
    maxRequestTokens = Math.max(256, Math.floor(tpm * 0.92));
  }
  // Never allow maxOutputTokens to consume more than half of a tight single-request budget.
  if (maxRequestTokens !== null && maxOutputTokens > Math.floor(maxRequestTokens * 0.5)) {
    maxOutputTokens = Math.max(128, Math.floor(maxRequestTokens * 0.35));
  }
  if (minOutputTokens > maxOutputTokens) {
    minOutputTokens = Math.max(64, Math.floor(maxOutputTokens * 0.5));
  }

  return {
    provider,
    modelRef,
    tpm,
    rpm,
    maxRequestTokens,
    maxOutputTokens,
    minOutputTokens,
    reasoningBufferTokens,
    modelSpecificBucket,
    source: sources.length ? sources.join(",") : "global-default",
  };
}

/** True when a model ref has a tight single-request budget (<= 16,000 tokens). */
export function isTightBudgetModel(modelRef: string): boolean {
  const lim = effectiveLimitsForModel(modelRef);
  return (lim.maxRequestTokens !== null && lim.maxRequestTokens <= 16_000) || (lim.tpm !== null && lim.tpm <= 16_000);
}

// ── structured error classes ────────────────────────────────────────────

export class OversizedRequestError extends Error {
  readonly kind = "oversized_request" as const;
  readonly retryable = false;
  readonly modelRef: string;
  readonly requestedTokens: number;
  readonly limitTokens: number;
  readonly reductionActions: string[];

  constructor(params: {
    modelRef: string;
    requestedTokens: number;
    limitTokens: number;
    reductionActions: string[];
    detail?: string;
  }) {
    super(
      params.detail ??
        `Request too large for ${params.modelRef}: estimated ${params.requestedTokens.toLocaleString()} tokens exceeds single-request allowance of ${params.limitTokens.toLocaleString()} tokens even after context compaction (${params.reductionActions.join(", ") || "none"}).`,
    );
    this.name = "OversizedRequestError";
    this.modelRef = params.modelRef;
    this.requestedTokens = params.requestedTokens;
    this.limitTokens = params.limitTokens;
    this.reductionActions = params.reductionActions;
  }
}

export class RateLimitWaitExceededError extends Error {
  readonly kind = "rate_limit" as const;
  readonly retryable = true;
  readonly modelRef: string;
  readonly waitMs: number;
  readonly maxWaitMs: number;

  constructor(modelRef: string, waitMs: number, maxWaitMs: number) {
    super(
      `Provider rate limit for ${modelRef} requires waiting ${Math.ceil(waitMs / 1000)}s, exceeding max wait budget (${Math.ceil(maxWaitMs / 1000)}s).`,
    );
    this.name = "RateLimitWaitExceededError";
    this.modelRef = modelRef;
    this.waitMs = waitMs;
    this.maxWaitMs = maxWaitMs;
  }
}

export class RateLimitAbortedError extends Error {
  readonly kind = "aborted" as const;
  readonly retryable = false;

  constructor(message = "Inference cancelled while waiting for provider rate-limit capacity.") {
    super(message);
    this.name = "RateLimitAbortedError";
  }
}

// ── header & Groq message parsing ───────────────────────────────────────

/** Parse Go-style duration strings used by Groq/OpenAI headers (`1m2.5s`, `4.2s`, `350ms`, `12`). */
export function parseGoDurationMs(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.ceil(Number(s) * 1000);
  let total = 0;
  let matched = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2];
    if (unit === "ms") total += val;
    else if (unit === "s") total += val * 1000;
    else if (unit === "m") total += val * 60_000;
    else if (unit === "h") total += val * 3_600_000;
  }
  return matched ? Math.ceil(total) : null;
}

/** Parse Retry-After header (seconds or HTTP-date) or inline `try again in Xs` text. */
export function parseRetryAfterMs(
  headers?: Record<string, string | undefined> | Headers | null,
  errorMessage?: string,
): number | null {
  const get = (k: string): string | undefined => {
    if (!headers) return undefined;
    if (typeof (headers as Headers).get === "function") return (headers as Headers).get(k) ?? undefined;
    const rec = headers as Record<string, string | undefined>;
    const key = Object.keys(rec).find((x) => x.toLowerCase() === k.toLowerCase());
    return key ? rec[key] : undefined;
  };
  const ra = get("retry-after-ms");
  if (ra && /^\d+(?:\.\d+)?$/.test(ra.trim())) return Math.ceil(Number(ra.trim()));
  const retryAfter = get("retry-after");
  if (retryAfter) {
    const trimmed = retryAfter.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000);
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - Date.now());
  }
  const resetTok = parseGoDurationMs(get("x-ratelimit-reset-tokens"));
  if (resetTok !== null && resetTok > 0) return resetTok;
  const resetReq = parseGoDurationMs(get("x-ratelimit-reset-requests"));
  if (resetReq !== null && resetReq > 0) return resetReq;

  if (errorMessage) {
    const m = errorMessage.match(/try again in\s+([0-9.]+(?:\s*(?:ms|s|m|h|seconds?|minutes?))+)/i);
    if (m) {
      const normalized = m[1].replace(/\s+/g, "").replace(/seconds?/i, "s").replace(/minutes?/i, "m");
      const dur = parseGoDurationMs(normalized);
      if (dur !== null) return dur;
    }
  }
  return null;
}

/** Extract `Limit 8000, Requested 10434` details from Groq/OpenAI TPM error strings. */
export function parseTpmLimitMessage(message: string): { limitTokens?: number; requestedTokens?: number; isSingleRequestTooLarge: boolean } {
  const m = message.match(/limit\s+([\d,]+)\s*,\s*requested\s+([\d,]+)/i);
  const limitTokens = m ? Number(m[1].replace(/,/g, "")) : undefined;
  const requestedTokens = m ? Number(m[2].replace(/,/g, "")) : undefined;
  const explicitTooLarge =
    /request too large|payload too large|reduce your message size|\b413\b/i.test(message) ||
    (typeof limitTokens === "number" &&
      typeof requestedTokens === "number" &&
      Number.isFinite(limitTokens) &&
      Number.isFinite(requestedTokens) &&
      requestedTokens > limitTokens &&
      !/used\s+[\d,]+/i.test(message));
  return {
    limitTokens: Number.isFinite(limitTokens) ? limitTokens : undefined,
    requestedTokens: Number.isFinite(requestedTokens) ? requestedTokens : undefined,
    isSingleRequestTooLarge: explicitTooLarge,
  };
}

// ── token estimation ────────────────────────────────────────────────────

/** Conservative token estimator accounting for denser JSON/URL/code tokenization. */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  const len = text.length;
  // Count JSON/punctuation/URL density so structured schemas & URLs are never underestimated.
  const denseChars = (text.match(/[{}\[\]":,/\\=<>|()_]/g) ?? []).length;
  const density = denseChars / Math.max(1, len);
  const charsPerToken = density > 0.14 ? 2.75 : density > 0.08 ? 3.1 : 3.5;
  return Math.ceil(len / charsPerToken);
}

export interface PromptPartLike {
  type?: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  args?: unknown;
  output?: unknown;
  result?: unknown;
  [key: string]: unknown;
}

export interface PromptMessageLike {
  role: string;
  content: string | PromptPartLike[];
  [key: string]: unknown;
}

export interface ToolDefLike {
  name?: string;
  type?: string;
  description?: string;
  inputSchema?: unknown;
  parameters?: unknown;
  [key: string]: unknown;
}

export interface LanguageModelCallLike {
  prompt: PromptMessageLike[];
  tools?: ToolDefLike[];
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
  [key: string]: unknown;
}

export interface TokenBreakdown {
  systemTokens: number;
  historyTokens: number;
  toolResultTokens: number;
  toolSchemaTokens: number;
  framingTokens: number;
  estimatedInputTokens: number;
  reasoningReserveTokens: number;
  requestedOutputTokens: number;
  totalEstimatedTokens: number;
}

function serializeSafe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function estimateToolSchemaTokens(tools?: ToolDefLike[]): number {
  if (!tools || !tools.length) return 0;
  let total = 16; // top-level tool framing
  for (const t of tools) {
    total += 18 + estimateTokensFromText(serializeSafe(t));
  }
  return total;
}

export function estimateCallTokens(
  options: LanguageModelCallLike,
  limits: Pick<InferenceLimitConfig, "maxOutputTokens" | "reasoningBufferTokens">,
): TokenBreakdown {
  let systemTokens = 0;
  let historyTokens = 0;
  let toolResultTokens = 0;
  let framingTokens = 12;

  for (const msg of options.prompt ?? []) {
    framingTokens += 6;
    const raw =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .map((p) => {
                if (p.type === "text" && typeof p.text === "string") return p.text;
                return serializeSafe(p);
              })
              .join("\n")
          : serializeSafe(msg.content);
    const tok = estimateTokensFromText(raw);
    if (msg.role === "system") systemTokens += tok;
    else if (msg.role === "tool") toolResultTokens += tok;
    else historyTokens += tok;
  }

  const toolSchemaTokens = estimateToolSchemaTokens(options.tools);
  const estimatedInputTokens = systemTokens + historyTokens + toolResultTokens + toolSchemaTokens + framingTokens;
  const requestedOutputTokens =
    typeof options.maxOutputTokens === "number" && options.maxOutputTokens > 0
      ? Math.floor(options.maxOutputTokens)
      : limits.maxOutputTokens;
  const reasoningReserveTokens = limits.reasoningBufferTokens;

  return {
    systemTokens,
    historyTokens,
    toolResultTokens,
    toolSchemaTokens,
    framingTokens,
    estimatedInputTokens,
    reasoningReserveTokens,
    requestedOutputTokens,
    totalEstimatedTokens: estimatedInputTokens + requestedOutputTokens + reasoningReserveTokens,
  };
}

// ── evidence-preserving context & tool result compaction ────────────────

/** Extract unique http(s) URLs from arbitrary text so truncation never drops citations. */
function extractUrls(text: string, max = 10): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) {
    const clean = m[0].replace(/[.,;:]+$/, "");
    if (!seen.has(clean)) seen.add(clean);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/** Compact retrieved web search / fetch / Tavily payloads while keeping URLs, titles, dates & key excerpts. */
export function compactWebPayload(value: unknown, maxTextChars = 1200, maxResults = 4): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (value.length <= maxTextChars) return value;
    const urls = extractUrls(value, 6);
    const suffix = urls.length ? `\n[compacted; preserved URLs: ${urls.join(", ")}]` : "\n[compacted]";
    return `${value.slice(0, Math.max(120, maxTextChars - suffix.length))}${suffix}`;
  }
  if (typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;

  // Search result array shape (keylessSearch, Tavily search, crawl)
  if (Array.isArray(obj.results)) {
    const perSnippet = Math.max(110, Math.floor(maxTextChars / Math.max(1, Math.min(obj.results.length, maxResults))));
    const seenUrls = new Set<string>();
    const results: unknown[] = [];
    for (const item of obj.results) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const url = typeof r.url === "string" ? r.url : undefined;
      if (url && seenUrls.has(url)) continue;
      if (url) seenUrls.add(url);
      const rawSnippet =
        typeof r.snippet === "string"
          ? r.snippet
          : typeof r.content === "string"
            ? r.content
            : typeof r.rawContent === "string"
              ? r.rawContent
              : typeof r.raw_content === "string"
                ? r.raw_content
                : "";
      results.push({
        ...(r.title ? { title: String(r.title).slice(0, 140) } : {}),
        ...(url ? { url } : {}),
        ...(r.accessedAt ? { accessedAt: r.accessedAt } : {}),
        ...(rawSnippet ? { snippet: rawSnippet.replace(/\s+/g, " ").trim().slice(0, perSnippet) } : {}),
      });
      if (results.length >= maxResults) break;
    }
    return {
      ...(obj.provider ? { provider: obj.provider } : {}),
      ...(obj.accessedAt ? { accessedAt: obj.accessedAt } : {}),
      ...(obj.answer ? { answer: String(obj.answer).slice(0, 360) } : {}),
      ...(obj.insufficientEvidence !== undefined ? { insufficientEvidence: obj.insufficientEvidence } : {}),
      ...(obj.error ? { error: String(obj.error).slice(0, 180) } : {}),
      results,
      ...(obj.results.length > results.length ? { omittedResults: obj.results.length - results.length } : {}),
    };
  }

  // Single-page fetch shape (web_fetch)
  if (typeof obj.finalUrl === "string" || (typeof obj.url === "string" && typeof obj.text === "string")) {
    const text = typeof obj.text === "string" ? obj.text : "";
    const trimmed = text.length > maxTextChars;
    return {
      url: obj.url,
      ...(obj.finalUrl ? { finalUrl: obj.finalUrl } : {}),
      ...(obj.status !== undefined ? { status: obj.status } : {}),
      ...(obj.title ? { title: String(obj.title).slice(0, 160) } : {}),
      ...(obj.accessedAt ? { accessedAt: obj.accessedAt } : {}),
      ...(obj.excerpt ? { excerpt: String(obj.excerpt).slice(0, 260) } : {}),
      text: trimmed ? `${text.slice(0, maxTextChars)}\n[truncated to fit token budget]` : text,
      truncated: Boolean(obj.truncated || trimmed),
      ...(obj.accessDenied ? { accessDenied: true } : {}),
      ...(obj.insufficientEvidence ? { insufficientEvidence: true } : {}),
      ...(obj.note ? { note: String(obj.note).slice(0, 180) } : {}),
    };
  }

  // Generic object tool result (e.g. analyze_data, GitHub inspect)
  const raw = serializeSafe(obj);
  if (raw.length <= maxTextChars) return obj;
  const urls = extractUrls(raw, 6);
  return {
    compacted: true,
    preview: raw.slice(0, Math.max(160, maxTextChars - 140)),
    ...(urls.length ? { preservedUrls: urls } : {}),
    originalChars: raw.length,
  };
}

/** Compact an upstream DAG task output to fit within `maxChars` while preserving headings, bullets, and all URLs. */
export function compactUpstreamOutput(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const urls = extractUrls(trimmed, 8);
  const headBudget = Math.max(160, maxChars - (urls.length ? Math.min(360, urls.join("\n").length + 40) : 40));
  const head = trimmed.slice(0, headBudget).replace(/\s+\S*$/, "");
  const missingUrls = urls.filter((u) => !head.includes(u));
  const urlFooter = missingUrls.length ? `\n\nPreserved source URLs:\n${missingUrls.map((u) => `- ${u}`).join("\n")}` : "";
  return `${head}\n… [compacted from ${trimmed.length} chars]${urlFooter}`;
}

function clonePrompt(prompt: PromptMessageLike[]): PromptMessageLike[] {
  return prompt.map((m) => ({
    ...m,
    content: Array.isArray(m.content) ? m.content.map((p) => ({ ...p })) : m.content,
  }));
}

function getMessageText(msg: PromptMessageLike): string {
  if (typeof msg.content === "string") return msg.content;
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text!)
    .join("\n");
}

function setMessageText(msg: PromptMessageLike, text: string): void {
  if (typeof msg.content === "string") {
    msg.content = text;
  } else if (Array.isArray(msg.content)) {
    const nonText = msg.content.filter((p) => p.type !== "text");
    msg.content = [{ type: "text", text }, ...nonText];
  }
}

/** Trim non-security sections of a system prompt; NEVER removes `## Workspace & Security Policy`. */
function trimSystemPromptText(text: string, level: "mild" | "aggressive"): { text: string; changed: boolean } {
  let out = text;
  const orig = out;

  // 1. Always keep `## Workspace & Security Policy` completely intact.
  const dropOrCapSection = (heading: string, maxBodyChars: number) => {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(${escaped}[\\s\\S]*?)(?=\\n###? |$)`, "g");
    out = out.replace(re, (match) => {
      if (match.length <= maxBodyChars) return match;
      if (maxBodyChars === 0) return "";
      return `${match.slice(0, maxBodyChars).trimEnd()}\n… [trimmed to fit inference budget]`;
    });
  };

  // Drop oldest historical task log first; keep user preferences!
  dropOrCapSection("### Historical task context", level === "aggressive" ? 0 : 280);
  dropOrCapSection("### Decisions log", level === "aggressive" ? 180 : 420);
  dropOrCapSection("### Shared project context", level === "aggressive" ? 450 : 750);
  dropOrCapSection("### User preferences", level === "aggressive" ? 450 : 700);
  dropOrCapSection("## Individual Memory", level === "aggressive" ? 450 : 900);

  if (level === "aggressive") {
    // Trim verbose QuickJS code-mode stubs if present, never touching Security Policy.
    dropOrCapSection("## Code Mode", 250);
    dropOrCapSection("## What you can do", 360);
    out = out.replace(/```ts[\s\S]{400,}?```/g, "```ts\n// [code stubs compacted to fit token budget]\n```");
  }

  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return { text: out, changed: out !== orig };
}

/** Deduplicate identical `### Skill: <name>` blocks inside prompt messages. */
function deduplicateSkillsInText(text: string, maxCharsPerSkill?: number): { text: string; changed: boolean } {
  const seen = new Set<string>();
  let changed = false;
  const out = text.replace(/### Skill:\s*([^\n]+)\n[\s\S]*?(?=\n### Skill:|\n## |\n# |$)/g, (block, rawName) => {
    const name = String(rawName).trim().toLowerCase();
    if (seen.has(name)) {
      changed = true;
      return "";
    }
    seen.add(name);
    if (maxCharsPerSkill && block.length > maxCharsPerSkill) {
      changed = true;
      return `${block.slice(0, maxCharsPerSkill).trimEnd()}\n… [skill guidance compacted]`;
    }
    return block;
  });
  return { text: out.replace(/\n{3,}/g, "\n\n"), changed };
}

/** Collect tool names already referenced in assistant/tool messages so we never strip active tool schemas. */
function referencedToolNames(prompt: PromptMessageLike[]): Set<string> {
  const names = new Set<string>();
  for (const m of prompt) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (typeof p.toolName === "string" && p.toolName) names.add(p.toolName);
    }
  }
  return names;
}

/** Keep only tools relevant to the prompt & active conversation turn when over token budget. */
function filterRelevantTools(tools: ToolDefLike[], prompt: PromptMessageLike[], aggressive: boolean): ToolDefLike[] {
  const active = referencedToolNames(prompt);
  const userText = prompt
    .filter((m) => m.role === "user")
    .map(getMessageText)
    .join(" ")
    .toLowerCase();

  const wantsWeb = /\b(search|web|research|competitor|pricing|market|trend|url|https?:\/\/|source|news|landscape|fetch|page)\b/.test(userText);
  const wantsData = /\b(csv|tsv|xlsx|spreadsheet|dataset|upload|funnel|analyze_data|chart|table|revenue)\b/.test(userText);
  const wantsCode = /\b(code|typescript|calculate|formula|script|execute_typescript|github|repo|file|issue|bug|pr)\b/.test(userText);
  const wantsMem = /\b(remember|memory|forget|preference|save that|note that)\b/.test(userText);
  const wantsNotion = /\bnotion\b/.test(userText);
  const wantsSlack = /\bslack\b/.test(userText);
  const wantsBrowser = /\b(browser|screenshot|click|navigate|open https?:)\b/.test(userText);

  const kept = tools.filter((t) => {
    const name = (t.name ?? "").toLowerCase();
    if (!name) return true;
    if (active.has(t.name ?? "")) return true;
    if (name === "web_search" || name === "web_fetch") return wantsWeb || !aggressive;
    if (name === "read_page" || name === "crawl_site") return wantsWeb && !aggressive;
    if (name === "analyze_data") return wantsData;
    if (name === "execute_typescript") return wantsCode && !aggressive;
    if (name.startsWith("github_")) return wantsCode;
    if (name.startsWith("notion_")) return wantsNotion;
    if (name.startsWith("slack_")) return wantsSlack;
    if (name.startsWith("memory_")) return wantsMem;
    if (name.startsWith("browser_")) return wantsBrowser;
    if (name === "ask_user") return !aggressive && /\b(ask|clarify|confirm)\b/.test(userText);
    // Keep MCP / Composio tools unless aggressive compaction requires dropping unmentioned connectors.
    if (name.startsWith("mcp_") || name.startsWith("composio_")) {
      const token = name.split("_").slice(1).join(" ");
      return !aggressive || userText.includes(token.slice(0, 6));
    }
    return !aggressive;
  });

  // Never drop web_search if research is asked and it was originally present.
  return kept;
}

/** Prune older conversation messages while keeping system prompts, the newest user turn,
 * and valid assistant tool-call ↔ tool-result pairs intact. */
function pruneHistoryMessages(prompt: PromptMessageLike[], keepTail: number): { prompt: PromptMessageLike[]; removed: number } {
  const sysIndices = new Set<number>();
  for (let i = 0; i < prompt.length; i++) {
    if (prompt[i].role === "system") sysIndices.add(i);
  }
  const nonSys = prompt
    .map((msg, idx) => ({ msg, idx }))
    .filter(({ idx }) => !sysIndices.has(idx));
  if (nonSys.length <= keepTail) return { prompt, removed: 0 };

  const keep = new Set<number>(sysIndices);
  // Always keep the first user message (anchor task instruction) if it's a multi-step tool loop.
  const firstUser = nonSys.find((x) => x.msg.role === "user");
  if (firstUser) keep.add(firstUser.idx);

  // Keep the most recent `keepTail` non-system messages.
  const tail = nonSys.slice(-keepTail);
  for (const t of tail) keep.add(t.idx);

  // Guarantee no orphan `role: "tool"` message without its preceding `assistant` tool-call message.
  const sortedKept = [...keep].sort((a, b) => a - b);
  const validToolCallIds = new Set<string>();
  for (const idx of sortedKept) {
    const m = prompt[idx];
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const p of m.content) {
        if ((p.type === "tool-call" || p.toolCallId) && typeof p.toolCallId === "string") {
          validToolCallIds.add(p.toolCallId);
        }
      }
    }
  }
  const filtered: PromptMessageLike[] = [];
  for (const idx of sortedKept) {
    const m = prompt[idx];
    if (m.role === "tool" && Array.isArray(m.content)) {
      const matching = m.content.filter((p) => !p.toolCallId || validToolCallIds.has(p.toolCallId));
      if (!matching.length) continue;
      filtered.push({ ...m, content: matching });
      continue;
    }
    filtered.push(m);
  }
  return { prompt: filtered, removed: prompt.length - filtered.length };
}

function compactToolResultsInPrompt(prompt: PromptMessageLike[], maxCharsPerResult: number, maxResults: number): number {
  let count = 0;
  for (const m of prompt) {
    if (m.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (part.output && typeof part.output === "object" && "value" in (part.output as Record<string, unknown>)) {
        const outObj = part.output as { type?: string; value: unknown };
        const before = serializeSafe(outObj.value).length;
        if (before > maxCharsPerResult) {
          part.output = { ...outObj, value: compactWebPayload(outObj.value, maxCharsPerResult, maxResults) };
          count++;
        }
      } else if (part.output !== undefined) {
        const before = serializeSafe(part.output).length;
        if (before > maxCharsPerResult) {
          part.output = compactWebPayload(part.output, maxCharsPerResult, maxResults);
          count++;
        }
      } else if (part.result !== undefined) {
        const before = serializeSafe(part.result).length;
        if (before > maxCharsPerResult) {
          part.result = compactWebPayload(part.result, maxCharsPerResult, maxResults);
          count++;
        }
      }
    }
  }
  return count;
}

function trimUpstreamBlocksInUserMessages(prompt: PromptMessageLike[], maxPerBlock: number, maxWholeUser: number): boolean {
  let changed = false;
  for (const m of prompt) {
    if (m.role !== "user") continue;
    const raw = getMessageText(m);
    if (!raw) continue;
    let next = raw.replace(/(## [^\n]+\(task [^\n)]+\)\n)([\s\S]*?)(?=\n## |\n# |$)/g, (_m, head, body) => {
      if (String(body).length <= maxPerBlock) return `${head}${body}`;
      changed = true;
      return `${head}${compactUpstreamOutput(String(body), maxPerBlock)}\n`;
    });
    if (next.length > maxWholeUser) {
      changed = true;
      next = compactUpstreamOutput(next, maxWholeUser);
    }
    if (next !== raw) setMessageText(m, next);
  }
  return changed;
}

export interface FitBudgetResult<T extends LanguageModelCallLike> {
  options: T;
  breakdownBefore: TokenBreakdown;
  breakdownAfter: TokenBreakdown;
  actions: string[];
  fits: boolean;
  effectiveLimit: number | null;
}

/** Fit outgoing LanguageModelV2 call options into the model's request-token allowance
 * via progressive, evidence-preserving reductions. Always sets explicit `maxOutputTokens`. */
export function fitCallOptionsToBudget<T extends LanguageModelCallLike>(
  rawOptions: T,
  limits: InferenceLimitConfig,
  opts?: { overrideLimitTokens?: number; aggressive?: boolean },
): FitBudgetResult<T> {
  const effectiveLimit =
    opts?.overrideLimitTokens !== undefined
      ? limits.maxRequestTokens !== null
        ? Math.min(limits.maxRequestTokens, opts.overrideLimitTokens)
        : opts.overrideLimitTokens
      : limits.maxRequestTokens;

  const breakdownBefore = estimateCallTokens(rawOptions, limits);
  const actions: string[] = [];

  const next: T = {
    ...rawOptions,
    prompt: clonePrompt(rawOptions.prompt ?? []),
    ...(rawOptions.tools ? { tools: [...rawOptions.tools] } : {}),
  };

  // Step 1: Always enforce explicit maxOutputTokens so provider transport sends `max_tokens`.
  const initialOut = rawOptions.maxOutputTokens;
  const cappedOut =
    typeof initialOut === "number" && initialOut > 0
      ? Math.min(Math.floor(initialOut), limits.maxOutputTokens)
      : limits.maxOutputTokens;
  if (initialOut === undefined || initialOut !== cappedOut) {
    next.maxOutputTokens = cappedOut;
    if (typeof initialOut === "number" && initialOut > cappedOut) {
      actions.push(`capped_output_tokens:${initialOut}->${cappedOut}`);
    } else if (initialOut === undefined) {
      actions.push(`set_output_tokens:${cappedOut}`);
    }
  }

  // Always deduplicate duplicate `### Skill:` injections cheaply.
  let deduped = false;
  for (const m of next.prompt) {
    if (m.role !== "user" && m.role !== "system") continue;
    const t = getMessageText(m);
    if (!t.includes("### Skill:")) continue;
    const res = deduplicateSkillsInText(t);
    if (res.changed) {
      setMessageText(m, res.text);
      deduped = true;
    }
  }
  if (deduped) actions.push("deduplicated_skills");

  const measure = () => estimateCallTokens(next, limits);
  const over = () => effectiveLimit !== null && measure().totalEstimatedTokens > effectiveLimit;

  if (over() || opts?.aggressive) {
    // Step 2: Compact tool outputs (first pass: preserve rich excerpts + all URLs)
    const c1 = compactToolResultsInPrompt(next.prompt, opts?.aggressive ? 520 : 1100, opts?.aggressive ? 3 : 4);
    if (c1 > 0) actions.push(`compacted_tool_results:${c1}`);
  }

  if (over()) {
    // Step 3: Filter out unreferenced/irrelevant tool schemas
    if (next.tools && next.tools.length > 2) {
      const before = next.tools.length;
      const filtered = filterRelevantTools(next.tools, next.prompt, false);
      if (filtered.length < before) {
        next.tools = filtered;
        actions.push(`filtered_tools:${before}->${filtered.length}`);
      }
    }
  }

  if (over()) {
    // Step 4: Trim non-critical memory slices in system prompt (keeps Security Policy intact!)
    let trimmedMem = false;
    for (const m of next.prompt) {
      if (m.role !== "system") continue;
      const res = trimSystemPromptText(getMessageText(m), "mild");
      if (res.changed) {
        setMessageText(m, res.text);
        trimmedMem = true;
      }
    }
    if (trimmedMem) actions.push("trimmed_memory_sections");
  }

  if (over()) {
    // Step 5: Compact skill bodies
    let compactedSkills = false;
    for (const m of next.prompt) {
      if (m.role !== "user" && m.role !== "system") continue;
      const t = getMessageText(m);
      if (!t.includes("### Skill:")) continue;
      const res = deduplicateSkillsInText(t, 320);
      if (res.changed) {
        setMessageText(m, res.text);
        compactedSkills = true;
      }
    }
    if (compactedSkills) actions.push("compacted_skills");
  }

  if (over()) {
    // Step 6: Prune older history messages (keeping system, anchor user, and valid tool pairs)
    const before = next.prompt.length;
    const pruned = pruneHistoryMessages(next.prompt, 6);
    if (pruned.removed > 0) {
      next.prompt = pruned.prompt;
      actions.push(`pruned_history:${before}->${next.prompt.length}`);
    }
  }

  if (over()) {
    // Step 7: Trim oversized upstream dependency outputs while keeping source URLs
    if (trimUpstreamBlocksInUserMessages(next.prompt, 750, 4200)) {
      actions.push("trimmed_upstream_outputs");
    }
  }

  if (over()) {
    // Step 8: Aggressive tool output & history reduction (keep latest 3 non-system turns + tight excerpts)
    const c2 = compactToolResultsInPrompt(next.prompt, 340, 3);
    if (c2 > 0) actions.push(`compacted_tool_results_aggressive:${c2}`);
    const before = next.prompt.length;
    const pruned = pruneHistoryMessages(next.prompt, 3);
    if (pruned.removed > 0) {
      next.prompt = pruned.prompt;
      actions.push(`pruned_history_aggressive:${before}->${next.prompt.length}`);
    }
    if (next.tools && next.tools.length > 1) {
      const tb = next.tools.length;
      const filtered = filterRelevantTools(next.tools, next.prompt, true);
      if (filtered.length < tb) {
        next.tools = filtered;
        actions.push(`filtered_tools_aggressive:${tb}->${filtered.length}`);
      }
    }
    let trimmedSys = false;
    for (const m of next.prompt) {
      if (m.role !== "system") continue;
      const res = trimSystemPromptText(getMessageText(m), "aggressive");
      if (res.changed) {
        setMessageText(m, res.text);
        trimmedSys = true;
      }
    }
    if (trimmedSys) actions.push("trimmed_system_aggressive");
  }

  if (over() && effectiveLimit !== null) {
    // Step 9: Step down maxOutputTokens (down to minOutputTokens) to fit close-margin requests.
    const cur = measure();
    const minOut = opts?.aggressive ? Math.max(128, Math.floor(limits.minOutputTokens * 0.75)) : limits.minOutputTokens;
    const availableOut = effectiveLimit - cur.estimatedInputTokens - cur.reasoningReserveTokens;
    const prevOut = next.maxOutputTokens ?? limits.maxOutputTokens;
    if (availableOut < prevOut) {
      const targetOut = Math.max(minOut, Math.min(prevOut, availableOut));
      if (targetOut < prevOut) {
        next.maxOutputTokens = targetOut;
        actions.push(`reduced_output_tokens:${prevOut}->${targetOut}`);
      }
    }
  }

  if (over() && effectiveLimit !== null && opts?.aggressive) {
    // Step 10 (only during reactive recovery after provider rejection): tighten large user prompt further
    // while strictly preserving URLs and security policy in system prompt.
    const cur = measure();
    const excessChars = Math.ceil((cur.totalEstimatedTokens - effectiveLimit) * 3.1) + 200;
    for (let i = next.prompt.length - 1; i >= 0; i--) {
      const m = next.prompt[i];
      if (m.role !== "user") continue;
      const raw = getMessageText(m);
      if (raw.length > 900) {
        const target = Math.max(600, raw.length - excessChars);
        if (target < raw.length) {
          setMessageText(m, compactUpstreamOutput(raw, target));
          actions.push(`trimmed_user_prompt:${raw.length}->${target}`);
          break;
        }
      }
    }
  }

  const breakdownAfter = measure();
  const fits = effectiveLimit === null || breakdownAfter.totalEstimatedTokens <= effectiveLimit;
  return { options: next, breakdownBefore, breakdownAfter, actions, fits, effectiveLimit };
}

// ── shared provider-aware sliding-window TPM/RPM limiter ────────────────

interface WindowEntry {
  id: string;
  at: number;
  tokens: number;
}

interface BucketState {
  entries: WindowEntry[];
  blockedUntilMs: number;
  observedLimitTpm: number | null;
  waiters: Array<() => void>;
}

export interface ReservationHandle {
  id: string;
  bucketKey: string;
  reservedTokens: number;
  waitedMs: number;
  reconcile: (actualTotalTokens: number) => void;
  release: () => void;
  applyHeaders: (headers?: Record<string, string | undefined> | Headers | null) => void;
}

export interface RateLimiterClock {
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const defaultClock: RateLimiterClock = {
  now: () => Date.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new RateLimitAbortedError());
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new RateLimitAbortedError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

export class ProviderRateLimiter {
  private buckets = new Map<string, BucketState>();
  private clock: RateLimiterClock;
  private windowMs: number;

  constructor(options?: { clock?: RateLimiterClock; windowMs?: number }) {
    this.clock = options?.clock ?? defaultClock;
    this.windowMs = options?.windowMs ?? WINDOW_MS;
  }

  bucketKeyFor(limits: InferenceLimitConfig): string {
    // Models with explicit per-model TPM/RPM overrides get their own bucket;
    // otherwise concurrent agents calling the same provider share one account bucket.
    return limits.modelSpecificBucket ? limits.modelRef : limits.provider;
  }

  private bucket(key: string): BucketState {
    let b = this.buckets.get(key);
    if (!b) {
      b = { entries: [], blockedUntilMs: 0, observedLimitTpm: null, waiters: [] };
      this.buckets.set(key, b);
    }
    return b;
  }

  private prune(b: BucketState, now: number): void {
    const cutoff = now - this.windowMs;
    if (b.entries.length && b.entries[0].at <= cutoff) {
      b.entries = b.entries.filter((e) => e.at > cutoff);
    }
  }

  private wake(b: BucketState): void {
    if (!b.waiters.length) return;
    const list = b.waiters.splice(0, b.waiters.length);
    for (const fn of list) fn();
  }

  /** Record a server-mandated cooldown (e.g. from 429 Retry-After or x-ratelimit-reset-tokens). */
  noteCooldown(bucketKey: string, waitMs: number): void {
    if (waitMs <= 0) return;
    const b = this.bucket(bucketKey);
    const until = this.clock.now() + waitMs;
    if (until > b.blockedUntilMs) b.blockedUntilMs = until;
  }

  /** Record a server-reported hard TPM ceiling learned from a 413/429 header or error message. */
  noteObservedTpmLimit(bucketKey: string, limitTokens: number): void {
    if (!Number.isFinite(limitTokens) || limitTokens <= 0) return;
    const b = this.bucket(bucketKey);
    b.observedLimitTpm = b.observedLimitTpm === null ? limitTokens : Math.min(b.observedLimitTpm, limitTokens);
  }

  getObservedTpmLimit(bucketKey: string): number | null {
    return this.buckets.get(bucketKey)?.observedLimitTpm ?? null;
  }

  snapshot(bucketKey: string): { usedTokens: number; usedRequests: number; blockedForMs: number; observedLimitTpm: number | null } {
    const b = this.bucket(bucketKey);
    const now = this.clock.now();
    this.prune(b, now);
    return {
      usedTokens: b.entries.reduce((sum, e) => sum + e.tokens, 0),
      usedRequests: b.entries.length,
      blockedForMs: Math.max(0, b.blockedUntilMs - now),
      observedLimitTpm: b.observedLimitTpm,
    };
  }

  reset(): void {
    for (const b of this.buckets.values()) this.wake(b);
    this.buckets.clear();
  }

  /** Synchronize local bucket state with provider response rate-limit headers. */
  applyHeaders(bucketKey: string, headers?: Record<string, string | undefined> | Headers | null): void {
    if (!headers) return;
    const get = (k: string): string | undefined => {
      if (typeof (headers as Headers).get === "function") return (headers as Headers).get(k) ?? undefined;
      const rec = headers as Record<string, string | undefined>;
      const match = Object.keys(rec).find((x) => x.toLowerCase() === k.toLowerCase());
      return match ? rec[match] : undefined;
    };
    const b = this.bucket(bucketKey);
    const limTok = Number(get("x-ratelimit-limit-tokens"));
    if (Number.isFinite(limTok) && limTok > 0) {
      b.observedLimitTpm = limTok;
    }
    const remTok = get("x-ratelimit-remaining-tokens");
    const resetTokMs = parseGoDurationMs(get("x-ratelimit-reset-tokens"));
    if (remTok !== undefined && Number.isFinite(Number(remTok)) && Number(remTok) <= 256 && resetTokMs && resetTokMs > 0) {
      this.noteCooldown(bucketKey, resetTokMs);
    }
    const remReq = get("x-ratelimit-remaining-requests");
    const resetReqMs = parseGoDurationMs(get("x-ratelimit-reset-requests"));
    if (remReq !== undefined && Number.isFinite(Number(remReq)) && Number(remReq) <= 0 && resetReqMs && resetReqMs > 0) {
      this.noteCooldown(bucketKey, resetReqMs);
    }
  }

  /** Reserve estimated request + token capacity before dispatching inference.
   * Waits (bounded & cancellation-aware) when quota is temporarily occupied;
   * throws immediately if a single request exceeds the maximum TPM allowance. */
  async reserve(params: {
    limits: InferenceLimitConfig;
    estimatedTokens: number;
    signal?: AbortSignal;
    maxWaitMs?: number;
    reductionActions?: string[];
  }): Promise<ReservationHandle> {
    const { limits, estimatedTokens, signal } = params;
    const bucketKey = this.bucketKeyFor(limits);
    const b = this.bucket(bucketKey);
    const effectiveTpm =
      limits.tpm !== null && b.observedLimitTpm !== null
        ? Math.min(limits.tpm, b.observedLimitTpm)
        : (limits.tpm ?? b.observedLimitTpm);
    const maxSingle =
      limits.maxRequestTokens !== null && effectiveTpm !== null
        ? Math.min(limits.maxRequestTokens, effectiveTpm)
        : (limits.maxRequestTokens ?? effectiveTpm);

    if (maxSingle !== null && estimatedTokens > maxSingle) {
      throw new OversizedRequestError({
        modelRef: limits.modelRef,
        requestedTokens: estimatedTokens,
        limitTokens: maxSingle,
        reductionActions: params.reductionActions ?? [],
      });
    }

    const maxWaitMs =
      params.maxWaitMs ??
      Math.max(100, Number(process.env.NEXORA_RATE_LIMIT_MAX_WAIT_MS || DEFAULT_MAX_WAIT_MS));
    const startedAt = this.clock.now();

    for (;;) {
      if (signal?.aborted) throw new RateLimitAbortedError();
      const now = this.clock.now();
      this.prune(b, now);

      const usedTokens = b.entries.reduce((s, e) => s + e.tokens, 0);
      const usedReqs = b.entries.length;
      const cooldownWait = Math.max(0, b.blockedUntilMs - now);

      const tokensOk = effectiveTpm === null || usedTokens + estimatedTokens <= effectiveTpm;
      const reqsOk = limits.rpm === null || usedReqs + 1 <= limits.rpm;

      if (cooldownWait === 0 && tokensOk && reqsOk) {
        const entry: WindowEntry = { id: randomUUID().slice(0, 8), at: now, tokens: estimatedTokens };
        b.entries.push(entry);
        let settled = false;
        const reconcile = (actualTotalTokens: number) => {
          if (settled) return;
          settled = true;
          const clean = Math.max(0, Math.floor(actualTotalTokens));
          if (clean === 0) {
            const idx = b.entries.indexOf(entry);
            if (idx >= 0) b.entries.splice(idx, 1);
          } else {
            entry.tokens = clean;
          }
          this.wake(b);
        };
        return {
          id: entry.id,
          bucketKey,
          reservedTokens: estimatedTokens,
          waitedMs: Math.max(0, now - startedAt),
          reconcile,
          release: () => reconcile(0),
          applyHeaders: (headers) => this.applyHeaders(bucketKey, headers),
        };
      }

      // Compute exact earliest timestamp when enough tokens & request slot expire.
      let waitMs = cooldownWait;
      if (!reqsOk && b.entries.length) {
        waitMs = Math.max(waitMs, b.entries[0].at + this.windowMs - now + 15);
      }
      if (!tokensOk && effectiveTpm !== null) {
        let projected = usedTokens;
        for (const e of b.entries) {
          projected -= e.tokens;
          if (projected + estimatedTokens <= effectiveTpm) {
            waitMs = Math.max(waitMs, e.at + this.windowMs - now + 15);
            break;
          }
        }
      }
      waitMs = Math.max(25, waitMs);

      const elapsed = now - startedAt;
      const remainingBudget = maxWaitMs - elapsed;
      if (remainingBudget <= 0 || (waitMs > remainingBudget && b.entries.length === 0)) {
        throw new RateLimitWaitExceededError(limits.modelRef, elapsed + waitMs, maxWaitMs);
      }

      // Wake early if an in-flight call reconciles lower actual usage!
      const sliceMs = Math.min(waitMs, remainingBudget);
      await this.waitForSlotOrSignal(b, sliceMs, signal);
    }
  }

  private waitForSlotOrSignal(b: BucketState, ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new RateLimitAbortedError());
    const localAbort = new AbortController();
    let wokenByReconcile = false;
    const onWake = () => {
      wokenByReconcile = true;
      localAbort.abort();
    };
    const onParentAbort = () => {
      localAbort.abort();
    };
    b.waiters.push(onWake);
    signal?.addEventListener("abort", onParentAbort, { once: true });
    return this.clock
      .sleep(ms, localAbort.signal)
      .catch((err) => {
        if (wokenByReconcile && !signal?.aborted) return;
        if (signal?.aborted) throw new RateLimitAbortedError();
        throw err;
      })
      .finally(() => {
        signal?.removeEventListener("abort", onParentAbort);
        const i = b.waiters.indexOf(onWake);
        if (i >= 0) b.waiters.splice(i, 1);
      });
  }
}

const g = globalThis as unknown as {
  __nexoraRateLimiter?: ProviderRateLimiter;
  __nexoraInferenceDiagnostics?: InferenceDiagnostic[];
};

export const sharedRateLimiter: ProviderRateLimiter = (g.__nexoraRateLimiter ??= new ProviderRateLimiter());

// ── sanitized inference diagnostics store ───────────────────────────────

const MAX_DIAGNOSTICS = 200;

export function sanitizeErrorMessage(raw: unknown): string {
  const s = raw instanceof Error ? raw.message : String(raw ?? "");
  return redactSecrets(s).replace(/\s+/g, " ").trim().slice(0, 240);
}

export function recordInferenceDiagnostic(diag: InferenceDiagnostic): InferenceDiagnostic {
  const clean: InferenceDiagnostic = {
    ...diag,
    ...(diag.error ? { error: sanitizeErrorMessage(diag.error) } : {}),
  };
  const buf = (g.__nexoraInferenceDiagnostics ??= []);
  buf.unshift(clean);
  if (buf.length > MAX_DIAGNOSTICS) buf.length = MAX_DIAGNOSTICS;
  return clean;
}

export function listInferenceDiagnostics(limit = 50): InferenceDiagnostic[] {
  const buf = g.__nexoraInferenceDiagnostics ?? [];
  return buf.slice(0, Math.max(1, Math.min(limit, MAX_DIAGNOSTICS)));
}

export function clearInferenceDiagnostics(): void {
  if (g.__nexoraInferenceDiagnostics) g.__nexoraInferenceDiagnostics.length = 0;
}

// ── AI SDK v2/v6 usage extraction helper ────────────────────────────────

export function extractUsageTokens(usage: unknown): { inputTokens: number; outputTokens: number; totalTokens: number } | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const readNum = (v: unknown): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.floor(v));
    if (v && typeof v === "object" && typeof (v as { total?: unknown }).total === "number") {
      const t = (v as { total: number }).total;
      return Number.isFinite(t) ? Math.max(0, Math.floor(t)) : undefined;
    }
    return undefined;
  };
  const inputTokens = readNum(u.inputTokens) ?? readNum(u.promptTokens) ?? 0;
  const outputTokens = readNum(u.outputTokens) ?? readNum(u.completionTokens) ?? 0;
  const rawTotal = readNum(u.totalTokens);
  const totalTokens = rawTotal && rawTotal >= inputTokens + outputTokens ? rawTotal : inputTokens + outputTokens;
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return null;
  return { inputTokens, outputTokens, totalTokens };
}

// ── LanguageModelV2 wrapper enforcing budget + compaction + limiter ─────

export interface GuardedModelContext {
  caller: InferenceDiagnostic["caller"];
  primaryModel: string;
  selectedModel: string;
  isFallback: boolean;
  runId?: string;
  taskId?: string;
  conversationId?: string;
  botId?: string;
  signal?: AbortSignal;
  limiter?: ProviderRateLimiter;
  maxRateLimitRetries?: number;
  maxWaitMs?: number;
  /** Optional error classifier override (injected from model-router). */
  classifyError?: (msg: string, statusCode?: number) => { kind: string; retryable: boolean };
  onDiagnostic?: (diag: InferenceDiagnostic) => void;
}

interface LanguageModelLike {
  specificationVersion?: string;
  provider: string;
  modelId: string;
  supportedUrls?: unknown;
  defaultObjectGenerationMode?: string;
  supportsStructuredOutputs?: boolean;
  supportsImageUrls?: boolean;
  doGenerate: (options: LanguageModelCallLike) => Promise<Record<string, unknown>>;
  doStream: (options: LanguageModelCallLike) => Promise<Record<string, unknown>>;
  [key: string]: unknown;
}

function defaultClassify(msg: string, statusCode?: number): { kind: string; retryable: boolean } {
  const lower = msg.toLowerCase();
  const tpm = parseTpmLimitMessage(msg);
  if (statusCode === 413 || tpm.isSingleRequestTooLarge) {
    return { kind: "oversized_request", retryable: false };
  }
  if (statusCode === 401 || statusCode === 403 || /unauthori[sz]ed|invalid.?api.?key|forbidden|authentication/.test(lower)) {
    return { kind: "auth", retryable: false };
  }
  if (statusCode === 404 || /model.?not.?found|does not exist|decommissioned|deprecated|unsupported model/.test(lower)) {
    return { kind: "invalid_model", retryable: false };
  }
  if (/context.?length|maximum context|prompt is too long|exceeds the context window/.test(lower)) {
    return { kind: "context_length", retryable: false };
  }
  if (statusCode === 429 || /429|rate.?limit|quota|resource_exhausted|too many requests/.test(lower)) {
    return { kind: "rate_limit", retryable: true };
  }
  return { kind: "transient", retryable: true };
}

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { statusCode?: unknown; status?: unknown; cause?: { statusCode?: unknown } };
  if (typeof e.statusCode === "number") return e.statusCode;
  if (typeof e.status === "number") return e.status;
  if (typeof e.cause?.statusCode === "number") return e.cause.statusCode;
  return undefined;
}

function extractResponseHeaders(err: unknown): Record<string, string | undefined> | Headers | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { responseHeaders?: Record<string, string | undefined>; cause?: { responseHeaders?: Record<string, string | undefined> } };
  return e.responseHeaders ?? e.cause?.responseHeaders;
}

function combineAbortSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
  return a.aborted ? a : b;
}

/** Wrap any LanguageModelV2 (`ModelRouterLanguageModel` or test mock) so EVERY
 * outgoing `doGenerate` and `doStream` call obeys per-provider/per-model token
 * budgets, evidence-preserving compaction, shared rate limiting, and sanitized
 * diagnostics. */
export function wrapLanguageModelWithBudget<T extends LanguageModelLike>(inner: T, ctx: GuardedModelContext): T {
  const limiter = ctx.limiter ?? sharedRateLimiter;
  const classify = ctx.classifyError ?? defaultClassify;
  const maxRateLimitRetries = ctx.maxRateLimitRetries ?? 2;

  const emit = (diag: InferenceDiagnostic) => {
    const clean = recordInferenceDiagnostic(diag);
    try {
      ctx.onDiagnostic?.(clean);
    } catch {
      // observer errors never disrupt inference
    }
  };

  const execute = async (mode: "generate" | "stream", rawOptions: LanguageModelCallLike): Promise<Record<string, unknown>> => {
    const startedMs = Date.now();
    const limits = effectiveLimitsForModel(ctx.selectedModel);
    const bucketKey = limiter.bucketKeyFor(limits);
    const signal = combineAbortSignals(rawOptions.abortSignal, ctx.signal);

    let aggressive = false;
    let overrideLimitTokens = limiter.getObservedTpmLimit(bucketKey) ?? undefined;
    let compactedRetryUsed = false;
    let rateLimitAttempts = 0;
    let totalWaitMs = 0;
    const accumulatedActions: string[] = [];

    for (;;) {
      const fit = fitCallOptionsToBudget(rawOptions, limits, {
        overrideLimitTokens,
        aggressive,
      });
      for (const a of fit.actions) {
        if (!accumulatedActions.includes(a)) accumulatedActions.push(a);
      }

      if (!fit.fits && fit.effectiveLimit !== null) {
        const err = new OversizedRequestError({
          modelRef: ctx.selectedModel,
          requestedTokens: fit.breakdownAfter.totalEstimatedTokens,
          limitTokens: fit.effectiveLimit,
          reductionActions: accumulatedActions,
        });
        emit({
          id: randomUUID().slice(0, 10),
          at: new Date().toISOString(),
          caller: ctx.caller,
          runId: ctx.runId,
          taskId: ctx.taskId,
          conversationId: ctx.conversationId,
          botId: ctx.botId,
          primaryModel: ctx.primaryModel,
          selectedModel: ctx.selectedModel,
          isFallback: ctx.isFallback,
          provider: limits.provider,
          limitTpm: limits.tpm,
          limitMaxRequestTokens: fit.effectiveLimit,
          limitMaxOutputTokens: limits.maxOutputTokens,
          estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
          toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
          reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
          requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
          totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
          reductionActions: accumulatedActions,
          rateLimitWaitMs: totalWaitMs,
          latencyMs: Math.max(0, Date.now() - startedMs),
          outcome: "rejected_oversized",
          errorKind: "oversized_request",
          error: err.message,
        });
        throw err;
      }

      let reservation: ReservationHandle;
      try {
        reservation = await limiter.reserve({
          limits,
          estimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
          signal,
          maxWaitMs: ctx.maxWaitMs,
          reductionActions: accumulatedActions,
        });
        totalWaitMs += reservation.waitedMs;
      } catch (err) {
        const isAbort = err instanceof RateLimitAbortedError || Boolean(signal?.aborted);
        const isOversized = err instanceof OversizedRequestError;
        emit({
          id: randomUUID().slice(0, 10),
          at: new Date().toISOString(),
          caller: ctx.caller,
          runId: ctx.runId,
          taskId: ctx.taskId,
          conversationId: ctx.conversationId,
          botId: ctx.botId,
          primaryModel: ctx.primaryModel,
          selectedModel: ctx.selectedModel,
          isFallback: ctx.isFallback,
          provider: limits.provider,
          limitTpm: limits.tpm,
          limitMaxRequestTokens: fit.effectiveLimit,
          limitMaxOutputTokens: limits.maxOutputTokens,
          estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
          toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
          reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
          requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
          totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
          reductionActions: accumulatedActions,
          rateLimitWaitMs: totalWaitMs,
          latencyMs: Math.max(0, Date.now() - startedMs),
          outcome: isAbort ? "aborted" : isOversized ? "rejected_oversized" : "failed",
          errorKind: isAbort ? "aborted" : isOversized ? "oversized_request" : "rate_limit",
          error: sanitizeErrorMessage(err),
        });
        throw err;
      }

      const callOptions: LanguageModelCallLike = {
        ...fit.options,
        ...(signal ? { abortSignal: signal } : {}),
      };

      try {
        if (mode === "generate") {
          const result = await inner.doGenerate(callOptions);
          const responseHeaders = (result.response as { headers?: Record<string, string | undefined> | Headers } | undefined)?.headers;
          reservation.applyHeaders(responseHeaders);
          const usage = extractUsageTokens(result.usage);
          reservation.reconcile(usage ? usage.totalTokens : fit.breakdownAfter.totalEstimatedTokens);
          emit({
            id: randomUUID().slice(0, 10),
            at: new Date().toISOString(),
            caller: ctx.caller,
            runId: ctx.runId,
            taskId: ctx.taskId,
            conversationId: ctx.conversationId,
            botId: ctx.botId,
            primaryModel: ctx.primaryModel,
            selectedModel: ctx.selectedModel,
            isFallback: ctx.isFallback,
            provider: limits.provider,
            limitTpm: limits.tpm,
            limitMaxRequestTokens: fit.effectiveLimit,
            limitMaxOutputTokens: limits.maxOutputTokens,
            estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
            toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
            reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
            requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
            totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
            actualInputTokens: usage?.inputTokens,
            actualOutputTokens: usage?.outputTokens,
            reductionActions: accumulatedActions,
            rateLimitWaitMs: totalWaitMs,
            latencyMs: Math.max(0, Date.now() - startedMs),
            outcome: "succeeded",
          });
          return result;
        }

        // Streaming mode: wrap ReadableStream to capture actual finish usage / inline errors & reconcile quota.
        const result = await inner.doStream(callOptions);
        const responseHeaders = (result.response as { headers?: Record<string, string | undefined> | Headers } | undefined)?.headers;
        reservation.applyHeaders(responseHeaders);
        const origStream = result.stream as ReadableStream<Record<string, unknown>> | undefined;
        if (!origStream || typeof origStream.pipeThrough !== "function") {
          reservation.reconcile(fit.breakdownAfter.totalEstimatedTokens);
          return result;
        }

        let settled = false;
        let streamError: unknown;
        let finalUsage: { inputTokens: number; outputTokens: number; totalTokens: number } | null = null;
        const settleStream = (aborted = false) => {
          if (settled) return;
          settled = true;
          if (streamError) {
            reservation.reconcile(finalUsage?.totalTokens ?? 0);
            const msg = sanitizeErrorMessage(streamError);
            const cls = classify(msg, extractStatusCode(streamError));
            emit({
              id: randomUUID().slice(0, 10),
              at: new Date().toISOString(),
              caller: ctx.caller,
              runId: ctx.runId,
              taskId: ctx.taskId,
              conversationId: ctx.conversationId,
              botId: ctx.botId,
              primaryModel: ctx.primaryModel,
              selectedModel: ctx.selectedModel,
              isFallback: ctx.isFallback,
              provider: limits.provider,
              limitTpm: limits.tpm,
              limitMaxRequestTokens: fit.effectiveLimit,
              limitMaxOutputTokens: limits.maxOutputTokens,
              estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
              toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
              reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
              requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
              totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
              actualInputTokens: finalUsage?.inputTokens,
              actualOutputTokens: finalUsage?.outputTokens,
              reductionActions: accumulatedActions,
              rateLimitWaitMs: totalWaitMs,
              latencyMs: Math.max(0, Date.now() - startedMs),
              outcome: aborted || signal?.aborted ? "aborted" : cls.kind === "oversized_request" ? "rejected_oversized" : "failed",
              errorKind: aborted || signal?.aborted ? "aborted" : cls.kind,
              error: msg,
            });
            return;
          }
          reservation.reconcile(finalUsage ? finalUsage.totalTokens : aborted ? 0 : fit.breakdownAfter.totalEstimatedTokens);
          emit({
            id: randomUUID().slice(0, 10),
            at: new Date().toISOString(),
            caller: ctx.caller,
            runId: ctx.runId,
            taskId: ctx.taskId,
            conversationId: ctx.conversationId,
            botId: ctx.botId,
            primaryModel: ctx.primaryModel,
            selectedModel: ctx.selectedModel,
            isFallback: ctx.isFallback,
            provider: limits.provider,
            limitTpm: limits.tpm,
            limitMaxRequestTokens: fit.effectiveLimit,
            limitMaxOutputTokens: limits.maxOutputTokens,
            estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
            toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
            reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
            requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
            totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
            actualInputTokens: finalUsage?.inputTokens,
            actualOutputTokens: finalUsage?.outputTokens,
            reductionActions: accumulatedActions,
            rateLimitWaitMs: totalWaitMs,
            latencyMs: Math.max(0, Date.now() - startedMs),
            outcome: aborted || signal?.aborted ? "aborted" : "succeeded",
          });
        };

        const observer = new TransformStream<Record<string, unknown>, Record<string, unknown>>({
          transform(chunk, controller) {
            if (chunk && typeof chunk === "object") {
              if (chunk.type === "finish") {
                finalUsage = extractUsageTokens(chunk.usage);
              } else if (chunk.type === "error") {
                streamError = chunk.error ?? new Error("Provider emitted stream error.");
              }
            }
            controller.enqueue(chunk);
          },
          flush() {
            settleStream(false);
          },
        });
        const wrappedStream = origStream.pipeThrough(observer);
        // Ensure cancellation releases unused reservation cleanly.
        const origCancel = wrappedStream.cancel.bind(wrappedStream);
        wrappedStream.cancel = async (reason?: unknown) => {
          settleStream(true);
          return origCancel(reason);
        };
        return { ...result, stream: wrappedStream };
      } catch (err) {
        reservation.release();
        if (signal?.aborted) {
          emit({
            id: randomUUID().slice(0, 10),
            at: new Date().toISOString(),
            caller: ctx.caller,
            runId: ctx.runId,
            taskId: ctx.taskId,
            conversationId: ctx.conversationId,
            botId: ctx.botId,
            primaryModel: ctx.primaryModel,
            selectedModel: ctx.selectedModel,
            isFallback: ctx.isFallback,
            provider: limits.provider,
            limitTpm: limits.tpm,
            limitMaxRequestTokens: fit.effectiveLimit,
            limitMaxOutputTokens: limits.maxOutputTokens,
            estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
            toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
            reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
            requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
            totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
            reductionActions: accumulatedActions,
            rateLimitWaitMs: totalWaitMs,
            latencyMs: Math.max(0, Date.now() - startedMs),
            outcome: "aborted",
            errorKind: "aborted",
            error: sanitizeErrorMessage(err),
          });
          throw err;
        }

        const rawMsg = err instanceof Error ? err.message : String(err);
        const statusCode = extractStatusCode(err);
        const headers = extractResponseHeaders(err);
        if (headers) reservation.applyHeaders(headers);

        const cls = classify(rawMsg, statusCode);
        const tpmInfo = parseTpmLimitMessage(rawMsg);
        if (tpmInfo.limitTokens) {
          limiter.noteObservedTpmLimit(bucketKey, tpmInfo.limitTokens);
        }

        // Oversized request or context-length rejection: NEVER retry identical payload!
        // Attempt AT MOST 1 aggressively compacted retry with a strictly smaller token target.
        if ((cls.kind === "oversized_request" || cls.kind === "context_length") && !compactedRetryUsed) {
          compactedRetryUsed = true;
          aggressive = true;
          const serverCap = tpmInfo.limitTokens ?? fit.effectiveLimit ?? fit.breakdownAfter.totalEstimatedTokens;
          const tighter = Math.max(512, Math.floor(Math.min(serverCap, fit.breakdownAfter.totalEstimatedTokens) * 0.72));
          overrideLimitTokens = tighter;
          accumulatedActions.push(`reactive_compact_after_${cls.kind}:${tighter}`);
          continue;
        }

        // Temporary rate-limit exhaustion (429): respect Retry-After / reset headers and retry bounded times.
        if (cls.kind === "rate_limit" && rateLimitAttempts < maxRateLimitRetries) {
          rateLimitAttempts++;
          const headerWait = parseRetryAfterMs(headers, rawMsg);
          const backoffWait = headerWait ?? Math.min(15_000, 1_500 * 2 ** (rateLimitAttempts - 1));
          const maxWaitMs = ctx.maxWaitMs ?? Number(process.env.NEXORA_RATE_LIMIT_MAX_WAIT_MS || DEFAULT_MAX_WAIT_MS);
          if (totalWaitMs + backoffWait <= maxWaitMs) {
            limiter.noteCooldown(bucketKey, backoffWait);
            accumulatedActions.push(`rate_limit_backoff_${rateLimitAttempts}:${backoffWait}ms`);
            continue;
          }
        }

        const thrown =
          cls.kind === "oversized_request"
            ? new OversizedRequestError({
                modelRef: ctx.selectedModel,
                requestedTokens: tpmInfo.requestedTokens ?? fit.breakdownAfter.totalEstimatedTokens,
                limitTokens: tpmInfo.limitTokens ?? fit.effectiveLimit ?? 0,
                reductionActions: accumulatedActions,
                detail: sanitizeErrorMessage(rawMsg),
              })
            : err;

        emit({
          id: randomUUID().slice(0, 10),
          at: new Date().toISOString(),
          caller: ctx.caller,
          runId: ctx.runId,
          taskId: ctx.taskId,
          conversationId: ctx.conversationId,
          botId: ctx.botId,
          primaryModel: ctx.primaryModel,
          selectedModel: ctx.selectedModel,
          isFallback: ctx.isFallback,
          provider: limits.provider,
          limitTpm: limits.tpm,
          limitMaxRequestTokens: fit.effectiveLimit,
          limitMaxOutputTokens: limits.maxOutputTokens,
          estimatedInputTokens: fit.breakdownAfter.estimatedInputTokens,
          toolSchemaTokens: fit.breakdownAfter.toolSchemaTokens,
          reasoningReserveTokens: fit.breakdownAfter.reasoningReserveTokens,
          requestedOutputTokens: fit.breakdownAfter.requestedOutputTokens,
          totalEstimatedTokens: fit.breakdownAfter.totalEstimatedTokens,
          reductionActions: accumulatedActions,
          rateLimitWaitMs: totalWaitMs,
          latencyMs: Math.max(0, Date.now() - startedMs),
          outcome: cls.kind === "oversized_request" ? "rejected_oversized" : "failed",
          errorKind: cls.kind,
          error: sanitizeErrorMessage(rawMsg),
        });
        throw thrown;
      }
    }
  };

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "doGenerate") return (opts: LanguageModelCallLike) => execute("generate", opts);
      if (prop === "doStream") return (opts: LanguageModelCallLike) => execute("stream", opts);
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}
