// The model picker's catalog (Module J). Supports Google Gemini, Groq, Nebius,
// OpenAI, Anthropic, OpenAI-compatible gateways, and local Ollama endpoints.
// Unknown hosted model pricing stays `null` — never coerced to $0.
import type { ModelOption } from "@/lib/shared/types";
import { defaultModelRef, staticPrice } from "./model-router";

/** The default model ref for new agents — first configured provider wins. */
export const DEFAULT_MODEL = defaultModelRef();

type Row = [
  id: string,
  context: number,
  tools: boolean,
  reasoning: boolean,
  vision: boolean,
  inPerM: number | null,
  outPerM: number | null,
  note?: string,
];

const STATIC: Row[] = [
  ["MiniMaxAI/MiniMax-M3", 1048576, true, true, false, 0.3, 1.2],
  ["deepseek-ai/DeepSeek-V4-Flash-0731", 1024000, true, true, false, 0.14, 0.28],
  ["deepseek-ai/DeepSeek-V4.1-Flash", 1048000, true, true, true, 0.3, 1.2],
  ["deepseek-ai/DeepSeek-V4-Pro", 1048576, true, true, false, 1.75, 3.5],
  ["Qwen/Qwen3.5-397B-A17B", 262144, true, true, false, 0.6, 3.6],
  ["Qwen/Qwen3.8-27B", 262144, true, true, false, 0.45, 3],
  ["Qwen/Qwen3-235B-A22B-Instruct-2507", 262144, true, false, false, 0.2, 0.6],
  ["Qwen/Qwen3-30B-A3B-Instruct-2507", 262144, true, false, false, 0.1, 0.3],
  ["zai-org/GLM-5.3", 1024000, true, true, false, 1.4, 4.4],
  ["zai-org/GLM-5.3-Flash", 1024000, true, true, false, 0.15, 0.5],
  ["moonshotai/Kimi-K3", 1048576, true, true, false, 3, 15],
  ["moonshotai/Kimi-K2.7-Code", 262144, true, true, false, 0.95, 4],
  ["nvidia/Nemotron-3_5-Lightning", 1048576, true, true, false, 0.06, 0.24],
  ["nvidia/nemotron-3-super-120b-a12b", 262144, true, true, false, 0.3, 0.9],
  ["nvidia/Nemotron-3-Ultra-550b-a55b", 1048576, true, true, false, 1, 3],
  ["openai/gpt-oss-120b", 131072, true, true, false, 0.15, 0.6],
  ["NousResearch/Hermes-4-405B", 131072, true, true, false, 1, 3],
  ["google/gemma-3-27b-it", 110000, true, false, true, 0.1, 0.3],
];

function label(id: string): string {
  const name = id.split("/").pop() ?? id;
  return name.replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
}

function fromRow([id, context, tools, reasoning, vision, inPerM, outPerM, note]: Row, live = false): ModelOption {
  return {
    id,
    label: label(id),
    provider: id.split("/")[0],
    context,
    tools,
    reasoning,
    vision,
    structuredOutput: tools,
    inputPerM: inPerM,
    outputPerM: outPerM,
    live,
    ...(note ? { pricingNote: note } : {}),
  };
}

const staticOptions = STATIC.map((r) => fromRow(r));

// Non-Nebius providers surfaced in the Model Picker. Unverified/preview pricing
// is explicitly `null` (never reported as $0 for hosted APIs).
const OTHER_PROVIDERS: Row[] = [
  ["google/gemini-3-flash-preview", 1048576, true, true, true, null, null, "Preview pricing unverified — tokens measured, cost shown as unknown"],
  ["google/gemini-flash-lite-latest", 1048576, true, false, true, null, null, "Alias pricing varies by snapshot — verify provider console"],
  ["google/gemini-2.5-flash", 1048576, true, true, true, 0.3, 2.5, "Static estimate (USD / 1M); free tier subject to quota"],
  ["google/gemini-2.5-pro", 1048576, true, true, true, 1.25, 10, "Static estimate (USD / 1M)"],
  ["groq/llama-3.3-70b-versatile", 131072, true, false, false, null, null, "Free tier rate-limited; exact paid rate unverified"],
  ["groq/qwen/qwen3.8-27b", 131072, true, true, false, null, null, "Free tier rate-limited; exact paid rate unverified"],
  ["anthropic/claude-sonnet-4-5", 200000, true, true, true, 3, 15, "Static estimate (USD / 1M)"],
  ["anthropic/claude-haiku-4-5", 200000, true, true, true, 1, 5, "Static estimate (USD / 1M)"],
  ["openai/gpt-4o", 128000, true, true, true, 2.5, 10, "Static estimate (USD / 1M)"],
  ["openai/gpt-4o-mini", 128000, true, true, true, 0.15, 0.6, "Static estimate (USD / 1M)"],
  ["local/qwen3:8b", 131072, true, true, false, 0, 0, "Local Ollama endpoint ($0 API fee; local hardware/power applies)"],
  ["local/llama3.3:70b", 131072, true, false, false, 0, 0, "Local Ollama endpoint ($0 API fee; requires high RAM/VRAM)"],
];

const otherOptions = OTHER_PROVIDERS.map((r) => fromRow(r));

interface LiveModel {
  id: string;
  name?: string;
  context_length?: number;
  architecture?: { modality?: string };
  pricing?: { prompt?: string; completion?: string };
  supported_features?: string[] | null;
  status?: string | null;
}

const g = globalThis as unknown as { __opencrewbotModels?: { at: number; options: ModelOption[] } };
const LIVE_TTL_MS = 10 * 60 * 1000;

async function fetchLive(): Promise<ModelOption[] | null> {
  const key = process.env.NEBIUS_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch("https://api.tokenfactory.nebius.com/v1/models?verbose=true", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: LiveModel[] };
    const known = new Map(staticOptions.map((o) => [o.id, o]));
    const options: ModelOption[] = [];
    for (const m of json.data ?? []) {
      const modality = m.architecture?.modality ?? "text->text";
      if (!modality.endsWith("->text")) continue;
      if (m.status && m.status !== "active") continue;
      const base = known.get(m.id);
      const features = m.supported_features ? new Set(m.supported_features.map((f) => f.toLowerCase())) : null;
      const name = m.name ? label(m.name.split("/").pop() ?? m.name) : undefined;
      const perM = (v?: string) => (v === undefined ? null : Math.round(Number(v) * 1e6 * 10_000) / 10_000);
      options.push({
        id: m.id,
        label: name ?? base?.label ?? label(m.id),
        provider: m.id.split("/")[0],
        context: m.context_length ?? base?.context ?? 0,
        tools: features ? features.has("tools") : (base?.tools ?? false),
        reasoning: features ? features.has("reasoning") : (base?.reasoning ?? false),
        vision: base?.vision ?? modality.includes("image"),
        structuredOutput: features ? features.has("tools") : (base?.tools ?? false),
        inputPerM: perM(m.pricing?.prompt) ?? base?.inputPerM ?? null,
        outputPerM: perM(m.pricing?.completion) ?? base?.outputPerM ?? null,
        live: true,
      });
    }
    return options.length ? options : null;
  } catch {
    return null;
  }
}

/** The catalog: live Nebius models when configured + configured custom models + static multi-provider options. */
export async function listModels(fresh = false): Promise<ModelOption[]> {
  const cached = g.__opencrewbotModels;
  if (!fresh && cached && Date.now() - cached.at < LIVE_TTL_MS) return cached.options;
  const live = await fetchLive();
  const nebius = live ?? staticOptions;
  const custom: ModelOption[] = [];
  for (const raw of (process.env.LOCAL_MODEL_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const id = raw.startsWith("local/") ? raw : `local/${raw}`;
    custom.push(fromRow([id, 131072, true, false, false, 0, 0, "Custom local model from LOCAL_MODEL_MODELS"]));
  }
  for (const raw of (process.env.OPENAI_COMPATIBLE_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const id = raw.startsWith("openai-compatible/") ? raw : `openai-compatible/${raw}`;
    custom.push(fromRow([id, 131072, true, false, false, null, null, "Custom endpoint model — pricing unknown"]));
  }
  const known = new Set(nebius.map((o) => o.id));
  const merged = [...nebius];
  for (const opt of [...otherOptions, ...custom]) {
    if (known.has(opt.id)) continue;
    known.add(opt.id);
    merged.push(opt);
  }
  const options = merged.sort((a, b) => Number(b.tools) - Number(a.tools) || a.id.localeCompare(b.id));
  if (live) g.__opencrewbotModels = { at: Date.now(), options };
  return options;
}

export async function findModel(id: string): Promise<ModelOption | undefined> {
  return (await listModels()).find((m) => m.id === id) ?? staticOptions.find((m) => m.id === id);
}

/** Estimate price of one call. Returns `null` whenever pricing is unknown (never coerced to 0). */
export function costUsdFor(ref: string, input: number, output: number): number | null {
  const parsed = ref.match(/^([a-z0-9-]+)\//);
  if (!parsed || parsed[1] === "nebius" || parsed[1] === "mock") return null;
  const price = staticPrice(ref);
  if (!price) return null;
  return (input * price.inputPerM + output * price.outputPerM) / 1e6;
}

export function costUsd(model: ModelOption | undefined, input: number, output: number): number | null {
  if (!model || model.inputPerM === null || model.outputPerM === null) return null;
  return (input * model.inputPerM + output * model.outputPerM) / 1e6;
}
