# OpenCrewBot 2.0 — Autonomous AI Workforce

One instruction in, one deliverable out: a Chief of Staff plans the work, agents execute in parallel through rooms and a persistent task engine, sensitive actions wait for human approval, memory survives restarts — all built as an **extension** of the MIT-licensed [Studio1-OSS/OpenCrewBot](https://github.com/Studio1-OSS/OpenCrewBot) (kept: license, attribution, chat app, Mastra runtime).

## Setup

```sh
pnpm install          # Node 22.13+ (developed on 24), pnpm 11
cp .env.example .env  # every key is optional
pnpm dev              # http://127.0.0.1:3000
```

- **No keys?** The app runs in mock mode: bots reply with a scripted model, everything else (task engine, gate, memory, scheduler, web search, GitHub reads) is real. Mock output is labelled `MODE: MOCK-MODEL` everywhere.
- **With keys** in `.env` (never committed): `GOOGLE_GENERATIVE_AI_API_KEY` (verified primary) or `NEBIUS_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `OPENAI_COMPATIBLE_*` / `LOCAL_MODEL_BASE_URL` for Ollama, `TAVILY_API_KEY` (better search), `GITHUB_TOKEN`, `NOTION_TOKEN` + `NOTION_PAGE_ID`, `SLACK_BOT_TOKEN`, `COMPOSIO_API_KEY`, `BROWSERBASE_API_KEY`. `MOCK_MODE=true` forces the mock model even with keys. **Per-agent models live in config** (`agents/*.yaml` → `model.primary`/`fallback`), not in code — verified against Google's models endpoint 2026-11-28 with `google/gemini-3-flash-preview` (fallback `gemini-flash-lite-latest`).
- Tests: `pnpm test` (76 tests). Typecheck: `pnpm exec tsc --noEmit`. Lint: `pnpm lint`.

## Screenshots

| Task dashboard (plan + deliverable) | Approval centre | Memory manager | Integrations |
|---|---|---|---|
| ![Task dashboard](docs/screenshots/task-dashboard.png) | ![Approvals](docs/screenshots/approval-centre.png) | ![Memory](docs/screenshots/memory-manager.png) | ![Integrations](docs/screenshots/integrations.png) |

## Usage

- **Chat** (existing app): talk to a bot, or put bots in a room and @mention.
- **Work** (clipboard icon in the sidebar): Tasks (one instruction → live plan → deliverable, mid-run interruption, cancel), Approvals (approve/reject parked actions), Memory (edit shared Markdown), Team (create agents from one sentence), Skills, Schedules (pause/resume/run-now/history), Integrations (LIVE / NOT_CONFIGURED / MOCK badges), Models & cost, Audit log.
- Orchestration API: `POST /api/runs {instruction}`, `PATCH /api/runs {runId, instruction}` (interruption), `GET /api/runs/{id}`, approvals via `POST /api/approvals` / `POST /api/tasks`.
- Demos: `node scripts/run-demos.mjs` (D1–D7, saved under `/demos` with MODE/WEB headers). Failure-recovery evidence: `demos/failure-recovery.md`.

## Design decisions

1. **Extend, don't rewrite**: the chat app, Mastra `AgentController` runtime, SSE bus, connectors and UI components are reused unchanged; 2.0 adds orchestration around them (see `docs/FEATURE_AUDIT.md`).
2. **One permission gate** (`src/lib/server/permission-gate.ts`): `ask_first` / `controlled` / `full`, persisted approval queue, append-only audit log; rejected actions never execute (spy-tested).
3. **Config-driven**: agents are YAML specs in `/agents` (hot-loaded, editable), skills are `/skills/<name>/SKILL.md`, memory is plain Markdown under `data/` with provenance entries — zero source edits to add any of them.
4. **Provider-agnostic models** (`src/lib/server/model-router.ts`): per-agent primary + fallback chain, cost tracking per message/bot/run; nothing hard-codes a provider.
5. **Honest labels**: every demo file starts with `MODE:` (MOCK-MODEL/LIVE) and `WEB:` (REAL/SIMULATED); `docs/LIVE_VS_MOCK.md` is the registry.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Port 3000 busy | `taskkill //F //PID <pid>` (Windows) or kill the process listening on 3000 |
| First request slow | first compile + boot (seeds, agent sync, recovery); later requests are ms |
| Bots say they're a mock model | no model key in `.env` — that's honest, not a bug |
| `web_search` returns few results | keyless providers: DuckDuckGo (may throttle) → Wikipedia fallback; add `TAVILY_API_KEY` for better search |
| Agent spec skipped on boot | see console `[agent-factory] skipping …` — fix that YAML (quote values with `:`/`#`) |
| A run stuck in `running` | it re-drives automatically on restart, or `POST /api/runs {runId}` to re-drive manually |

**Submission:** see [SUBMISSION.md](SUBMISSION.md). Demo-day helpers: `pnpm preflight` (checks keys/live providers/Notion/MCP/port — never prints values), `pnpm demo:reset -- --confirm` (clears run history for a fresh recording, keeps agents/skills/memory/demos).

Full details: `docs/ARCHITECTURE.md`, `docs/LIMITATIONS.md`, `docs/TEST_EVIDENCE.md`, `docs/DEMO_GUIDE.md`, `docs/VIDEO_CHECKLIST.md`, `docs/LIVE_EVAL_RUNBOOK.md`.

MIT License — © 2026 Studio1HQ (original OpenCrewBot); 2.0 extensions by this fork's author.
