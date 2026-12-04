# FEATURE_AUDIT.md — original OpenCrewBot (baseline) vs 2.0

**Update 2026-11-28:** all "Components to extend or replace" below have since been built — J (model-router.ts), D (tasks.ts), G (permission-gate.ts), A (orchestrator.ts), B (agent-factory.ts + /agents), C (rooms.ts rewrite), E (memory.ts), F (skills.ts + /skills + analyze.ts), H (integrations.ts), I (scheduler.ts), Work UI (WorkView.tsx). Every "Partially implemented" gap is closed except where docs/LIMITATIONS.md notes missing credentials. The "Implemented (reusable)" list was reused untouched.

Audited against `PRD.md` modules A–J. Baseline commit: `4784e3a` ("Add MIT license"). Stack: **Next.js 16 (App Router, React 19, Tailwind 4, TypeScript) + Mastra harness + libsql (SQLite) + pnpm**. Total server source ≈ 3,000 lines; UI ≈ 3,000 lines.

Verified locally: `pnpm install` + `pnpm dev` on Windows (Node 24.11.0, pnpm 11.21.0), mock mode (no keys) — see TEST_EVIDENCE for the run log.

## Implemented (reusable as-is)

| Area | Evidence |
|---|---|
| Per-bot agent runtime (one Mastra `AgentController` per bot, one session per conversation, streaming, stop, queueing) | `src/lib/server/runtime.ts` |
| Bot CRUD + validation, handle uniqueness, seed (Scout/Quill/Atlas + Studio room) | `src/lib/server/service.ts` |
| Rooms with @mention routing, `@everyone`, Auto routing via Jev, lead fallback, bot→bot hand-off (max depth 2) | `src/lib/server/rooms.ts`, `src/lib/server/jev.ts` |
| Per-bot Markdown memory (`data/workspaces/<id>/MEMORY.md`), prompt injection each turn, `memory_add`/`memory_edit` tools, secret redaction, editable from UI | `src/lib/server/memory-files.ts`, `src/lib/server/tools.ts`, `src/app/api/bots/[id]/memory/route.ts` |
| Tool approvals for browser/MCP/Composio actions (Mastra permission categories; Allow once/Deny cards in chat) | `src/lib/server/runtime.ts` (`sessionFor`), `src/components/Message.tsx` |
| Tool category resolver (read/edit/mcp/execute/other) — a per-tool policy seam we can build the PermissionGate on | `src/lib/server/tools.ts` (`toolCategory`) |
| Web search/read/crawl (Tavily), Code mode in QuickJS sandbox, ask_user question cards | `src/lib/server/tools.ts`, `src/lib/server/mock-model.ts` |
| Cloud browser per bot (Browserbase, CDP, live view + takeover, release on reset) | `src/lib/server/browserbase.ts` |
| Composio connected apps (search catalog, OAuth connect, per-bot access, meta-tools) | `src/lib/server/composio.ts`, `src/lib/server/connectors.ts` |
| Remote MCP servers (add/test/list tools, per-bot access, token stored server-side) | `src/lib/server/mcp-servers.ts` |
| Model catalog (static + live Nebius Token Factory), per-bot model switch without restart, token + cost per reply | `src/lib/server/models.ts`, `runtime.ts` (`TurnFolder.finish`) |
| Mock model that exercises real tools/approvals with no keys | `src/lib/server/mock-model.ts` |
| SQLite persistence for bots/rooms/messages/settings + SSE event bus + API surface (`/api/*`) | `src/lib/server/db.ts`, `bus.ts`, `src/app/api/**` |
| Restart cleanup: interrupted turns marked stopped ("Interrupted by a server restart") | `service.ts` (`sweepInterrupted`) |
| Local-only security: loopback bind, host + cross-origin guards | `src/proxy.ts`, `package.json` (`-H 127.0.0.1`) |
| Chat UI: streaming markdown, tool steps, approvals, question cards, inspector, connections panel, memory tab | `src/components/**` |

## Partially implemented (gaps to close for the PRD)

1. **No Chief of Staff / orchestrator.** Rooms forward messages and hand off by @mention (depth 2), but nothing parses one instruction into a JSON plan, builds a DAG, runs tasks in parallel, retries, or consolidates into one deliverable. (PRD A, D)
2. **No persistent task engine.** Tasks don't exist as records — no statuses (`waiting_approval`, `timed_out`), no `depends_on`, no retries/backoff, no timeouts, no cancel of a whole run as a unit, no execution history table. Restart just marks streaming turns "stopped" instead of recovering work. (PRD D)
3. **Approvals are per-tool-call and in-chat only.** No central PermissionGate function that *every* external action passes through, no `ask_first`/`controlled`/`full` levels (only `ask`/`full`), no approval queue persisted across restart, no append-only audit log, no per-tool allow-lists/limits, no proof-of-rejection record. (PRD G)
4. **Model layer is Nebius-only.** Provider is hard-coded (`nebius/${model}` in `runtime.ts:105`); no OpenAI-compatible/Anthropic/local adapters, no fallback chain, no per-agent model *config file*, cost tracking only per chat message (not per task/run). (PRD J)
5. **No agent factory.** Bots are created via a UI form (`BotForms.tsx`); no natural-language → spec-file creation, no `/agents` config files, no hot-load from files. (PRD B)
6. **Rooms lack collaboration protocol.** No typed messages (delegate/question/share/challenge/verify_request/result as structured records), no max-turns/budget/duplicate-detection, no escalation, no resume after restart, no parallel member execution. (PRD C)
7. **Memory is per-bot only.** No room/project/user-level memory, no provenance (what/when/why/source) per entry, no decisions/task-history sections. (PRD E)
8. **No skills system.** No `/skills/<name>/SKILL.md` loader or dynamic skill selection; instructions live only in bot prompts. (PRD F)
9. **No scheduler.** No cron/interval workflows, run history, pause/resume, failure reports. (PRD I)
10. **No tests.** No test runner or test files in the repo. (PRD §5)
11. **UI is chat-first.** No task dashboard, approval centre, integration status manager, schedules page, execution history, memory manager beyond per-bot tab. (PRD §7)

## Simulated or mocked (baseline honesty)

- **Mock model** (`src/lib/server/mock-model.ts`): scripted LLM used whenever `NEBIUS_API_KEY` is missing; it calls *real* tools. Labels itself "mock model" in replies.
- **Staged screenshots** in README (`docs/screenshots/*`) are staged example content, disclosed as such.
- **Not mocked:** Tavily, Browserbase, Composio, MCP, Jev, Nebius — all real HTTP calls, gated by presence of keys.
- Baseline has **no MOCK_MODE env flag**; mock state is implied by `!NEBIUS_API_KEY` (`config.ts: isMock`).

## Architectural limitations

1. **In-process only:** runtime state (`sessions`, `folders`, `running`) is in `globalThis`; a multi-instance deployment can't work. Fine for the local single-owner goal.
2. **No auth:** loopback + origin guards only (`src/proxy.ts`); no user accounts.
3. **Mastra owns the agent loop:** tool approvals and suspensions are handled inside `AgentController`; a central gate must compose with this, not fight it.
4. **libsql local files:** single-writer SQLite; fine locally.
5. **Next.js dev hot reload:** server singletons are cached on `globalThis` deliberately (seen throughout `src/lib/server/*`).
6. **Windows:** repo developed on macOS/Linux; Windows path handling looks fine (uses `node:path` throughout) but unverified before our audit run.

## Components to extend or replace (module plan)

| PRD module | Plan | Anchor files |
|---|---|---|
| J Model layer | Add provider-agnostic router (`openai-compatible`, `anthropic`, `google`, `local`, `mock`), per-agent model config + fallback chain, task/run cost rollup. Keep Nebius as one OpenAI-compatible provider. | `models.ts`, `runtime.ts`, `mock-model.ts` |
| D Task engine | New `src/lib/server/tasks.ts` + `tasks` table: full task records, DAG executor (parallel), retries/backoff, timeouts, cancel, startup recovery, history. | `db.ts`, new `tasks.ts` |
| G Permission gate | New `src/lib/server/permission-gate.ts`: single `check(action) → allow|ask|deny` used by all tools; levels `ask_first/controlled/full`; persisted approval queue; append-only audit log (table + JSONL file). | `tools.ts`, `runtime.ts`, `db.ts` |
| A Chief of Staff | New `src/lib/server/orchestrator.ts`: LLM → JSON plan (zod-validated, repair retry) → DAG → task engine → consolidation; interruption endpoint re-plans remaining tasks. | new + `rooms.ts`, `runtime.ts` |
| B Agent factory | New `src/lib/server/agent-factory.ts` + `/agents/*.yaml` specs (hot-reloaded); NL → spec via LLM with schema; seed 8+ agents. | new + `service.ts` |
| C Rooms | Extend `rooms.ts`: typed messages, max turns/depth/budget, duplicate detection, escalation, resume. | `rooms.ts` |
| E Memory | Extend `memory-files.ts` → memory service with agent/room/project/user scopes + provenance blocks; UI read/edit API. | `memory-files.ts`, API routes |
| F Skills | New `src/lib/server/skills.ts` + `/skills/<name>/SKILL.md` (8 skills), auto-selection injected into prompts. | new + `prompt.ts` |
| H Integrations | Real: GitHub (PAT, REST), Notion or Slack (token), MCP (already real). Integration manager status API + UI. | `connectors.ts`, new `integrations.ts` |
| I Scheduler | New `src/lib/server/scheduler.ts` + table; interval checks on boot + in-process timer; history; pause/resume; failure reports. | new |
| UI | Add pages/panels reusing `src/components/ui.tsx` patterns. | `src/components/**` |

## What we deliberately reuse

Everything: Mastra controllers, the SSE bus, db layer, tool builder, memory files, connectors, UI components. 2.0 adds orchestration, persistence of work, a central gate, config-driven agents/skills, and wider model support **on top** — no rewrite, no rebrand.
