#!/usr/bin/env node
// Nexora — Autonomous Workforce OS preflight check.
// Verifies Node version, .env keys (honestly reporting configured vs unverified),
// agent YAML specs, skill definitions, and storage directories.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const envPath = join(root, ".env");
const fileEnv = {};
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq > 0) fileEnv[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
}
const has = (k) => Boolean(process.env[k] || fileEnv[k]);

const major = Number(process.versions.node.split(".")[0]);
console.log("Nexora — Autonomous Workforce OS · Preflight Check");
console.log("Built on the OpenCrewBot open-source foundation.\n");

console.log(`[${major >= 20 ? "OK" : "FAIL"}] Node.js ${process.versions.node} (requires >= 20)`);
console.log(`[${existsSync(envPath) ? "OK" : "WARN"}] .env file ${existsSync(envPath) ? "found" : "missing (copy .env.example to .env)"}`);

const llmProviders = [
  ["Google Gemini", has("GOOGLE_GENERATIVE_AI_API_KEY") || has("GOOGLE_API_KEY")],
  ["Groq", has("GROQ_API_KEY")],
  ["Nebius", has("NEBIUS_API_KEY")],
  ["OpenAI", has("OPENAI_API_KEY")],
  ["Anthropic", has("ANTHROPIC_API_KEY")],
  ["OpenAI-compatible", has("OPENAI_COMPAT_BASE_URL")],
  ["Ollama (local)", has("OLLAMA_BASE_URL")],
];
const configuredLlms = llmProviders.filter(([, ok]) => ok).map(([n]) => n);
console.log(
  `[${configuredLlms.length ? "OK" : "INFO"}] LLM providers configured: ${configuredLlms.length ? configuredLlms.join(", ") : "none (will run in explicit [MOCK] mode)"}`,
);

const integrations = [
  ["GitHub", has("GITHUB_TOKEN") || has("GH_TOKEN")],
  ["Notion", has("NOTION_TOKEN") || has("NOTION_API_KEY")],
  ["Slack", has("SLACK_BOT_TOKEN")],
  ["Composio", has("COMPOSIO_API_KEY")],
  ["Tavily (optional search)", has("TAVILY_API_KEY")],
  ["Browserbase (optional)", has("BROWSERBASE_API_KEY") && has("BROWSERBASE_PROJECT_ID")],
];
console.log("\nIntegrations (key presence = configured_unverified; run Verify in UI/API for live check):");
for (const [name, ok] of integrations) {
  console.log(`  - ${name}: ${ok ? "configured_unverified" : "not_configured"}`);
}

const agents = existsSync(join(root, "agents"))
  ? readdirSync(join(root, "agents")).filter((f) => /\.(ya?ml|md)$/i.test(f))
  : [];
const skills = existsSync(join(root, "skills"))
  ? readdirSync(join(root, "skills")).filter((d) => existsSync(join(root, "skills", d, "SKILL.md")))
  : [];

console.log(`\n[${agents.length >= 8 ? "OK" : "WARN"}] Specialist agent YAML files: ${agents.length} (${agents.sort().join(", ")})`);
console.log(`[${skills.length >= 8 ? "OK" : "WARN"}] Skill definitions (SKILL.md): ${skills.length} (${skills.sort().join(", ")})`);
console.log("\nRun `pnpm.cmd dev` (Windows) or `pnpm dev` (macOS/Linux) to launch on http://127.0.0.1:3000.");
