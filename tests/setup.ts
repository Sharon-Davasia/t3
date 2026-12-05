// Runs before every test file: point the app at a throwaway data dir so tests
// never touch real data, keep the app firmly in mock mode, and isolate host
// provider/integration credentials so test outcomes are deterministic.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.OPENCREWBOT_DATA_DIR = mkdtempSync(join(tmpdir(), "opencrewbot-test-"));
process.env.MOCK_MODE = "true";
for (const key of [
  "NEBIUS_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_COMPAT_BASE_URL",
  "OPENAI_COMPAT_API_KEY",
  "GROQ_API_KEY",
  "OLLAMA_BASE_URL",
  "TAVILY_API_KEY",
  "BROWSERBASE_API_KEY",
  "BROWSERBASE_PROJECT_ID",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NOTION_TOKEN",
  "NOTION_API_KEY",
  "NOTION_PAGE_ID",
  "SLACK_BOT_TOKEN",
  "COMPOSIO_API_KEY",
  "NEXORA_DENIED_TOOLS",
  "NEXORA_ALLOW_STDIO_MCP",
  "NEXORA_MCP_ALLOWED_DIRS",
]) {
  delete process.env[key];
}
