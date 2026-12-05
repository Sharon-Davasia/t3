# Feature Audit, 3-Layer Provenance & 14-Item Acceptance Matrix

## 1. Three-Layer Diff Summary

| File / Area | Origin Layer | What Changed in Layer 3 (This Sprint) |
| --- | --- | --- |
| `LICENSE` | Layer 1 (Studio1HQ) | **Untouched** — original MIT notice preserved |
| `src/lib/server/{bus,connectors,config,jev,browserbase,composio}.ts` | Layer 1 | Preserved cleanly; minimal/no modification |
| `src/lib/server/db.ts` | Layer 1 → Layer 2 | Upgraded to **schema v7** (`room_queues`, `schedule_occurrences`, `integration_checks`, `idempotency_keys`), CAS approval/task helpers, enriched `AuditEntry`, fixed standalone `PRAGMA journal_mode = WAL` before `db.batch()` |
| `src/lib/server/permission-gate.ts` | Layer 2 | Replaced regex matching with explicit `ToolMetadata` registry, fail-closed unknown tools, global deny-list overriding `full`, SHA-256 `argsHash` binding, single-use consumption, post-execution audit logging |
| `src/lib/server/tasks.ts` | Layer 2 | Added real `AbortSignal` timeout/cancellation, attempt generation tokens (`commitAttemptResult`), concurrency overlap timestamp proofs, retry classification, idempotency keys, ambiguous external-write reconciliation |
| `src/lib/server/orchestrator.ts` | Layer 2 | Added Zod plan schema validation, cycle/duplicate/unknown-agent checks, capability routing + missing-agent proposals, honest `live_llm`/`heuristic`/`mixed` planning modes, `interruptRun` excluding superseded tasks, 4-format export (`md`/`json`/`csv`/`slides`) |
| `src/lib/server/agent-factory.ts` | Layer 2 | Added NL preview-before-save, Zod YAML validation, safe filenames, unique handles, `controlled` NL ceiling rejecting `full` escalation |
| `src/lib/server/rooms.ts` | Layer 1 → Layer 2 | Added 6 structured collaboration types with parent-child links & hop depth, durable `room_queues` recovery without duplicating completed turns, duplicate/loop guardrails |
| `src/lib/server/memory-files.ts`, `memory.ts` | Layer 1 → Layer 2 | Added atomic `0o600` temp+rename writes, path confinement, 256 KB limit, secret redaction (`«redacted N chars»`), provenance, untrusted-input framing, SHA-256 OCC (HTTP 409) |
| `src/lib/server/analyze.ts`, `web-fetch.ts`, `skills.ts` | Layer 2 | Added XLSX (`zlib`) support, `#` comment skipping, synthetic flagging, missing-value audit, divide-by-zero guards, `FunnelMetrics`, Nexora SVG charts w/ `<title>` tooltips, SSRF IP guard, tool-readiness inspection |
| `src/lib/server/integrations.ts`, `mcp-servers.ts` | Layer 1 → Layer 2 | Added 7 honest verification states, GitHub `/rate_limit` probe + repo inspection, `NOTION_TOKEN`, bounded local **stdio MCP** restricted to `NEXORA_MCP_ALLOWED_DIRS` |
| `src/lib/server/scheduler.ts` | Layer 2 | Added atomic `schedule_occurrences` ledger, overlap & missed-run policies, terminal lifecycle synchronization |
| `src/lib/server/model-router.ts`, `models.ts` | Layer 1 → Layer 2 | Added 8 provider adapters, task-based routing, fallback chains, preflight probes, token/request/cost budgets, blocked silent live→mock fallback, explicit `null` unverified pricing |
| `src/proxy.ts` | Layer 1 | Preserved strict localhost default; added explicit `*.domain` wildcard suffix support **only** when configured via `OPENCREWBOT_ALLOWED_HOSTS` |
| `agents/competitive-intelligence.yaml` | **Layer 3 (New)** | 9th specialist agent dedicated to competitor pricing, features & positioning |
| `archive/inherited-agents/{bean,cup,roast}.yaml` | Layer 1 | Archived cleanly out of active roster |
| `src/app/{icon.svg,layout.tsx,globals.css}` | Layer 1 → **Layer 3 Redesign** | Custom Nexora geometric SVG favicon, offline-safe typography, Nexora palette (`#F5F6FA`, `#FFFFFF`, `#101522`, `#697386`, `#E0E4EC`, `#5269AC`, `#ACBFFF`), `prefers-reduced-motion` |
| `src/components/ExecutionCanvas.tsx`, `WorkPanels.tsx` | **Layer 3 (New)** | Interactive topological SVG DAG canvas + table fallback + Inspector + 5 governance/tool panels |
| `src/components/{Sidebar,WorkView,OpenCrewBotApp,ui,SettingsPanel,Message,ChatView,Inspector,BotForms,RoomForms,ModelPicker}.tsx` | Layer 1 → **Layer 3 Redesign** | Unified Nexora light theme, dark `#101522` rail, live SSE approval counter, 6 collab badges in room messages |
| `tests/nexora-hardening.test.ts` | **Layer 3 (New)** | 16 targeted hardening tests covering OCC, redaction, deny-list, `argsHash`, abort/late-result, reconciliation, XLSX, scheduler occurrences, model fallback & `null` pricing |

## 2. PDF 14-Item Acceptance Matrix

| # | Requirement (EDXSO Assignment 3 PDF) | Code Complete? | Verified? | Evidence Pointer | Notes / Gap |
| --- | --- | --- | --- | --- | --- |
| 1 | Built on a genuine fork of `Studio1-OSS/OpenCrewBot` | N/A (repo metadata) | ⚠️ **No** | `gh api repos/Sharon-Davasia/t3` → `isFork: false` | Imported snapshot. Must push to a genuine fork before submission (`README.md` §4). |
| 2 | High-level goal decomposed into validated DAG & synthesized | ✅ Yes | ✅ Engine / ⚠️ Mock LLM | `tests/orchestrator.test.ts`, `demos/nexora-2026-12-05/D1-market-intelligence/` | Rerun with a live LLM key for non-mock synthesis prose. |
| 3 | `>=8` YAML specialist agents + NL creation w/ preview | ✅ Yes | ✅ Yes | 9 files in `agents/`, `demos/nexora-2026-12-05/agent-factory-preview.json` | Verified `permission_level: full` escalation rejected (`400/403`). |
| 4 | `>=4` preset rooms + structured collaboration + crash-safe queue | ✅ Yes | ✅ Yes | `src/lib/server/service.ts` (`SEED_VERSION="3"`), `tests/rooms.test.ts` | 4 preset rooms, 6 collab pills in `Message.tsx`, durable `room_queues`. |
| 5 | Concurrent DAG execution + `AbortSignal` + late-result guard + reconciliation | ✅ Yes | ✅ Yes | `tests/tasks.test.ts`, `tests/nexora-hardening.test.ts` | Overlap timestamps, attempt tokens, and `reconcileExternalAction` verified. |
| 6 | Mid-run instruction update preserving completed work | ✅ Yes | ✅ Yes | `demos/nexora-2026-12-05/D2-aspirations-campaign/`, `tests/orchestrator.test.ts` | Superseded outputs isolated from final deliverable. |
| 7 | Persistent editable Markdown memory + immediate edit adaptation | ✅ Yes | ✅ Yes | `demos/nexora-2026-12-05/D6-memory-persistence/`, `tests/memory.test.ts` | Atomic writes, HTTP `409` OCC conflict test, secret redaction verified. |
| 8 | `>=8` `SKILL.md` skills + SSRF research + deterministic CSV/XLSX | ✅ Yes | ✅ Yes | 8 files in `skills/`, `demos/nexora-2026-12-05/D3-synthetic-funnel/`, `tests/skills.test.ts`, `tests/web-fetch.test.ts` | Verified 24 rows, `#` comments, 1 missing value, all-zero row, 3 SVG charts. |
| 9 | Enforceable fail-closed server-side permission gate & single-use approvals | ✅ Yes | ✅ Yes | `demos/nexora-2026-12-05/D7-rejected-approval/`, `tests/permission-gate.test.ts`, `tests/nexora-hardening.test.ts` | Rejected Notion append executed **0 times**; bound to SHA-256 `argsHash`. |
| 10 | `>=3` real integrations (excl. web search) + honest verification states | ✅ Yes | ⚠️ **1 Live / 2 Unkeyed** | `demos/nexora-2026-12-05/D4-github-live/`, `tests/integrations.test.ts` | **GitHub LIVE verified** (`265ms`). Notion (`NOTION_TOKEN`) & bounded stdio MCP implemented and unit-tested; no live Notion token in sandbox. |
| 11 | Recurring durable scheduler w/ terminal states & timed proof | ✅ Yes | ✅ Yes | `demos/nexora-2026-12-05/D5-timed-schedule/`, `tests/scheduler.test.ts` | Real clock-triggered occurrence `b889f5ab:2026-12-05T10:01:20.805Z` reached `completed`. |
| 12 | Provider-agnostic model router w/ fallback, telemetry & no silent mock | ✅ Yes | ✅ Yes | `tests/model-fallback.test.ts`, `tests/nexora-hardening.test.ts` | `null` unverified pricing + explicit error on live failure verified. |
| 13 | All 7 MeetUniversity demos + unseen-business scenario | ✅ Yes | ⚠️ **Partial Live** | `demos/nexora-2026-12-05/summary.json` | D3/D4/D5/D6/D7 ran real logic; D1/D2/D8 ran in explicit `[MOCK]` LLM mode. D8 confirms 0 `"meetuniversity"` references. |
| 14 | Complete docs + fresh screenshots + 10–15 min walkthrough video | ✅ Docs / ⚠️ Media | ⚠️ **Media Pending** | `README.md`, `docs/*`, `docs/VIDEO_CHECKLIST.md` | Inherited `docs/demo-video.mp4` removed & old screenshots archived; user must record fresh Nexora UI video locally. |
