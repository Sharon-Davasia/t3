# Nexora — System Architecture (`Modules A–J`)

> Built on the [OpenCrewBot](https://github.com/Studio1-OSS/OpenCrewBot) open-source foundation (MIT License, Copyright © 2026 Studio1HQ).

## 1. Architectural Principles

1. **Preserve the upstream foundation** — Single Next.js 16 App Router application with Mastra runtime, embedded libSQL/SQLite (`data/opencrewbot.db`), declarative YAML agent specs (`agents/`), Markdown memory & skill files (`data/memory/`, `skills/`), and SSE live updates (`/api/events`). No external database server, message broker, or parallel backend was introduced.
2. **Fail-closed governance boundary** — Every sensitive or external tool routes through a single server-side gate (`src/lib/server/permission-gate.ts`) with explicit tool metadata, global deny-list, SHA-256 `argsHash` binding, and single-use compare-and-swap (CAS) approval transitions.
3. **Radical operational honesty** — Live vs heuristic vs mock planning, unverified vs connected integrations (7 states), verified vs `null` pricing, and complete vs partial vs failed vs cancelled runs are modeled as first-class data fields — never hidden or fabricated.
4. **Crash & interruption resilience** — Durable SQLite tables back DAG runs/tasks, room collaboration queues, schedule occurrence ledgers, idempotency keys, and integration verification checks.

## 2. Three-Layer Provenance Architecture Map

| Subsystem | Layer 1 (`Studio1-OSS/OpenCrewBot`) | Layer 2 (Snapshot `07c1456`) | Layer 3 (This Sprint) |
| --- | --- | --- | --- |
| App Shell & SSE | Next.js App Router, `bus.ts`, `/api/events`, DM/room chat | Initial `WorkView.tsx` dark tabs | Full **Nexora** light OS theme, dark `#101522` rail, live SSE version counters, **Execution Canvas** SVG DAG (`ExecutionCanvas.tsx`, `WorkPanels.tsx`) |
| Storage (`db.ts`) | `bots`, `rooms`, `messages`, `settings`, `conversations` | Added `runs`, `tasks`, `pending_approvals`, `audit_log`, `schedules`, `usage_events` | **Schema v7**: added `room_queues`, `schedule_occurrences`, `integration_checks`, `idempotency_keys`, CAS state helpers, and fixed standalone WAL `PRAGMA` outside `db.batch` transaction |
| Orchestrator (`orchestrator.ts`) | None | Basic goal decomposition | Strict Zod plan schema, Kahn cycle check, capability routing + missing-agent proposals, honest `live_llm`/`heuristic`/`mixed` modes, `interruptRun` revision log excluding superseded tasks, 4-format export (`md`/`json`/`csv`/`slides`) |
| Agent Factory (`agent-factory.ts`) | Bot UI CRUD only | YAML file loader | Zod validation, NL preview-before-save, safe filename guard, `controlled` NL ceiling rejecting `full` escalation, added `competitive-intelligence.yaml`, archived coffee bots |
| Rooms (`rooms.ts`) | Basic `@mention` replies | Multi-bot room replies | 6 structured collab types (`delegate`, `question`, `share`, `challenge`, `verify_request`, `result`), `parentMessageId` + hop depth, durable `room_queues` restart recovery, duplicate & loop guardrails, 4 preset rooms (`SEED_VERSION = "3"`) |
| Task Engine (`tasks.ts`) | None | Sequential/basic parallel runner | True `AbortSignal` propagation, attempt generation tokens rejecting late results (`commitAttemptResult`), timestamp concurrency overlap proofs, idempotency keys, retry taxonomy, **ambiguous external-action reconciliation** |
| Memory (`memory-files.ts`, `memory.ts`) | Per-bot `MEMORY.md` | Shared scopes | Atomic temp+rename writes (`0o600`), path confinement, 256 KB cap, secret redaction (`«redacted N chars»`), provenance metadata, untrusted-input framing, **SHA-256 OCC conflict rejection (HTTP 409)** |
| Skills & Analytics (`skills.ts`, `analyze.ts`, `web-fetch.ts`) | None | 8 `SKILL.md` files, basic CSV chart | Enriched `SKILL.md` readiness checks, SSRF IP/DNS guard in `web-fetch.ts`, CSV/TSV/XLSX (`zlib`) parser, `#` comment skip, missing-value audit, divide-by-zero guards, funnel conversions & unit economics, Nexora SVG charts w/ exact `<title>` tooltips |
| Security Gate (`permission-gate.ts`) | Simple chat tool prompt | Regex name matching | Explicit `ToolMetadata` map (`classifyTool`), fail-closed unknown tools, `NEXORA_DENIED_TOOLS` overriding `full`, unified `PendingApproval` w/ SHA-256 `argsHash`, atomic consume-once, post-execution audit outcome logging |
| Integrations & MCP (`integrations.ts`, `mcp-servers.ts`) | HTTP MCP + Composio | Env-presence `"LIVE"` badges | **7 honest verification states**, `lastCheckedAt`/`lastVerifiedAt`, GitHub `/rate_limit` probe + repo inspection, Notion `NOTION_TOKEN`, opt-in bounded **stdio MCP** filesystem server restricted to `NEXORA_MCP_ALLOWED_DIRS` |
| Scheduler (`scheduler.ts`) | None | Marked success at trigger start | Atomic `schedule_occurrences` deduplication, missed-run & overlap policies, synchronized **terminal run lifecycle**, UTC ISO-8601 computation |
| Model Router (`model-router.ts`, `models.ts`) | Nebius Token Factory | Multi-provider catalog (`$0` defaults) | 8 provider adapters, primary + fallback chains, task routing, capability preflight probes, token/request/cost budgets, **zero silent live→mock fallback**, explicit `null` unverified pricing |

## 3. Server-Side Execution & Permission Flow

```text
Tool Invocation (Chat / Room / DAG Task / Integration API / Scheduled Run)
   │
   ▼
classifyTool(toolName) ──► Unknown tool? ──► FAIL CLOSED (require ask_first + deny auto)
   │
   ▼
Global Deny-List (NEXORA_DENIED_TOOLS) ──► Match? ──► HARD BLOCK (even for permission_level: full)
   │
   ▼
Compute argsHash = SHA-256(canonicalJson(args))
   │
   ▼
Policy check (agent.permission_level vs tool.requiredPermission)
   ├── Allowed directly ──────────────────────► Execute tool ──► Audit ACTUAL outcome
   └── Requires human approval
         │
         ▼
       Insert PendingApproval (CAS status='pending', bound to agent, tool, argsHash, runId, taskId, attemptId)
         │  (broadcast SSE 'approvals-changed')
         ▼
       Wait for operator decision via /api/approvals OR inline chat/canvas button
         ├── Rejected / Timed out / Aborted ──► Audit 'rejected'/'expired' (0 executions!)
         └── Approved ──► CAS consume-once ('approved' → 'consumed') verifying argsHash matches
                            │
                            ▼
                          Pre-execution AbortSignal check
                            │
                            ▼
                          Execute external action ──► Record idempotencyKey + Audit ACTUAL outcome
                            │ (if aborted mid-flight after dispatch)
                            ▼
                          Mark status='ambiguous' for explicit operator reconciliation
```

## 4. SQLite Schema v7 (`src/lib/server/db.ts`)

Connection initialization executes standalone pragmas **outside** any transaction before running DDL batches (preventing `SQLITE_ERROR: cannot change into wal mode from within a transaction` on file-backed libSQL connections):

```sql
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
```

Core v7 hardening tables:
- `room_queues(id, room_id, conversation_id, payload, status, created_at, updated_at)` — durable room handoff queue for crash-safe resumption.
- `schedule_occurrences(occurrence_key PRIMARY KEY, schedule_id, scheduled_for, run_id, status, created_at, updated_at)` — prevents duplicate/overlapping timed runs.
- `integration_checks(id PRIMARY KEY, verification_state, detail, latency_ms, checked_at, verified_at)` — persists real probe results across reloads.
- `idempotency_keys(key PRIMARY KEY, task_id, tool, args_hash, state, outcome, updated_at)` — tracks dispatched external actions and surfaces ambiguous states for operator reconciliation.

## 5. SSE Reactivity Architecture

`src/lib/server/bus.ts` pushes typed `ServerEvent` payloads over `GET /api/events` (`text/event-stream`).  
`src/lib/client/store.ts` increments fine-grained monotonic revision counters (`runsVersion`, `approvalsVersion`, `schedulesVersion`, `integrationsVersion`, `connectionsVersion`, `memoryVersion`), allowing `ExecutionCanvas`, `Sidebar` (live pending-approval badge), `WorkView`, and `WorkPanels` to re-fetch only affected slices without full-page reloads or heavy polling loops.

## 6. Execution Canvas DAG Layout Algorithm

`src/components/ExecutionCanvas.tsx` computes a deterministic topological layout on the client:
1. Assigns every `TaskRecord` to its wave column `wave(t) = max(wave(dep) + 1)` (with cycle-safe visited guard).
2. Positions wave columns horizontally with vertical stacking inside each parallel wave.
3. Renders smooth cubic Bézier dependency edges (`path d="M ... C ..."`) colored by active/done/superseded state.
4. Supports zoom/fit, click-to-inspect side drawer (inline Approve/Reject, Cancel, Ambiguous Write Reconciliation, full output, attempt/error diagnostics), AND a 1-click accessible **Table Fallback** view.
