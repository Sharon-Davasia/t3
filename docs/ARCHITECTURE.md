# ARCHITECTURE.md — OpenCrewBot 2.0

## Diagram

```
                    ┌────────────────────────── UI (Next.js, React) ──────────────────────────┐
                    │  Chat (bots, rooms, approvals, inspector)   Work (tasks, approvals,     │
                    │  memory, team, skills, schedules,         │
                    │  integrations, models&cost, audit)        │
                    └───────────────┬──────────────────────────────┬──────────────────────────┘
                                    │ REST + SSE (/api/events)     │
                    ┌───────────────▼──────────────────────────────▼──────────────────────────┐
                    │                        API routes (/api/*)                              │
                    └──────┬───────────────────┬──────────────────────┬────────────────────────┘
                           │                   │                      │
              ┌────────────▼───────┐  ┌────────▼────────┐   ┌─────────▼──────────┐
              │ Chat service       │  │ Chief of Staff  │   │ Scheduler (I)      │
              │ service.ts         │  │ orchestrator.ts │   │ cron-ish, catch-up │
              │ (bots, rooms, msgs)│  │ plan→validate→  │   └─────────┬──────────┘
              └────────┬───────────┘  │ DAG→deliverable │             │ fires startRun
                       │              └────────┬────────┘             │
                       │                ┌──────▼───────────────┐       │
   ┌──────────────┐    │                │ Task engine (D)      │       │
   │ Rooms (C)    │────┤                │ tasks.ts: DAG driver │       │
   │ typed msgs,  │    │                │ parallel, retries,   │       │
   │ loop limits  │    │                │ timeouts, cancel,    │◄──────┘
   └──────┬───────┘    │                │ approval parking,    │
          │            │                │ startup recovery     │
          ▼            ▼                └──────┬───────────────┘
   ┌──────────────────────────────────────────┐ │
   │ Agent runtime (reused Mastra controllers)│ │  1 task = 1 agent turn (run:<id> conv)
   │ runtime.ts + mock-model.ts               │ │
   └──────┬───────────────────────┬───────────┘ │
          │                       │             │
   ┌──────▼───────┐   ┌───────────▼─────────────▼───────────┐
   │ Skills (F)   │   │ Permission gate (G)                  │
   │ /skills/*    │   │ ask_first/controlled/full, allow-    │
   │ SKILL.md     │   │ lists, persisted queue, audit log    │
   └──────────────┘   └──────┬───────────────────────────────┘
   ┌──────────────┐          │
   │ Memory (E)   │          ▼
   │ agent/room/  │   ┌──────────────────────────────────────────┐
   │ project/user │   │ Tools: Tavily or keyless web (F, H)      │
   │ decisions/   │   │ analyze_data (CSV+SVG), GitHub/Notion/   │
   │ task-history │   │ Slack REST, MCP client, Composio apps    │
   └──────────────┘   └──────────────────────────────────────────┘
   ┌──────────────────────────────────────────────────────────────┐
   │ Model router (J): registry providers or OpenAI-compatible    │
   │ config (local/Ollama), per-agent fallback chain, usage_events│
   │ MockProvider when no key                                     │
   └──────────────────────────────────────────────────────────────┘
   Storage: SQLite (libsql) data/opencrewbot.db — bots, rooms, messages,
   runs, tasks, approvals, schedules, audit_log, usage_events; Markdown
   data/workspaces/<bot>/MEMORY.md + data/memory/*.md + /agents/*.yaml.
```

## Module map (PRD A–J → files)

| PRD | File(s) | Notes |
|---|---|---|
| A Chief of Staff | `src/lib/server/orchestrator.ts` | zod-validated plan (+repair retry), heuristic `[MOCK]` planner without keys, DAG via task engine, interruption re-plans from completed outputs, consolidation = deliverable |
| B Agent factory | `agent-factory.ts`, `/agents/*.yaml` | parse/serialize/hot-load; NL→spec via model or deterministic heuristic |
| C Rooms | `rooms.ts` | typed collab messages, maxDepth/maxTurns/budget, duplicate detection, escalation notice, parallel mode, preset rooms seeded |
| D Task engine | `tasks.ts`, db `runs`/`tasks` | statuses incl. `waiting_approval`/`timed_out`, retries w/ backoff, timeouts, cancel, recovery |
| E Memory | `memory.ts`, `memory-files.ts`, `/api/memory` | scopes user/project/decisions/task-history + per-bot + per-room, provenance entries, re-read every run |
| F Skills | `skills.ts`, `/skills/*/SKILL.md`, `analyze.ts` | 8 skills, keyword auto-selection, real CSV stats + SVG charts |
| G Gate | `permission-gate.ts`, db `approvals`/`audit_log` | 3 levels, allow-lists, persisted queue, append-only audit |
| H Integrations | `integrations.ts`, `connectors.ts`, `mcp-servers.ts`, `composio.ts` | GitHub/Notion/Slack REST tools + MCP + Composio; status registry |
| I Scheduler | `scheduler.ts`, db `schedules` | interval/daily/weekly, catch-up on boot, pause/resume, run-now, history via `runs.scheduleId` |
| J Models | `model-router.ts`, `models.ts` | registry providers + OpenAI-compatible config, fallback chains, usage_events rollups |
| UI | `src/components/WorkView.tsx` + existing chat | plain-language pages; polls + SSE |

## Flow: one instruction

1. `POST /api/runs` → planner (model or heuristic) → `Plan` → `validatePlan` (cycles, unknown deps, agent mapping) → `createRun` + `addTasks` (plan keys → real ids).
2. `driveRun`: parallel batches (≤4), `needs_approval` tasks park in `waiting_approval` (Approval Centre decides), failures retry with backoff, each task = one agent turn in the `run:<id>` conversation.
3. Consolidation task merges outputs → `run.deliverable`, task-history memory entry.
4. Interruption (`PATCH /api/runs`): cancel remaining → re-plan from completed outputs + new instruction → re-drive.
5. Restart: `sweepInterrupted` (chat), `recoverTasks` (running→pending), `resumeInterruptedRuns` (background), approval queue intact.
