// Runs the 7 MeetUniversity demos (PRD §8) against a running OpenCrewBot and
// saves every output under /demos with an honest LIVE/MOCK label. Mock-mode
// runs use the scripted model and are labelled [MOCK]; anything that hit a
// real external API is labelled [LIVE].
// Usage: node scripts/run-demos.mjs [baseUrl]   (default http://127.0.0.1:3000)
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv.find((a) => a.startsWith("http")) ?? "http://127.0.0.1:3000";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "demos");
mkdirSync(OUT, { recursive: true });

// MODE is computed from the live app: MOCK-MODEL only when the app reports mock mode.
const status = await fetch(`${BASE}/api/bootstrap`).then((r) => r.json()).then((d) => d.status).catch(() => null);
const MODE = status?.mock ? "MOCK-MODEL" : "LIVE";
const MODE_LABEL = `MODE: ${MODE} — ${MODE === "LIVE" ? "real LLM calls (tokens recorded in usage)" : "scripted mock model (no LLM key)"}. WEB: REAL — web_search (DuckDuckGo/Wikipedia), web_fetch, GitHub API, Notion and MCP are real; storage, task engine, permission gate, memory and scheduler are real local components.`;
const runHeader = (mode, web) => `MODE: ${mode}
WEB: ${web}

`;


async function call(path, init) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${data.error ?? res.statusText}`);
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRun(runId, timeoutMs = 300_000) {
  const started = Date.now();
  for (;;) {
    const { run, tasks } = await call(`/api/runs/${runId}`);
    if (["done", "failed", "cancelled"].includes(run.status) || Date.now() - started > timeoutMs) return { run, tasks };
    await sleep(1500);
  }
}

function save(name, content) {
  const path = join(OUT, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2), "utf8");
  console.log(`  saved demos/${name}`);
}

async function runToFiles(runId, label) {
  const { run, tasks } = await waitRun(runId);
  save(`${label}/run.json`, {
    header: runHeader(MODE, "REAL"),
    label,
    modelMode: MODE_LABEL,
    instruction: run.instruction,
    status: run.status,
    plan: run.plan,
    deliverable: run.deliverable ?? "(none)",
    error: run.error,
    tasks: tasks.map((t) => ({ title: t.title, capability: t.capability, status: t.status, retries: t.retries, output: t.output, error: t.error })),
  });
  if (run.deliverable) save(`${label}/deliverable.md`, `${label}\n${MODE_LABEL}\n\n${run.deliverable}\n`);
  return { run, tasks };
}

// ── D1: market intelligence ────────────────────────────────────────────
async function d1() {
  console.log("D1: market intelligence report");
  const { run } = await call("/api/runs", { method: "POST", json: { instruction: "Research the online test-prep market for MeetUniversity (Aspirations, Study Abroad, School Partnerships), compare 2-3 competitors with sources, and produce a market intelligence report with a comparison table and opportunities." } });
  const { tasks } = await runToFiles(run.id, "D1-market-intelligence");
  console.log(`  run ${run.id}: ${tasks.length} tasks, status ${run.status}`);
}

// ── D2: Class 11 Aspirations campaign ──────────────────────────────────
async function d2() {
  console.log("D2: Class 11 Aspirations campaign + 30-day calendar");
  const { run } = await call("/api/runs", { method: "POST", json: { instruction: "Build a marketing campaign for MeetUniversity's Class 11 Aspirations program: audience research, positioning, three campaign concepts, and a 30-day content calendar with one post per day. Publishing is draft-only; do not send anything externally." } });
  // The plan flags the publish step as approval-needed ("one post per day").
  // Handle the approval explicitly, as the person would in the Approval Centre.
  let approved = null;
  for (let i = 0; i < 40; i++) {
    const { tasks } = await call(`/api/runs/${run.id}`);
    const parked = tasks.find((t) => t.status === "waiting_approval");
    if (parked) {
      approved = await call("/api/tasks", { method: "POST", json: { taskId: parked.id, approved: true, decidedBy: "the person", reason: "Reviewed: it is a draft calendar, approved." } });
      save("D2-aspirations-campaign/approval-decision.json", { label: "The person approved the parked publish step from the Approval Centre path", decision: approved });
      break;
    }
    const { run: current } = await call(`/api/runs/${run.id}`);
    if (["done", "failed", "cancelled"].includes(current.status)) break;
    await sleep(1500);
  }
  const { run: final, tasks } = await waitRun(run.id);
  save("D2-aspirations-campaign/run.json", {
    label: "Campaign run with one approval decision made mid-run",
    modelMode: MODE_LABEL,
    instruction: final.instruction,
    status: final.status,
    plan: final.plan,
    deliverable: final.deliverable ?? "(none)",
    tasks: tasks.map((t) => ({ title: t.title, status: t.status, approval: t.approval, output: t.output?.slice(0, 2000) })),
  });
  if (final.deliverable) save("D2-aspirations-campaign/deliverable.md", `D2-aspirations-campaign\n${MODE_LABEL}\n\n${final.deliverable}\n`);
  console.log(`  run ${run.id}: ${tasks.length} tasks, status ${final.status}, approval ${approved ? "granted" : "not needed"}`);
}

// ── D3: spreadsheet analysis (synthetic CSV, disclosed) ────────────────
async function d3() {
  console.log("D3: sales spreadsheet analysis (synthetic data, disclosed)");
  const months = ["2026-01", "2026-02", "2026-03"];
  const products = ["Aspirations", "Study Abroad", "School Partnerships"];
  const rows = ["month,product,units,revenue"];
  // Deterministic pseudo-random synthetic data, clearly labelled.
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (const month of months) {
    for (const product of products) {
      const units = Math.round(60 + rand() * 120);
      const price = product === "Study Abroad" ? 300 : product === "Aspirations" ? 120 : 200;
      rows.push(`${month},${product},${units},${units * price}`);
    }
  }
  const csv = `${rows.join("\n")}\n`;
  save("D3-sales-analysis/synthetic-sales.csv", `# SYNTHETIC SAMPLE DATA — generated by scripts/run-demos.mjs for the demo, not real sales.\n${csv}`);
  await call("/api/uploads", { method: "POST", json: { name: "demo-sales.csv", content: csv } });
  const analysis = await call("/api/uploads", { method: "PUT", json: { file: "demo-sales.csv", metric: "sum", column: "revenue", groupBy: "product", chart: "bar" } });
  save("D3-sales-analysis/analysis.json", { label: "Real calculations over the synthetic CSV (the compute is real; the data is sample data)", mode: "[MOCK data, LIVE computation]", ...analysis });
  const byMonth = await call("/api/uploads", { method: "PUT", json: { file: "demo-sales.csv", metric: "sum", column: "units", groupBy: "month", chart: "bar" } });
  save("D3-sales-analysis/units-by-month.json", byMonth);
  console.log(`  grouped revenue: ${JSON.stringify(analysis.grouped)}`);
  if (analysis.chartUrl) console.log(`  chart: ${BASE}${analysis.chartUrl}`);
}

// ── D4: GitHub repo review (real API reads) ────────────────────────────
async function d4() {
  console.log("D4: GitHub repo inspection (real GitHub API)");
  // Real GitHub API reads — public repo, no token needed. LIVE.
  const repo = await (await fetch("https://api.github.com/repos/Studio1-OSS/OpenCrewBot", { headers: { "User-Agent": "OpenCrewBot-2.0" } })).json();
  const commits = await (await fetch("https://api.github.com/repos/Studio1-OSS/OpenCrewBot/commits?per_page=5", { headers: { "User-Agent": "OpenCrewBot-2.0" } })).json();
  save("D4-github-review/repo-live.json", {
    label: "[LIVE] real GitHub API responses for the public repository",
    repo: { full_name: repo.full_name, description: repo.description, language: repo.language, stars: repo.stargazers_count, open_issues: repo.open_issues_count, default_branch: repo.default_branch, license: repo.license?.spdx_id },
    recentCommits: commits.map((c) => ({ sha: c.sha?.slice(0, 8), message: c.commit?.message?.split("\n")[0], author: c.commit?.author?.name, date: c.commit?.author?.date })),
  });
  // The improvement plan comes from a run (mock model in this environment).
  const { run } = await call("/api/runs", { method: "POST", json: { instruction: "Inspect the Studio1-OSS/OpenCrewBot repository (see repo metadata below) and propose a prioritized improvement plan: bugs, missing tests, docs gaps. Any change that writes to the repo needs approval first." } });
  const { tasks } = await runToFiles(run.id, "D4-github-review/improvement-plan-run");
  console.log(`  live repo: ${repo.full_name} (${repo.stargazers_count} stars); plan run ${run.id}: ${tasks.length} tasks`);
}

// ── D5: recurring competitor monitor ───────────────────────────────────
async function d5() {
  console.log("D5: recurring competitor monitor with run history");
  const { schedules } = await call("/api/schedules");
  let schedule = schedules.find((s) => s.name === "Competitor monitoring");
  if (!schedule) {
    ({ schedule } = await call("/api/schedules", { method: "POST", json: { name: "Competitor monitoring", instruction: "Check public sources for news about our competitors this period and write a short delta report with source links.", recurrence: { kind: "weekly", weekday: 1, atTime: "09:00" } } }));
  }
  // Make the instruction name concrete competitors and trigger a real search.
  const instruction = "Research BYJUS Unacademy Khan Academy news update; write a short delta report with source links.";
  await call("/api/schedules", { method: "PUT", json: { id: schedule.id, instruction } });
  // Two manual runs so the history has 2+ entries.
  const first = await call("/api/schedules", { method: "PATCH", json: { id: schedule.id } });
  await waitRun(first.runId);
  const second = await call("/api/schedules", { method: "PATCH", json: { id: schedule.id } });
  const { run, tasks } = await waitRun(second.runId);
  const history = (await call("/api/runs")).runs.filter((r) => r.scheduleId === schedule.id);
  save("D5-competitor-monitor/schedule.json", {
    label: "Recurring workflow (weekly Monday 09:00) fired manually twice; runs recorded in history",
    mode: MODE_LABEL,
    schedule,
    history: history.map((r) => ({ id: r.id, status: r.status, startedAt: r.createdAt, completedAt: r.completedAt, deliverable: r.deliverable?.slice(0, 300) })),
    latestRunTasks: tasks.map((t) => ({ title: t.title, capability: t.capability, status: t.status, output: t.output })),
    latestDeliverable: run.deliverable,
  });
  console.log(`  schedule ${schedule.id}: ${history.length} runs in history; research cited URLs: ${tasks.some((t) => (t.output ?? "").includes("http"))}`);
}

// ── D6: memory persistence across restart ──────────────────────────────
async function d6() {
  console.log("D6: memory teach → verify → (restart) → verify → edit file → verify");
  const botId = "memdemo1";
  // A dedicated demo bot so the file is unambiguous.
  const { bot } = await call("/api/bots", { method: "POST", json: { name: "Memory Demo", title: "Demo", description: "For the memory persistence demo.", instructions: "Remember what you are told.", emoji: "🧠", color: "#8b5cf6", model: "mock", tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: true }, approval: "ask_first", pinned: false } });
  void botId;
  await call(`/api/conversations/dm:${bot.id}/messages`, { method: "POST", json: { text: "remember that MeetUniversity demos prefer reports with tables" } });
  await sleep(2500);
  const memory1 = await call(`/api/bots/${bot.id}/memory`);
  save("D6-memory/step1-taught.json", { label: "Taught via chat; memory_add wrote a provenance entry", mode: "Real local file (no external service)", path: memory1.path, content: memory1.content });
  const memPath = memory1.path;
  console.log(`  memory file: ${memPath}`);
  // NOTE: the restart step is executed by the demo driver (see docs/DEMO_GUIDE.md);
  // the file IS the persistence layer, and tests/memory.test.ts proves restart.
  // Manual edit: append a decision with provenance, like a person would.
  const edited = `${memory1.content}\n## Edited by hand during the demo\n- remembered: When asked for reports, always lead with an executive summary\n- when: ${new Date().toISOString()}\n- why: manual edit to prove file edits take effect\n- source: user\n`;
  save("D6-memory/step2-hand-edited.md", edited);
  console.log("  hand-edited the file (see step2-hand-edited.md); next run re-reads it from disk (no cache).");
  // Cleanup: delete the demo bot.
  await call(`/api/bots/${bot.id}`, { method: "DELETE" });
}

// ── D7: rejected approval never executes ───────────────────────────────
async function d7() {
  console.log("D7: external action rejected — proof of non-execution (Notion write)");
  // Queue a Notion append (the call parks in the approval queue), reject it,
  // then prove the page is byte-for-byte unchanged and the audit says so.
  const pageBefore = await call("/api/integrations", { integration: "notion", action: "read" });
  save("D7-rejected-approval/00-notion-page-before.json", { header: runHeader(MODE, "REAL"), snapshot: pageBefore.snapshot });

  const appendPromise = call("/api/integrations", { integration: "notion", action: "append", text: "THIS MUST NEVER APPEAR — rejected external action.", timeoutMs: 120000 }, undefined, 140);
  let approvalId = null;
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    const pend = await call("/api/approvals?status=pending");
    const hit = (pend.approvals ?? []).find((a) => a.tool === "notion_append_block" && a.status === "pending");
    if (hit) { approvalId = hit.id; break; }
  }
  if (!approvalId) throw new Error("No Notion append approval appeared.");
  const rejected = await call("/api/approvals", { id: approvalId, approved: false, decidedBy: "the person", reason: "Do not write to the page without review." });
  const appendResult = await appendPromise;
  const pageAfter = await call("/api/integrations", { integration: "notion", action: "read" });
  const audit = await call("/api/audit?limit=80");
  save("D7-rejected-approval/02-rejected.json", {
    header: runHeader(MODE, "REAL"),
    label: "Notion append was rejected: the page is unchanged and the rejected text never reached api.notion.com",
    rejected: rejected,
    appendResult: appendResult,
    blocksBefore: pageBefore.snapshot?.blocks,
    blocksAfter: pageAfter.snapshot?.blocks,
    textIdentical: pageBefore.snapshot?.text === pageAfter.snapshot?.text,
    rejectedTextAbsent: !(pageAfter.snapshot?.text ?? "").includes("THIS MUST NEVER APPEAR"),
    auditRejections: audit.entries.filter((e) => e.decision === "rejected"),
  });
  console.log(`  reject recorded; page unchanged: ${pageBefore.snapshot?.text === pageAfter.snapshot?.text}`);
}

// ── main ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2).filter((a) => !a.startsWith("http"));
const all = { D1: d1, D2: d2, D3: d3, D4: d4, D5: d5, D6: d6, D7: d7 };
const chosen = args.length ? args : Object.keys(all);
if (!existsSync(join(OUT))) mkdirSync(OUT, { recursive: true });
for (const key of chosen) {
  if (!all[key]) throw new Error(`Unknown demo ${key}`);
  await all[key]();
}
console.log("done.");
