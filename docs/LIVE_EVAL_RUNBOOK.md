# Evaluator Live Runbook (Windows PowerShell & macOS/Linux)

Run every verification step locally in under 10 minutes.

## 1. Fresh Install & Automated Gate (Windows PowerShell)

```powershell
git clone https://github.com/Sharon-Davasia/t3.git
cd t3
git checkout arena/f6f81d40-t3

corepack enable
corepack prepare pnpm@11.21.0 --activate
pnpm.cmd install --frozen-lockfile

Copy-Item .env.example .env
# Optional: edit .env to add 1 LLM API key (e.g., GOOGLE_GENERATIVE_AI_API_KEY or GROQ_API_KEY),
# GITHUB_TOKEN (read-only), and a DISPOSABLE NOTION_TOKEN + NOTION_PAGE_ID.

node scripts/preflight.mjs
pnpm.cmd exec next typegen
pnpm.cmd exec tsc --noEmit
pnpm.cmd run lint
pnpm.cmd test
pnpm.cmd build
```

*(macOS/Linux: substitute `pnpm` for `pnpm.cmd` and `cp` for `Copy-Item`.)*

## 2. Launch Server

```powershell
# Optional fast timer for Demo D5 verification:
$env:SCHEDULER_POLL_MS = "2000"
pnpm.cmd start
```

Open **`http://127.0.0.1:3000`**.

## 3. Quick Evaluator Smoke Checks (PowerShell)

```powershell
# 1. Host guard rejects unallowlisted Host header with HTTP 403
curl.exe -s -o NUL -w "evil=%{http_code}\n" -H "Host: evil.example.com" http://127.0.0.1:3000/api/bootstrap
curl.exe -s -o NUL -w "local=%{http_code}\n" http://127.0.0.1:3000/api/bootstrap

# 2. Check roster (9 specialists) & rooms (4 presets)
Invoke-RestMethod http://127.0.0.1:3000/api/bootstrap | Select-Object @{n='bots';e={$_.bots.Count}}, @{n='rooms';e={$_.rooms.Count}}, @{n='mock';e={$_.status.mock}}

# 3. Verify live GitHub integration (starts configured_unverified -> transitions connected_verified)
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/integrations -ContentType 'application/json' -Body '{"integration":"github","action":"verify"}'
```

## 4. Interactive Walkthrough Checklist
1. **Command Home** → Launch D1 (or unseen-business D8) goal → note honest mode chip (`live_llm` vs `[MOCK]`).
2. **Execution Canvas** → Inspect SVG DAG waves, click a task card, toggle **Table** fallback, test **Revise Run Mid-Flight**, export `.md` / `.json` / `.csv` / `Slides`.
3. **Skills & Data Lab** → Upload `demos/nexora-2026-12-05/D3-synthetic-funnel/meetuniversity-synthetic-funnel.csv` → confirm `₹26,760,000` revenue, `6,311` leads, `1` missing cell, synthetic dataset badge, and 3 SVG charts.
4. **Specialist Agents** → Open NL builder → preview an agent requesting `"full access"` → confirm permission ceiling + reject tampered `permission_level: full`.
5. **Memory Workspace** → Edit `user.md`, add INR preference, paste dummy `ghp_...` string → observe automatic `«redacted N chars»` replacement; open two tabs to observe `409 Conflict` OCC protection.
6. **Integrations & Approval Centre** → Trigger Notion **Append Block** on a disposable page ID → switch to **Approval Centre** (observe live red badge in sidebar + SHA-256 `argsHash`) → click **Reject** → inspect **Audit & Policy** proving `0` remote mutations.
7. **Schedules** → Create an interval schedule (`0.08` min when `SCHEDULER_POLL_MS=2000`) → observe automatic clock-triggered entry in **Occurrence Ledger** reaching `completed` → pause it.
8. **Models & Telemetry** → Click **Preflight** on configured providers; verify unpriced models display **`Unverified`** (never `$0.00`).

## 5. Genuine GitHub Fork Transfer (Before Final Submission)

```powershell
gh repo fork Studio1-OSS/OpenCrewBot --clone=false
git remote add fork https://github.com/<your-username>/OpenCrewBot.git
git fetch fork
git push fork arena/f6f81d40-t3:nexora-workforce-os
```
