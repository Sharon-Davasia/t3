import { existsSync, mkdirSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import type { AppStatus, ProviderStatus } from "@/lib/shared/types";

// The data folder is chosen at runtime, so keep the bundler from tracing it.
export const DATA_DIR = resolve(/*turbopackIgnore: true*/ process.env.OPENCREWBOT_DATA_DIR || "./data");
export const WORKSPACES_DIR = resolve(DATA_DIR, "workspaces");
mkdirSync(WORKSPACES_DIR, { recursive: true });
// Agent spec files (module B) and memory files (module E) live outside data/
// so a fresh checkout ships with the seed roster.
export const AGENTS_DIR = resolve(process.env.OPENCREWBOT_AGENTS_DIR || "./agents");

// The app was called CrewRoom before; carry an existing database over once.
const APP_DB_PATH = resolve(DATA_DIR, "opencrewbot.db");
const LEGACY_DB_PATH = resolve(DATA_DIR, "crewroom.db");
if (!existsSync(APP_DB_PATH) && existsSync(LEGACY_DB_PATH)) renameSync(LEGACY_DB_PATH, APP_DB_PATH);

export const APP_DB_URL = `file:${APP_DB_PATH}`;
export const MASTRA_DB_URL = `file:${resolve(DATA_DIR, "mastra.db")}`;

/** The single local owner every bot thread belongs to. */
export const OWNER_ID = "owner";

export const keys = {
  nebius: () => Boolean(process.env.NEBIUS_API_KEY),
  tavily: () => Boolean(process.env.TAVILY_API_KEY),
  jev: () => Boolean(process.env.TYPESAFE_API_KEY),
  browserbase: () => Boolean(process.env.BROWSERBASE_API_KEY),
  composio: () => Boolean(process.env.COMPOSIO_API_KEY),
  github: () => Boolean(process.env.GITHUB_TOKEN),
  notion: () => Boolean(process.env.NOTION_TOKEN),
  slack: () => Boolean(process.env.SLACK_BOT_TOKEN),
};

/** True when MOCK_MODE=true forces mock output even with keys set (PRD §5). */
export const forceMock = () => process.env.MOCK_MODE === "true";

/** Without any configured model provider, bots run on a scripted local model so the UI still works. */
export const isMock = () => forceMock() || !modelProviderKeys().some((k) => k());

/** Env keys that make at least one real model provider available. */
export function modelProviderKeys(): Array<() => boolean> {
  return [
    () => keys.nebius(),
    () => Boolean(process.env.ANTHROPIC_API_KEY),
    () => Boolean(process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY),
    () => Boolean(process.env.OPENAI_API_KEY),
    () => Boolean(process.env.OPENAI_COMPATIBLE_API_KEY) && Boolean(process.env.OPENAI_COMPATIBLE_BASE_URL),
    // Ollama and friends usually need no key, so the base URL alone counts.
    () => Boolean(process.env.LOCAL_MODEL_BASE_URL),
    () => Boolean(process.env.GROQ_API_KEY),
  ];
}

export function appStatus(): AppStatus {
  return {
    mock: isMock(),
    keys: { nebius: keys.nebius(), tavily: keys.tavily(), jev: keys.jev(), browserbase: keys.browserbase(), composio: keys.composio() },
    providers: providerStatuses(),
    dataDir: DATA_DIR,
  };
}

function providerStatuses(): ProviderStatus[] {
  return [
    { id: "nebius", label: "Nebius Token Factory", kind: "registry", configured: keys.nebius(), envKeys: ["NEBIUS_API_KEY"] },
    {
      id: "anthropic",
      label: "Anthropic",
      kind: "registry",
      configured: Boolean(process.env.ANTHROPIC_API_KEY),
      envKeys: ["ANTHROPIC_API_KEY"],
    },
    { id: "google", label: "Google", kind: "registry", configured: Boolean(process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY), envKeys: ["GOOGLE_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY"] },
    { id: "openai", label: "OpenAI", kind: "registry", configured: Boolean(process.env.OPENAI_API_KEY), envKeys: ["OPENAI_API_KEY"] },
    {
      id: "openai-compatible",
      label: "OpenAI-compatible API",
      kind: "openai-compatible",
      configured: Boolean(process.env.OPENAI_COMPATIBLE_BASE_URL),
      envKeys: ["OPENAI_COMPATIBLE_BASE_URL", "OPENAI_COMPATIBLE_API_KEY (optional)"],
    },
    {
      id: "local",
      label: "Local models (Ollama and friends)",
      kind: "openai-compatible",
      configured: Boolean(process.env.LOCAL_MODEL_BASE_URL),
      envKeys: ["LOCAL_MODEL_BASE_URL", "LOCAL_MODEL_API_KEY (optional)"],
    },
    { id: "groq", label: "Groq", kind: "registry", configured: Boolean(process.env.GROQ_API_KEY), envKeys: ["GROQ_API_KEY"] },
    { id: "mock", label: "Mock model", kind: "mock", configured: true, envKeys: [], note: "Scripted model; no external calls" },
  ];
}
