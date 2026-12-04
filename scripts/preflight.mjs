// Preflight: check everything a demo day needs. Never prints secret values.
// Usage: pnpm preflight   (starts nothing; expects the app NOT required for key checks)
import { readFileSync, existsSync } from "node:fs";

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`); };

// 1. .env keys exist (names only, never values)
const env = existsSync(".env") ? readFileSync(".env", "utf8") : "";
const key = (name) => { const m = env.match(new RegExp(`^${name}=(.+)$`, "m")); return m ? m[1].trim() : ""; };
for (const k of ["GOOGLE_GENERATIVE_AI_API_KEY", "NOTION_TOKEN", "NOTION_PAGE_ID", "GROQ_API_KEY", "GITHUB_TOKEN"]) {
  check(`env ${k}`, Boolean(key(k)), key(k) ? "present (value hidden)" : "missing");
}

// 2. One tiny live call per configured model provider
const gem = key("GOOGLE_GENERATIVE_AI_API_KEY");
if (gem) {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=5", { headers: { "x-goog-api-key": gem }, signal: AbortSignal.timeout(15000) });
    const d = await res.json();
    check("Gemini live", res.ok, res.ok ? `${d.models?.length ?? 0}+ models listed` : `HTTP ${res.status}`);
  } catch (e) { check("Gemini live", false, String(e).slice(0, 80)); }
}
const groq = key("GROQ_API_KEY");
if (groq) {
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${groq}` }, signal: AbortSignal.timeout(15000) });
    const d = await res.json();
    check("Groq live", res.ok, res.ok ? `${d.data?.length ?? 0} models listed` : `HTTP ${res.status}`);
  } catch (e) { check("Groq live", false, String(e).slice(0, 80)); }
}

// 3. Notion access (read the page)
const notion = key("NOTION_TOKEN"), page = key("NOTION_PAGE_ID");
if (notion && page) {
  try {
    const res = await fetch(`https://api.notion.com/v1/pages/${page}`, { headers: { Authorization: `Bearer ${notion}`, "Notion-Version": "2022-06-28" }, signal: AbortSignal.timeout(15000) });
    check("Notion read", res.ok, res.ok ? "page reachable" : `HTTP ${res.status} (share the page with the integration if 404)`);
  } catch (e) { check("Notion read", false, String(e).slice(0, 80)); }
} else check("Notion read", false, "NOTION_TOKEN/NOTION_PAGE_ID missing");

// 4. MCP tools (stdio server is spawned by the app; here we check the registered server via the DB is impractical — probe the app API if running)
try {
  const st = await fetch("http://127.0.0.1:3000/api/integrations", { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
  const mcp = st.mcpServers ?? [];
  check("App reachable on 3000", true, `mock=${st.keys ? "" : "?"}${mcp.length} MCP server(s) registered`);
} catch { check("App reachable on 3000", false, "start `pnpm dev` first for this check"); }

const failed = results.filter((r) => !r.ok).length;
console.log(`
${results.length - failed}/${results.length} PASS${failed ? ` — ${failed} FAIL` : ""}`);
process.exit(failed ? 1 : 0);
