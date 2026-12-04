// Runs before every test file: point the app at a throwaway data dir so tests
// never touch real data, and keep the app firmly in mock mode.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.OPENCREWBOT_DATA_DIR = mkdtempSync(join(tmpdir(), "opencrewbot-test-"));
process.env.MOCK_MODE = "true";
for (const key of ["NEBIUS_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"]) {
  delete process.env[key];
}
