// The model layer (PRD module J). Every agent's model goes through here: a
// model ref like "nebius/MiniMaxAI/MiniMax-M3", "anthropic/claude-sonnet-4-5"
// or "local/qwen3:8b" resolves to a Mastra model config, and a bot's
// { primary, fallback } list becomes a fallback chain the Mastra agent runs.
// Registry providers (Nebius, Anthropic, Google, OpenAI, …) resolve from
// Mastra's built-in provider registry using their env keys. Custom endpoints
// (a company gateway, Ollama) use an explicit OpenAI-compatible config.
// Nothing in business logic may hard-code a provider.
import type { MastraModelConfig } from "@mastra/core/llm";
import type { BotModelConfig, ProviderStatus } from "@/lib/shared/types";

/** A model reference: `<provider>/<model>`, e.g. "nebius/Qwen/Qwen3.8-27B". */
export type ModelRef = string;

export function parseModelRef(ref: string): { provider: string; model: string } | null {
  const i = ref.indexOf("/");
  if (i <= 0) return null;
  return { provider: ref.slice(0, i), model: ref.slice(i + 1) };
}

/** Providers with an OpenAI-compatible URL taken from env rather than the registry. */
const URL_PROVIDERS = new Set(["openai-compatible", "local"]);

/** Resolve one model ref to the config Mastra accepts. Throws a readable error
 * when the provider isn't configured — callers show that to the person. */
export function resolveModelConfig(ref: string): MastraModelConfig {
  const parsed = parseModelRef(ref);
  if (!parsed) throw new Error(`"${ref}" is not a model ref like provider/model.`);
  const { provider, model } = parsed;

  if (provider === "mock") return ref as MastraModelConfig; // resolved by the runtime's mock model
  if (URL_PROVIDERS.has(provider)) {
    const url =
      provider === "local" ? process.env.LOCAL_MODEL_BASE_URL : process.env.OPENAI_COMPATIBLE_BASE_URL;
    if (!url) throw new Error(`Set ${provider === "local" ? "LOCAL_MODEL_BASE_URL" : "OPENAI_COMPATIBLE_BASE_URL"} in .env to use ${ref}.`);
    const apiKey =
      provider === "local" ? (process.env.LOCAL_MODEL_API_KEY ?? "local") : (process.env.OPENAI_COMPATIBLE_API_KEY ?? "");
    return {
      id: ref as `${string}/${string}`,
      url,
      apiKey: apiKey || "none",
    };
  }
  // Registry providers (nebius, anthropic, google, openai, groq, …): Mastra
  // resolves these itself from its provider list, reading the provider's env key.
  return ref as MastraModelConfig;
}

/** True when the provider behind a ref has its env keys set (so the ref could run now). */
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
    default:
      // Unknown registry provider: assume Mastra knows it; it fails loudly if not.
      return true;
  }
}

export interface ChainEntry {
  model: MastraModelConfig;
  maxRetries: number;
}

/** A bot's model config → the ordered chain Mastra runs: primary first, then
 * fallbacks. Fallbacks whose provider isn't configured are skipped (they'd only
 * burn time failing), and duplicates of the primary are dropped. */
export function modelChain(config: BotModelConfig | undefined, defaultRef: string): ChainEntry[] {
  const primary = config?.primary?.trim() || defaultRef;
  const chain: ChainEntry[] = [{ model: resolveModelConfig(primary), maxRetries: 2 }];
  const seen = new Set([primary]);
  for (const ref of config?.fallback ?? []) {
    const clean = ref.trim();
    if (!clean || seen.has(clean) || !refConfigured(clean)) continue;
    seen.add(clean);
    chain.push({ model: resolveModelConfig(clean), maxRetries: 2 });
  }
  return chain;
}

// ── cost tracking (PRD FR-J3) ───────────────────────────────────────────
// Nebius prices come live from Token Factory (models.ts). For other providers
// we keep a small static table (USD per 1M tokens, checked 2026-11; estimates
// documented in docs/COSTS.md). Local models cost nothing. Unknown → null:
// we record tokens but not a made-up price.

const STATIC_PRICES: Record<string, { inputPerM: number; outputPerM: number }> = {
  "anthropic/claude-opus-4-1": { inputPerM: 15, outputPerM: 75 },
  "anthropic/claude-sonnet-4-5": { inputPerM: 3, outputPerM: 15 },
  "anthropic/claude-haiku-4-5": { inputPerM: 1, outputPerM: 5 },
  "google/gemini-2.5-pro": { inputPerM: 1.25, outputPerM: 10 },
  "google/gemini-2.5-flash": { inputPerM: 0.3, outputPerM: 2.5 },
  "openai/gpt-4o": { inputPerM: 2.5, outputPerM: 10 },
  "openai/gpt-4o-mini": { inputPerM: 0.15, outputPerM: 0.6 },
};

export function staticPrice(ref: string): { inputPerM: number; outputPerM: number } | null {
  const parsed = parseModelRef(ref);
  if (!parsed) return null;
  if (parsed.provider === "local") return { inputPerM: 0, outputPerM: 0 };
  return STATIC_PRICES[ref] ?? null;
}

export type { ProviderStatus };

// ── default chain + one-time model migration ────────────────────────────

/** Preference-ordered default model refs; the first whose provider is
 * configured wins. Keeps every bot on a live chain without per-bot edits. */
const DEFAULT_CHAIN: string[] = [
  "google/gemini-3-flash-preview",
  "google/gemini-flash-lite-latest",
  "groq/qwen/qwen3.8-27b",
  "nebius/MiniMaxAI/MiniMax-M3",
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

/** Idempotent migration: returns the modelConfig a stored bot should have.
 * Null when the stored config already points at a configured provider. */
export function migrateBotModel(bot: MigratableModel): { modelConfig: { primary: string; fallback: string[] }; model: string } | null {
  const primary = bot.modelConfig?.primary?.trim() || bot.model?.trim() || "";
  if (primary && refConfigured(primary)) return null; // already live — nothing to do
  const newPrimary = defaultModelRef();
  return { modelConfig: { primary: newPrimary, fallback: defaultFallbackChain(newPrimary) }, model: newPrimary };
}
