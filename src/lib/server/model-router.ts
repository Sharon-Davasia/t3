// The provider-agnostic model layer (Module J).
// Every agent's model resolves through here: `<provider>/<model>` refs become
// ordered fallback chains. Nothing in business logic hard-codes one provider.
// Also provides task-based routing, error classification (rate-limit/auth/
// context-length), run-level budget checks (estimates only where pricing is
// known), and lightweight live provider preflight checks without leaking keys.
import { ModelRouterLanguageModel, type MastraModelConfig } from "@mastra/core/llm";
import type { Bot, BotModelConfig, InferenceDiagnostic, ProviderStatus, RunBudget } from "@/lib/shared/types";
import { runUsageTotals } from "./db";
import {
  effectiveLimitsForModel,
  parseTpmLimitMessage,
  wrapLanguageModelWithBudget,
  type ProviderRateLimiter,
} from "./inference-budget";

/** A model reference: `<provider>/<model>`, e.g. "google/gemini-2.5-flash". */
export type ModelRef = string;

export function parseModelRef(ref: string): { provider: string; model: string } | null {
  const i = ref.indexOf("/");
  if (i <= 0) return null;
  const provider = ref.slice(0, i);
  const model = ref.slice(i + 1);
  if (!model) return null;
  return { provider, model };
}

/** Providers with an OpenAI-compatible URL taken from env rather than the registry. */
const URL_PROVIDERS = new Set(["openai-compatible", "local"]);

/** Resolve one model ref to the config Mastra accepts. Throws a readable error
 * when the provider isn't configured — callers show that to the user. */
export function resolveModelConfig(ref: string): MastraModelConfig {
  const parsed = parseModelRef(ref);
  if (!parsed) throw new Error(`"${ref}" is not a model ref like provider/model.`);
  const { provider } = parsed;

  if (provider === "mock") return ref as MastraModelConfig;
  if (URL_PROVIDERS.has(provider)) {
    const url =
      provider === "local" ? process.env.LOCAL_MODEL_BASE_URL : process.env.OPENAI_COMPATIBLE_BASE_URL;
    if (!url) {
      throw new Error(`Set ${provider === "local" ? "LOCAL_MODEL_BASE_URL" : "OPENAI_COMPATIBLE_BASE_URL"} in .env to use ${ref}.`);
    }
    const apiKey =
      provider === "local" ? (process.env.LOCAL_MODEL_API_KEY ?? "local") : (process.env.OPENAI_COMPATIBLE_API_KEY ?? "");
    return {
      id: ref as `${string}/${string}`,
      url,
      apiKey: apiKey || "none",
    };
  }
  return ref as MastraModelConfig;
}

/** True when the provider behind a ref has its env credentials/URL set. */
export function refConfigured(ref: string): boolean {
  const parsed = parseModelRef(ref);
  if (!parsed) return false;
  const { provider } = parsed;
  switch (provider) {
    case "mock":
      return true;
    case "openai-compatible":
      return Boolean(process.env.OPENAI_COMPATIBLE_BASE_URL);
    case "local":
      return Boolean(process.env.LOCAL_MODEL_BASE_URL);
    case "nebius":
      return Boolean(process.env.NEBIUS_API_KEY);
    case "anthropic":
      return Boolean(process.env.ANTHROPIC_API_KEY);
    case "google":
      return Boolean(process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY);
    case "openai":
      return Boolean(process.env.OPENAI_API_KEY);
    case "groq":
      return Boolean(process.env.GROQ_API_KEY);
    default:
      // Unknown registry provider: assume Mastra may know it; fails loudly if not.
      return true;
  }
}

export interface ChainEntry {
  model: MastraModelConfig;
  maxRetries: number;
  ref?: string;
}

/** A bot's model config → ordered fallback chain Mastra executes. Unconfigured
 * and duplicate fallbacks are skipped so quotas/time aren't wasted. */
export function modelChain(config: BotModelConfig | undefined, defaultRef: string): ChainEntry[] {
  const primary = config?.primary?.trim() || defaultRef;
  const chain: ChainEntry[] = [{ model: resolveModelConfig(primary), maxRetries: 2, ref: primary }];
  const seen = new Set([primary]);
  for (const ref of config?.fallback ?? []) {
    const clean = ref.trim();
    if (!clean || seen.has(clean) || !refConfigured(clean)) continue;
    seen.add(clean);
    chain.push({ model: resolveModelConfig(clean), maxRetries: 2, ref: clean });
  }
  return chain;
}

export interface GuardedChainOptions {
  caller: InferenceDiagnostic["caller"];
  runId?: string;
  taskId?: string;
  conversationId?: string;
  botId?: string;
  signal?: AbortSignal;
  limiter?: ProviderRateLimiter;
  maxRateLimitRetries?: number;
  maxWaitMs?: number;
  onDiagnostic?: (diag: InferenceDiagnostic) => void;
}

/** Resolve the outer Agent maxOutputTokens hint across the chain; each wrapped
 * model in `guardedModelChain()` then enforces its own exact per-model cap. */
export function defaultMaxOutputTokens(config: BotModelConfig | undefined, defaultRef: string): number {
  const chain = modelChain(config, defaultRef);
  let maxOut = effectiveLimitsForModel(config?.primary?.trim() || defaultRef).maxOutputTokens;
  for (const entry of chain) {
    if (entry.ref) {
      maxOut = Math.max(maxOut, effectiveLimitsForModel(entry.ref).maxOutputTokens);
    }
  }
  return maxOut;
}

/** Build an ordered fallback chain wrapped at the LanguageModelV2 transport
 * layer with per-provider/per-model budgeting, evidence-preserving compaction,
 * shared rate limiting, and sanitized diagnostics. Sets Mastra `maxRetries: 0`
 * because the wrapper owns smart, cancellation-aware retry/compaction and
 * never blindly retries identical oversized requests. */
export function guardedModelChain(
  config: BotModelConfig | undefined,
  defaultRef: string,
  options: GuardedChainOptions,
): ChainEntry[] {
  const raw = modelChain(config, defaultRef);
  const primaryRef = raw[0]?.ref ?? config?.primary?.trim() ?? defaultRef;
  return raw.map((entry, idx) => {
    const selectedRef = entry.ref ?? (typeof entry.model === "string" ? entry.model : primaryRef);
    const parsed = parseModelRef(selectedRef);
    if (parsed?.provider === "mock") {
      return { model: entry.model, maxRetries: 0, ref: selectedRef };
    }
    const routerModel = new ModelRouterLanguageModel(entry.model as never);
    const wrapped = wrapLanguageModelWithBudget(routerModel as never, {
      caller: options.caller,
      primaryModel: primaryRef,
      selectedModel: selectedRef,
      isFallback: idx > 0,
      runId: options.runId,
      taskId: options.taskId,
      conversationId: options.conversationId,
      botId: options.botId,
      signal: options.signal,
      limiter: options.limiter,
      maxRateLimitRetries: options.maxRateLimitRetries,
      maxWaitMs: options.maxWaitMs,
      classifyError: (msg, statusCode) => classifyModelError(msg, statusCode),
      onDiagnostic: options.onDiagnostic,
    });
    return {
      model: wrapped as unknown as MastraModelConfig,
      maxRetries: 0,
      ref: selectedRef,
    };
  });
}

// ── task-based model routing (Module J) ─────────────────────────────────

/** Pick the best model config for a specific task capability without silently
 * switching from live to mock. Respects optional env overrides like
 * NEXORA_MODEL_REASONING / NEXORA_MODEL_FAST / NEXORA_MODEL_CODING. */
export function routeModelForTask(capability: string, bot: Pick<Bot, "model" | "modelConfig">, modelHint?: string): BotModelConfig {
  const basePrimary = bot.modelConfig?.primary?.trim() || bot.model || defaultModelRef();
  const baseFallback = [...(bot.modelConfig?.fallback ?? [])];
  const cap = capability.toLowerCase();

  let preferred: string | undefined;
  if (modelHint && parseModelRef(modelHint) && refConfigured(modelHint)) {
    preferred = modelHint;
  } else if (/(analysis|financial|verification|consolidation|planning)/.test(cap) && process.env.NEXORA_MODEL_REASONING && refConfigured(process.env.NEXORA_MODEL_REASONING)) {
    preferred = process.env.NEXORA_MODEL_REASONING;
  } else if (/(code|dev|engineering)/.test(cap) && process.env.NEXORA_MODEL_CODING && refConfigured(process.env.NEXORA_MODEL_CODING)) {
    preferred = process.env.NEXORA_MODEL_CODING;
  } else if (/(writing|content|summary|operations)/.test(cap) && process.env.NEXORA_MODEL_FAST && refConfigured(process.env.NEXORA_MODEL_FAST)) {
    preferred = process.env.NEXORA_MODEL_FAST;
  }

  if (preferred && preferred !== basePrimary) {
    return {
      primary: preferred,
      fallback: [basePrimary, ...baseFallback.filter((r) => r !== preferred && r !== basePrimary)],
    };
  }
  return { primary: basePrimary, fallback: baseFallback };
}

// ── provider error classification (rate-limit / auth / context length) ──

export type ModelErrorKind =
  | "oversized_request"
  | "rate_limit"
  | "auth"
  | "context_length"
  | "schema"
  | "transient"
  | "invalid_model"
  | "unknown";

export function classifyModelError(
  message: string,
  statusCode?: number,
): { kind: ModelErrorKind; retryable: boolean; advice: string; limitTokens?: number; requestedTokens?: number } {
  const m = message.toLowerCase();
  const tpm = parseTpmLimitMessage(message);
  if (statusCode === 413 || tpm.isSingleRequestTooLarge) {
    return {
      kind: "oversized_request",
      retryable: false,
      limitTokens: tpm.limitTokens,
      requestedTokens: tpm.requestedTokens,
      advice:
        "Single request exceeds the model's TPM allowance. Do not retry identically — compact prompt/tool context or switch to a fallback model with higher TPM.",
    };
  }
  if (statusCode === 401 || statusCode === 403 || /\b(401|403)\b|unauthori[sz]ed|invalid.?api.?key|forbidden|authentication/.test(m)) {
    return { kind: "auth", retryable: false, advice: "Check the provider API key in .env (do not retry blindly)." };
  }
  if (statusCode === 404 || /\b404\b|model.?not.?found|does not exist|decommissioned|deprecated|unsupported model/.test(m)) {
    return { kind: "invalid_model", retryable: false, advice: "Model identifier is unavailable on this provider; verify catalog via Preflight." };
  }
  if (/context.?length|maximum context|too many tokens|prompt is too long|exceeds the context window/.test(m)) {
    return { kind: "context_length", retryable: false, advice: "Input or reasoning exceeded context window; compact context or select a larger-context model." };
  }
  if (statusCode === 429 || /\b429\b|rate.?limit|quota|resource_exhausted|too many requests/.test(m)) {
    return {
      kind: "rate_limit",
      retryable: true,
      limitTokens: tpm.limitTokens,
      requestedTokens: tpm.requestedTokens,
      advice: "Temporary provider rate limit or quota reached; wait for Retry-After / reset window or switch to a configured fallback model.",
    };
  }
  if (/json|schema|parse|structured output/.test(m)) {
    return { kind: "schema", retryable: true, advice: "Model returned malformed structured output; bounded repair retry applies." };
  }
  if (/timeout|timed out|502|503|504|500|econnreset|econnrefused|fetch failed|network|socket/.test(m)) {
    return { kind: "transient", retryable: true, advice: "Transient network or upstream outage; eligible for exponential backoff." };
  }
  return { kind: "unknown", retryable: true, advice: "Unexpected inference error." };
}

// ── run-level shared request/token/estimated-cost budget guard ──────────

export const DEFAULT_RUN_BUDGET: Required<Pick<RunBudget, "maxRequests" | "maxTokens">> = {
  maxRequests: Math.max(1, Number(process.env.NEXORA_RUN_MAX_REQUESTS || 30)),
  maxTokens: Math.max(1000, Number(process.env.NEXORA_RUN_MAX_TOKENS || 250_000)),
};

export async function checkRunBudget(
  runId: string,
  budget?: RunBudget,
): Promise<{ ok: true; used: { requests: number; tokens: number; estimatedCostUsd: number | null } } | { ok: false; reason: string; used: { requests: number; tokens: number; estimatedCostUsd: number | null } }> {
  const used = await runUsageTotals(runId);
  const maxReq = budget?.maxRequests ?? DEFAULT_RUN_BUDGET.maxRequests;
  const maxTok = budget?.maxTokens ?? DEFAULT_RUN_BUDGET.maxTokens;
  if (maxReq > 0 && used.requests >= maxReq) {
    return { ok: false, reason: `Run request budget reached (${used.requests}/${maxReq} inference calls).`, used };
  }
  if (maxTok > 0 && used.tokens >= maxTok) {
    return { ok: false, reason: `Run token budget reached (${used.tokens.toLocaleString()}/${maxTok.toLocaleString()} tokens).`, used };
  }
  if (budget?.maxEstimatedCostUsd && budget.maxEstimatedCostUsd > 0 && used.estimatedCostUsd !== null && used.estimatedCostUsd >= budget.maxEstimatedCostUsd) {
    return {
      ok: false,
      reason: `Estimated run cost limit reached ($${used.estimatedCostUsd.toFixed(4)} / $${budget.maxEstimatedCostUsd.toFixed(2)} — estimate based on known model pricing).`,
      used,
    };
  }
  return { ok: true, used };
}

// ── lightweight live provider readiness preflight (no secret leakage) ───

export interface ProviderPreflightResult {
  provider: string;
  configured: boolean;
  reachable: boolean;
  status: "ready" | "not_configured" | "auth_failed" | "rate_limited" | "unavailable" | "mock";
  modelsSample?: string[];
  modelCount?: number;
  latencyMs?: number;
  structuredOutputHint?: string;
  toolCallingHint?: string;
  error?: string;
  checkedAt: string;
}

export async function preflightProvider(providerId: string): Promise<ProviderPreflightResult> {
  const checkedAt = new Date().toISOString();
  if (providerId === "mock") {
    return {
      provider: "mock",
      configured: true,
      reachable: true,
      status: "mock",
      modelCount: 1,
      modelsSample: ["mock/mock-model"],
      structuredOutputHint: "Heuristic planner (non-LLM)",
      toolCallingHint: "Scripted tool calls (web_search, memory_add, ask_user, browser_goto)",
      checkedAt,
    };
  }

  const probe = async (url: string, headers: Record<string, string>, extract: (json: unknown) => string[]): Promise<ProviderPreflightResult> => {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return { provider: providerId, configured: true, reachable: false, status: "auth_failed", latencyMs, error: `HTTP ${res.status} authentication failed`, checkedAt };
      }
      if (res.status === 429) {
        return { provider: providerId, configured: true, reachable: false, status: "rate_limited", latencyMs, error: "HTTP 429 rate limited", checkedAt };
      }
      if (!res.ok) {
        return { provider: providerId, configured: true, reachable: false, status: "unavailable", latencyMs, error: `HTTP ${res.status} ${res.statusText}`, checkedAt };
      }
      const json: unknown = await res.json();
      const names = extract(json);
      return {
        provider: providerId,
        configured: true,
        reachable: true,
        status: "ready",
        latencyMs,
        modelCount: names.length,
        modelsSample: names.slice(0, 6),
        structuredOutputHint: "JSON repair retries enabled (max 2)",
        toolCallingHint: "Verify per-model tool flag in Model Configuration",
        checkedAt,
      };
    } catch (err) {
      return {
        provider: providerId,
        configured: true,
        reachable: false,
        status: "unavailable",
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message.slice(0, 160) : String(err),
        checkedAt,
      };
    }
  };

  switch (providerId) {
    case "google": {
      const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY;
      if (!key) return { provider: "google", configured: false, reachable: false, status: "not_configured", checkedAt };
      return probe(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=20",
        { "x-goog-api-key": key },
        (j) => ((j as { models?: Array<{ name?: string }> }).models ?? []).map((m) => String(m.name ?? "").replace(/^models\//, "")).filter(Boolean),
      );
    }
    case "groq": {
      const key = process.env.GROQ_API_KEY;
      if (!key) return { provider: "groq", configured: false, reachable: false, status: "not_configured", checkedAt };
      return probe(
        "https://api.groq.com/openai/v1/models",
        { Authorization: `Bearer ${key}` },
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    case "nebius": {
      const key = process.env.NEBIUS_API_KEY;
      if (!key) return { provider: "nebius", configured: false, reachable: false, status: "not_configured", checkedAt };
      return probe(
        "https://api.tokenfactory.nebius.com/v1/models",
        { Authorization: `Bearer ${key}` },
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    case "openai": {
      const key = process.env.OPENAI_API_KEY;
      if (!key) return { provider: "openai", configured: false, reachable: false, status: "not_configured", checkedAt };
      return probe(
        "https://api.openai.com/v1/models",
        { Authorization: `Bearer ${key}` },
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    case "anthropic": {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) return { provider: "anthropic", configured: false, reachable: false, status: "not_configured", checkedAt };
      return probe(
        "https://api.anthropic.com/v1/models",
        { "x-api-key": key, "anthropic-version": "2023-06-01" },
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    case "local": {
      const base = process.env.LOCAL_MODEL_BASE_URL?.replace(/\/+$/, "");
      if (!base) return { provider: "local", configured: false, reachable: false, status: "not_configured", checkedAt };
      const key = process.env.LOCAL_MODEL_API_KEY;
      return probe(
        `${base}/models`,
        key ? { Authorization: `Bearer ${key}` } : {},
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    case "openai-compatible": {
      const base = process.env.OPENAI_COMPATIBLE_BASE_URL?.replace(/\/+$/, "");
      if (!base) return { provider: "openai-compatible", configured: false, reachable: false, status: "not_configured", checkedAt };
      const key = process.env.OPENAI_COMPATIBLE_API_KEY;
      return probe(
        `${base}/models`,
        key ? { Authorization: `Bearer ${key}` } : {},
        (j) => ((j as { data?: Array<{ id?: string }> }).data ?? []).map((m) => String(m.id ?? "")).filter(Boolean),
      );
    }
    default:
      return { provider: providerId, configured: false, reachable: false, status: "not_configured", error: "Unknown provider", checkedAt };
  }
}

// ── cost tracking (estimated USD per 1M tokens; unknown → null, NEVER 0) ─

const STATIC_PRICES: Record<string, { inputPerM: number; outputPerM: number }> = {
  "anthropic/claude-opus-4-1": { inputPerM: 15, outputPerM: 75 },
  "anthropic/claude-sonnet-4-5": { inputPerM: 3, outputPerM: 15 },
  "anthropic/claude-haiku-4-5": { inputPerM: 1, outputPerM: 5 },
  "google/gemini-2.5-pro": { inputPerM: 1.25, outputPerM: 10 },
  "google/gemini-2.5-flash": { inputPerM: 0.3, outputPerM: 2.5 },
  "openai/gpt-4o": { inputPerM: 2.5, outputPerM: 10 },
  "openai/gpt-4o-mini": { inputPerM: 0.15, outputPerM: 0.6 },
};

/** Returns estimated USD per 1M tokens for known models. Local self-hosted
 * inference has $0 API fee (electricity/hardware separate). Unknown hosted
 * models ALWAYS return null — never reported as zero. */
export function staticPrice(ref: string): { inputPerM: number; outputPerM: number } | null {
  const parsed = parseModelRef(ref);
  if (!parsed) return null;
  if (parsed.provider === "local") return { inputPerM: 0, outputPerM: 0 };
  return STATIC_PRICES[ref] ?? null;
}

export type { ProviderStatus };

// ── default chain + one-time model migration ────────────────────────────

const DEFAULT_CHAIN: string[] = [
  "google/gemini-3-flash-preview",
  "google/gemini-flash-lite-latest",
  "groq/llama-3.3-70b-versatile",
  "groq/qwen/qwen3.8-27b",
  "nebius/MiniMaxAI/MiniMax-M3",
  "openai/gpt-4o-mini",
  "anthropic/claude-haiku-4-5",
  "local/qwen3:8b",
];

export function defaultModelRef(): string {
  return DEFAULT_CHAIN.find((ref) => refConfigured(ref)) ?? DEFAULT_CHAIN[0];
}

/** Fallbacks that accompany the default primary (configured ones only). */
export function defaultFallbackChain(primary: string): string[] {
  return DEFAULT_CHAIN.filter((ref) => ref !== primary && refConfigured(ref));
}

export interface MigratableModel {
  model?: string;
  modelConfig?: { primary?: string; fallback?: string[] };
}

/** Idempotent migration: returns the modelConfig a stored bot should have when
 * its configured provider has no credentials set. */
export function migrateBotModel(bot: MigratableModel): { modelConfig: { primary: string; fallback: string[] }; model: string } | null {
  const primary = bot.modelConfig?.primary?.trim() || bot.model?.trim() || "";
  if (primary && refConfigured(primary)) return null;
  const newPrimary = defaultModelRef();
  return { modelConfig: { primary: newPrimary, fallback: defaultFallbackChain(newPrimary) }, model: newPrimary };
}
