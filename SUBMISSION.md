# SUBMISSION.md — OpenCrewBot 2.0 (Edxso Assignment 3)

- **Repo:** https://github.com/code4wealth/OpenCrewBot (branch `main`, tag `baseline` at the fork point)
- **Video:** [docs/demo-video.mp4](docs/demo-video.mp4) — 10-minute screen recording (task dashboard, live plan, approvals + Notion reject, crash recovery, memory edit, integrations, schedule history). Recorded with `docs/VIDEO_CHECKLIST.md`.
- **Live URL:** not deployed; local run only (single-owner app, loopback-bound by design).

## Tested environment
- Windows 10.0.26300 (win32), Node v24.11.0, pnpm 11.21.0, Git 2.51.2
- Verified by a **clean-clone test**: fresh `git clone` → README steps only → boot, health, chat turn, 76/76 tests. No `.env` needed for mock mode.

## Setup (5 commands)
```sh
git clone https://github.com/code4wealth/OpenCrewBot.git && cd OpenCrewBot
pnpm install
cp .env.example .env          # every key optional; keys stay in .env (gitignored)
pnpm dev                      # http://127.0.0.1:3000 — mock mode without any key
pnpm test                     # 76 tests
```
Optional live keys (this submission ran LIVE): `GOOGLE_GENERATIVE_AI_API_KEY` (primary `google/gemini-3-flash-preview`), `NOTION_TOKEN` + `NOTION_PAGE_ID`, `GROQ_API_KEY` (fallback), `GITHUB_TOKEN`. Preflight: `pnpm preflight`. Demo reset: `pnpm demo:reset -- --confirm`.

## LIVE vs MOCK
See [docs/LIVE_VS_MOCK.md](docs/LIVE_VS_MOCK.md): **LIVE** — Gemini models, Chief-of-Staff planning, web search/fetch, GitHub, Notion, MCP (filesystem), task engine, scheduler, gate/audit, memory. **MOCK** — Gmail (no OAuth), the scripted mock model when no key is set; everything mock is labelled `MODE: MOCK-MODEL`.

## What was built (modules A–J, on top of the MIT original)
1. **A** Chief of Staff (`orchestrator.ts`): one instruction → LLM JSON plan (zod + repair-retry; heuristic only as mock fallback) → DAG → parallel tasks → interruption re-planning → one consolidated deliverable.
2. **B** Agent factory: natural language → YAML spec in `/agents` (name/role/persona/model/tools/skills/permissions/output), hot-loaded, 8 seeded.
3. **C** Rooms: typed collaboration messages, delegation depth/turn/budget limits, duplicate detection, escalation, parallel mode, 4 presets.
4. **D** Task engine: persistent tasks/runs in SQLite — IDs, deps, statuses, times, outputs, errors, approvals, retries+backoff, timeouts, cancel, startup recovery, history.
5. **E** Memory: per-agent/room/project/user/decisions/task-history Markdown with what/when/why/source provenance; UI read/edit; survives restart; re-read every run.
6. **F** Skills: 8 `SKILL.md` packs, keyword auto-selection injected per task; `analyze_data` (real CSV stats + SVG charts); MCP stdio client.
7. **G** Approvals: one PermissionGate, ask_first/controlled/full, per-tool allow-lists, persisted queue, append-only audit log; rejected actions provably never run.
8. **H** Integrations: 3 real (GitHub reads, Notion read/append-via-gate, MCP filesystem) + Composio/Tavily/Browserbase slots; Gmail honestly MOCK.
9. **I** Scheduler: interval/daily/weekly workflows, catch-up on boot, pause/resume, run-now, per-schedule history and failure reports.
10. **J** Multi-model: provider-agnostic router (Google/Groq/Nebius/Anthropic/OpenAI-compatible/local), per-agent config, live-tested fallback chain, token/cost tracking per message/bot/run.

## Evidence
`docs/TEST_EVIDENCE.md` (76 tests + real demo output), `/demos` (D1–D7 + failure recovery + integrations + unseen-business rehearsal, each headed `MODE:`/`WEB:`), `docs/DEMO_GUIDE.md` + `docs/VIDEO_CHECKLIST.md` (recording script), `docs/LIMITATIONS.md` (honest gaps).
