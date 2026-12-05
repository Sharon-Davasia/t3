<p align="center">
  <img src="docs/logo.svg" alt="Nexora — Autonomous Workforce OS" width="280" />
</p>

# Nexora — Autonomous Workforce OS

**One instruction. Collective intelligence.**  
*Orchestrate expertise. Execute with confidence.*

> **USP:** Governed Autonomous Workforce Engine  
> **Attribution:** Built on the [OpenCrewBot](https://github.com/Studio1-OSS/OpenCrewBot) open-source foundation (MIT License, Copyright © 2026 Studio1HQ).

---

## Table of Contents

1. [Executive Overview](#1-executive-overview)
2. [Submission Readiness Status (Honest Summary)](#2-submission-readiness-status-honest-summary)
3. [Repository Provenance (3-Layer Attribution)](#3-repository-provenance-3-layer-attribution)
4. [Imported Snapshot Notice & Fork Transfer Guide](#4-imported-snapshot-notice--fork-transfer-guide)
5. [AI-Assisted Development Disclosure](#5-ai-assisted-development-disclosure)
6. [Brand System & Visual Architecture](#6-brand-system--visual-architecture)
7. [Core Architecture Diagram](#7-core-architecture-diagram)
8. [Preserved OpenCrewBot Stack](#8-preserved-opencrewbot-stack)
9. [Module A — Chief-of-Staff Orchestrator](#9-module-a--chief-of-staff-orchestrator)
10. [Module B — Declarative YAML Agent Factory](#10-module-b--declarative-yaml-agent-factory)
11. [Module C — Structured Collaboration Rooms](#11-module-c--structured-collaboration-rooms)
12. [Module D — Persistent DAG Execution Engine](#12-module-d--persistent-dag-execution-engine)
13. [Module E — Persistent Markdown Memory & OCC](#13-module-e--persistent-markdown-memory--occ)
14. [Module F — Skills, Research & Deterministic Analytics](#14-module-f--skills-research--deterministic-analytics)
15. [Module G — Fail-Closed Server-Side Permission Gate](#15-module-g--fail-closed-server-side-permission-gate)
16. [Module H — Integrations & Bounded MCP Server Manager](#16-module-h--integrations--bounded-mcp-server-manager)
17. [Module I — Durable Scheduler & Occurrence Ledger](#17-module-i--durable-scheduler--occurrence-ledger)
18. [Module J — Provider-Agnostic Model Router & Telemetry](#18-module-j--provider-agnostic-model-router--telemetry)
19. [The 12 Nexora Interfaces](#19-the-12-nexora-interfaces)
20. [Seeded Specialist Roster (9 YAML Agents)](#20-seeded-specialist-roster-9-yaml-agents)
21. [Seeded Collaboration Rooms (4 Presets)](#21-seeded-collaboration-rooms-4-presets)
22. [Bundled Skill Library (8 `SKILL.md` Files)](#22-bundled-skill-library-8-skillmd-files)
23. [Prerequisites & Environment Setup (Windows-First)](#23-prerequisites--environment-setup-windows-first)
24. [Configuration & `.env` Reference](#24-configuration--env-reference)
25. [Running Nexora Locally](#25-running-nexora-locally)
26. [API Route Reference (37 Endpoints)](#26-api-route-reference-37-endpoints)
27. [SQLite Schema v7 & Storage Layout](#27-sqlite-schema-v7--storage-layout)
28. [Security Model & Non-Public Deployment Notice](#28-security-model--non-public-deployment-notice)
29. [Live vs Explicit `[MOCK]` Mode](#29-live-vs-explicit-mock-mode)
30. [Running Verification Demos (D1–D8)](#30-running-verification-demos-d1d8)
31. [Automated Test & Verification Summary](#31-automated-test--verification-summary)
32. [PDF §8 Deliverables Index](#32-pdf-8-deliverables-index)
33. [PDF 14-Item Acceptance Matrix](#33-pdf-14-item-acceptance-matrix)
34. [Archived Inherited Evidence](#34-archived-inherited-evidence)
35. [Known Limitations & Failure Modes](#35-known-limitations--failure-modes)
36. [Troubleshooting (Windows & TLS Proxies)](#36-troubleshooting-windows--tls-proxies)
37. [License & Upstream Credits](#37-license--upstream-credits)

---

## 1. Executive Overview

**Nexora — Autonomous Workforce OS** transforms the single-owner multi-bot chat application OpenCrewBot into a **governed, persistent, multi-agent workforce operating system** built to satisfy EDXSO Assignment 3 (*OpenCrewBot 2.0*).

Give Nexora one high-level business goal and its **Chief of Staff** decomposes it into a schema-validated **Directed Acyclic Graph (DAG)**, routes parallelizable waves across **9 YAML-defined specialist agents**, executes real deterministic research/data skills, parks every sensitive or external write behind a **fail-closed, single-use, `argsHash`-bound approval gate**, persists **Markdown memory with SHA-256 optimistic concurrency control (OCC)**, runs **clock-triggered durable schedules**, and exports complete, partial, failed, or cancelled deliverables as **Markdown, JSON, CSV, or Slide Outlines**.

---

## 2. Submission Readiness Status (Honest Summary)

> **Status: NOT YET FULLY SUBMISSION-READY FOR EXTERNAL HUMAN EVALUATION** — Core engineering (Modules A–J), full Nexora UI/UX redesign, 93/93 automated tests, production Next.js build, deterministic CSV analytics (D3), live GitHub read-only API verification (D4), real clock-triggered recurring schedule (D5), persistent memory + OCC + redaction (D6), and rejected external Notion write with 0 mutations (D7) are **verified**. The items below **must** be completed by the repository owner outside this sandbox before submitting:

| Remaining External Step | Why Not Completed Inside Sandbox |
| --- | --- |
| Live LLM demo runs (D1, D2, D8 with a real model) | No LLM API key (`GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY`, `NEBIUS_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`) is configured in the sandbox environment. |
| Genuine GitHub fork of `Studio1-OSS/OpenCrewBot` | `Sharon-Davasia/t3` is an imported snapshot (`isFork: false`). Follow [Section 4](#4-imported-snapshot-notice--fork-transfer-guide). |
| Live Notion API & bounded stdio MCP token tests | No `NOTION_TOKEN` env key is set in the sandbox; never mutate production workspaces (use a disposable test page). |
| Fresh UI screenshots & 10–15 min screen recording | Headless browser binaries (`chromium`/`playwright`) and `ffmpeg` are not installed in this sandbox. Follow [`docs/VIDEO_CHECKLIST.md`](docs/VIDEO_CHECKLIST.md). |

---

## 3. Repository Provenance (3-Layer Attribution)

We strictly distinguish three distinct layers of work and **never** attribute inherited code to this sprint:

| Layer | Source / Commit | What It Provided |
| --- | --- | --- |
| **Layer 1 — Upstream Open-Source Foundation** | [`Studio1-OSS/OpenCrewBot`](https://github.com/Studio1-OSS/OpenCrewBot) (`main`, MIT License, Copyright © 2026 Studio1HQ) | Original Next.js App Router + Mastra + SQLite/libSQL + SSE chat room architecture, DM/room transcripts, bot/room CRUD, Composio/MCP connections, localhost proxy guard, Nebius model integration. |
| **Layer 2 — Inherited Extended Snapshot** | `Sharon-Davasia/t3` baseline commit `07c1456f723ec784c411d01020d60d1239f0c327` | First-pass assignment extensions: initial orchestrator, task engine, agent YAML loader, 8 `SKILL.md` files, basic CSV analyzer, early `WorkView`, regex permission checks, scheduler stub, initial 12 Vitest files (75/77 passing at baseline), inherited `demos/`, `docs/screenshots/`, and `docs/demo-video.mp4`. |
| **Layer 3 — This Hardening & Redesign Sprint** | Branch `arena/f6f81d40-t3` (Commits `ea32018`, `4b1301c`, and the final docs commit) | Hardened all Modules A–J (fail-closed `classifyTool` + `argsHash` single-use approvals + global deny-list, `AbortSignal` DAG cancellation + attempt tokens + ambiguous-write reconciliation, SQLite schema v7 + WAL startup fix, OCC Markdown memory + secret redaction, 7-state integration verification, bounded stdio MCP, durable room queue + 6 collab types, occurrence-ledger scheduler, `null` unverified model pricing + preflight, 9th specialist `competitive-intelligence.yaml`, 16 new hardening tests → 93/93 passing), complete **Nexora** UI/UX redesign including interactive **Execution Canvas** SVG DAG, archived inherited evidence, and rewritten documentation. |

---

## 4. Imported Snapshot Notice & Fork Transfer Guide

Verified via `gh api repos/Sharon-Davasia/t3`: `isFork: false`, `parent: null`.  
**`Sharon-Davasia/t3` is an imported repository snapshot, NOT a GitHub fork of `Studio1-OSS/OpenCrewBot`.**

Because EDXSO Assignment 3 requires building on a genuine fork of `Studio1-OSS/OpenCrewBot`, transfer this branch cleanly to a real GitHub fork before final submission:

```powershell
# PowerShell (Windows) — Transfer work onto a genuine GitHub fork
# 1. Fork https://github.com/Studio1-OSS/OpenCrewBot via GitHub UI or:
gh repo fork Studio1-OSS/OpenCrewBot --clone=false

# 2. Add your genuine fork as a remote inside this checkout
git remote add fork https://github.com/<your-username>/OpenCrewBot.git
git fetch fork

# 3. Push the Nexora branch or replay onto a feature branch off fork/main
git push fork arena/f6f81d40-t3:nexora-workforce-os
```

*(Never rewrite or erase upstream Studio1HQ commit history or copyright notices.)*

---

## 5. AI-Assisted Development Disclosure

The assignment PDF specifies using Claude Code or OpenAI Codex during development. Because this session ran inside **Arena.ai's Agent Mode** (which does not expose Claude Code or OpenAI Codex CLI runtimes directly), we disclose transparently that **Arena.ai Agent Mode** assisted with code hardening, test writing, UI redesign, verification, and documentation in this sprint, rather than misrepresenting compliance. All tests, builds, live GitHub read-only queries, and live E2E server checks were executed inside the real repository sandbox.

---

## 6. Brand System & Visual Architecture

| Token | Hex | Usage |
| --- | --- | --- |
| `--app` | `#F5F6FA` | Primary workspace light canvas |
| `--raised` | `#FFFFFF` | Cards, panels, modals, inspector surfaces |
| `--side` | `#101522` | Executive left navigation rail & dark code blocks |
| `--ink` | `#101522` | Primary high-contrast typography |
| `--mute` | `#697386` | Secondary metadata, labels, captions |
| `--line` | `#E0E4EC` | Hairline borders, dividers, table rules |
| `--accent` | `#5269AC` | Primary interactive brand accent (indigo-slate) |
| `--accent-tint` | `#ACBFFF` | Soft highlight rings, DAG wave glow, rail logo accents |

- **Typography:** Offline-safe local/system sans-serif and monospace stacks (removed `next/font/google` runtime fetches so air-gapped/proxied builds succeed deterministically). Tabular numerals (`.tnum`) on all costs, latency, token counts, and funnel tables.
- **Motion:** Subtle SVG pulse (`.dag-pulse`) on running DAG nodes; fully disabled under `@media (prefers-reduced-motion: reduce)`.
- **Logo & Favicon:** Custom geometric SVG orchestration graph mark (`src/app/icon.svg` and `docs/logo.svg`).

---

## 7. Core Architecture Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   Nexora Browser Client (React 19 + Tailwind 4)            │
│  Sidebar (#101522) · Command Home · Execution Canvas (SVG DAG) · Rooms     │
│  Approvals · Agents/YAML · Schedules · Integrations/MCP · Data Lab · Audit │
└───────────────────────────────┬──────────────────────▲─────────────────────┘
                                │ REST (/api/*)        │ SSE (/api/events)
┌───────────────────────────────▼──────────────────────┴─────────────────────┐
│           src/proxy.ts (Localhost + Explicit OPENCREWBOT_ALLOWED_HOSTS)    │
├────────────────────────────────────────────────────────────────────────────┤
│  Orchestrator (A)  ──► DAG Task Engine (D) ──► Fail-Closed Perm Gate (G)  │
│  • Zod plan schema     • Wave concurrency       • Explicit ToolMetadata    │
│  • Cycle check         • AbortSignal cancel     • Global deny-list         │
│  • Mid-run revise      • Attempt tokens         • SHA-256 argsHash binding │
│  • 4 export formats    • Idempotency + retry    • Single-use CAS approve   │
│                                                                            │
│  YAML Factory (B)      Collab Rooms (C)         Durable Scheduler (I)      │
│  • 9 specialists       • 6 collab types         • Interval / daily / wkly  │
│  • NL preview          • Parent-child links     • Occurrence ledger        │
│  • Role ceiling        • Persisted queue        • Terminal lifecycle sync  │
│                                                                            │
│  Markdown Memory (E)   Skills & Data Lab (F)    Model Router (J)           │
│  • Atomic 0o600 IO     • 8 SKILL.md bundles     • 8 provider adapters      │
│  • SHA-256 OCC         • SSRF web fetch         • Primary + fallbacks      │
│  • Secret redaction    • CSV/TSV/XLSX + SVG     • Explicit null pricing    │
└───────────────────────────────┬──────────────────────┬─────────────────────┘
                                │                      │
          ┌─────────────────────▼───────┐    ┌─────────▼──────────┐
          │ SQLite / libSQL (Schema v7) │    │ External / Local   │
          │ data/opencrewbot.db (WAL)   │    │ • GitHub REST API  │
          │ + data/mastra.db            │    │ • Notion REST API  │
          │ + data/memory/*.md          │    │ • Slack / Composio │
          │ + agents/*.yaml             │    │ • MCP (HTTP/stdio) │
          └─────────────────────────────┘    └────────────────────┘
```

---

## 8. Preserved OpenCrewBot Stack

- **Framework:** Next.js `16.4.0` (App Router + Turbopack + `src/proxy.ts`), React `19.3.0`, TypeScript `5.x`
- **Styling:** Tailwind CSS `4.3.3`, Lucide icons
- **Agent Runtime:** `@mastra/core 1.76.0`
- **Database:** `@libsql/client 0.18.0` (embedded SQLite, WAL mode)
- **Validation & Testing:** Zod `4.6.7`, Vitest `5.1.2`
- **Package Manager:** `pnpm@11.21.0` (`pnpm-lock.yaml` preserved without unnecessary upgrades)

---

## 9. Module A — Chief-of-Staff Orchestrator

`src/lib/server/orchestrator.ts`
- Validates every generated plan with strict Zod schemas (unique IDs, existing agent handles, no self-dependencies, Kahn cycle detection).
- Distinguishes `planningMode` honestly (`live_llm`, `heuristic`, `mixed`).
- Scores capability routing across active YAML agents and surfaces **missing-specialist proposals** when a required domain capability lacks a loaded agent.
- Supports **mid-run instruction revisions** (`interruptRun`): preserves already-completed tasks, cancels queued/in-flight obsolete tasks, records a `RunRevision` log entry, and excludes superseded task outputs from the final synthesis.
- Produces distinct terminal run states (`done`, `partial`, `failed`, `cancelled`) and exports deliverables in **Markdown (`.md`), JSON (`.json`), CSV (`.csv`), and Slide Outline (`.slides.md`)** via `/api/runs/[id]/export`.
- Zero hard-coded MeetUniversity templates (verified via unseen-business Demo D8).

---

## 10. Module B — Declarative YAML Agent Factory

`src/lib/server/agent-factory.ts` + `agents/*.yaml`
- Supports natural-language agent generation with **preview-before-save** (`POST /api/agents { preview: true }`).
- Enforces safe filenames, unique handles, valid tool bindings, and a strict **NL permission ceiling (`controlled` max)** — attempting to escalate to `permission_level: full` is rejected with HTTP 400/403.
- Newly saved YAML agents synchronize immediately into the runtime roster and SQLite DB without restarting the server.
- Ships with **9 specialist agents**; unrelated upstream coffee sample bots (`bean.yaml`, `cup.yaml`, `roast.yaml`) are preserved in `archive/inherited-agents/`.

---

## 11. Module C — Structured Collaboration Rooms

`src/lib/server/rooms.ts`
- **4 preset rooms** + unlimited custom rooms with dynamic agent membership and `sequential` / `parallel` routing modes.
- **6 structured collaboration message types** (`delegate`, `question`, `share`, `challenge`, `verify_request`, `result`) rendered as visual pills with persisted `parentMessageId` and hop `depth` tracking in `Message.tsx`.
- **Durable persisted collaboration queue** (`room_queues` table) supporting crash/restart recovery without re-executing already-completed turns.
- **Loop guardrails:** max hop depth, max turns per room burst, duplicate content/key detection, time/token/cost budgets, completion signals, and human escalation.

---

## 12. Module D — Persistent DAG Execution Engine

`src/lib/server/tasks.ts`
- Executes independent DAG waves concurrently and calculates **timestamp overlap concurrency proofs** (`computeConcurrencyEvidence`).
- Uses genuine **`AbortSignal` propagation** for timeout and user cancellation (never bare `Promise.race` leaks).
- Tags every attempt with a **unique attempt generation token**; late-arriving results from timed-out/cancelled attempts are rejected by `commitAttemptResult`.
- Performs pre-external-action cancellation checks, classifies retryable vs non-retryable (`AuthorizationError`) failures with exponential backoff, tracks **idempotency keys** (`idempotency_keys` table), and exposes **ambiguous external writes** for explicit operator reconciliation (`confirmed_succeeded` vs `confirmed_not_applied`) directly inside the Execution Canvas inspector.

---

## 13. Module E — Persistent Markdown Memory & OCC

`src/lib/server/memory-files.ts` & `src/lib/server/memory.ts`
- Editable Markdown files across `user`, `project`, `decisions`, `task-history`, per-room, and per-agent scopes.
- **Security & reliability:** path-traversal confinement, atomic temp-file-then-rename writes (`0o600`), 256 KB file cap, automatic **secret redaction** (`«redacted N chars»`), provenance headers, untrusted-input framing when injected into prompts, and **SHA-256 optimistic concurrency control (OCC)** returning HTTP `409 Conflict` on stale overwrites.
- Zero stale caching — manual edits on disk or in the UI apply on the very next turn and survive process restarts.

---

## 14. Module F — Skills, Research & Deterministic Analytics

`src/lib/server/skills.ts`, `web-fetch.ts`, `analyze.ts`, `tools.ts`
- **8 enriched `SKILL.md` definitions** with dynamic prompt selection and live tool-readiness inspection.
- **SSRF-protected web research** (`web-fetch.ts`) blocking loopback, private RFC1918, link-local, and metadata IP ranges; attaches URL, excerpt, and `accessedAt` timestamp.
- **Deterministic data engine** (`analyze.ts`): parses CSV, TSV, and basic XLSX (using Node built-in `zlib`), skips `#` comment headers, flags synthetic datasets automatically, audits missing values per column, guards all ratios against divide-by-zero (`0`/`null` instead of `NaN`/`Infinity`), computes funnel conversions (`leads → applications → enrolments → revenue`), unit economics, bottleneck drop-offs, grouped rollups, time-series trends, downloadable CSV/Markdown tables, and **Nexora-styled inline SVG charts** with exact `<title>` hover tooltips.

---

## 15. Module G — Fail-Closed Server-Side Permission Gate

`src/lib/server/permission-gate.ts`
- **Single enforceable server-side authorization boundary** wrapping all sensitive and external tools (GitHub writes, Notion, Slack, Gmail, Composio, MCP, browser, filesystem, code execution, scheduled, delegated).
- Explicit `ToolMetadata` registry (`classifyTool`) — **unknown tools fail closed** (never guessed with regexes).
- Supports `ask_first`, `controlled`, and `full` levels — **`full` never bypasses the global deny-list (`NEXORA_DENIED_TOOLS`) or security/SSRF policies**.
- Unifies chat approval cards, Approval Centre records, and DAG task approvals onto one SQLite `pending_approvals` record bound to `agent`, `tool`, exact **SHA-256 `argsHash`**, `destination`, `runId`, `taskId`, and `attemptId`.
- Atomic compare-and-swap (CAS) approve/reject and **consume-once** semantics; secrets are redacted; **post-execution audit logging** records actual outcome; **rejected actions execute 0 times**.

---

## 16. Module H — Integrations & Bounded MCP Server Manager

`src/lib/server/integrations.ts` & `src/lib/server/mcp-servers.ts`
- **7 honest verification states:** `not_configured`, `configured_unverified`, `connected_verified`, `auth_failed`, `rate_limited`, `unavailable`, `simulated` — with `lastCheckedAt` and `lastVerifiedAt` timestamps. **Env key presence alone never shows `"LIVE"`.**
- Three core integrations (excluding web search):
  1. **GitHub** (live read-only verification via `/rate_limit`, repo/file/issue inspection, approval-gated issue creation).
  2. **Notion** (`NOTION_TOKEN`, read-only page fetch, approval-gated block append).
  3. **MCP Servers** (HTTP transport + opt-in **bounded local stdio filesystem server** constrained to `NEXORA_MCP_ALLOWED_DIRS` and `NEXORA_ALLOW_STDIO_MCP=1`).

---

## 17. Module I — Durable Scheduler & Occurrence Ledger

`src/lib/server/scheduler.ts`
- Supports `interval`, `daily`, and `weekly` schedules with create, edit, pause/resume, manual trigger, delete, missed-run policies (`skip` / `catch_up_once`), overlap prevention, and inherited budgets/permissions.
- Persists **atomic occurrence keys** (`schedule_occurrences` table: `<scheduleId>:<scheduledFor>`) preventing duplicate or overlapping runs across restarts.
- Synchronizes **actual terminal run lifecycle** (`triggered`, `planning`, `running`, `waiting_approval`, `completed`, `partial`, `failed`, `cancelled`) — never marks a schedule `"success"` merely upon launch.
- Timezone behavior: schedules compute in UTC ISO-8601 timestamps stored in SQLite; UI displays localized times alongside UTC occurrence keys.

---

## 18. Module J — Provider-Agnostic Model Router & Telemetry

`src/lib/server/model-router.ts` & `src/lib/server/models.ts`
- Multi-provider adapters: Google Gemini, Groq, Nebius, OpenAI, Anthropic, OpenAI-compatible endpoints, local Ollama, and explicit `[MOCK]`.
- Per-agent primary + fallback model chains, task-based capability routing, live provider preflight probes (`POST /api/models`), bounded retries, request/token/cost budgets, and concurrency limits.
- **Never silently falls back from a failing live provider to mock output.**
- Tracks latency, fallback usage, and errors in `usage_events`. Models without verified pricing report `inputPerM: null` / `outputPerM: null` (**never falsely reported as `$0.00`**).

---

## 19. The 12 Nexora Interfaces

| # | Interface | Location | Highlights |
| --- | --- | --- | --- |
| 1 | **Command Home** | Sidebar → `Command Home` | Goal launcher with budget caps, KPI telemetry strip, active runs, approval queue shortcut, quick prompts |
| 2 | **Execution Canvas** | Sidebar → `Execution Canvas` | Interactive topological SVG DAG, bezier arrows, wave columns, clickable Task Inspector, inline approvals, ambiguous-write reconciliation, concurrency overlap badge, mid-run revision bar, table fallback, 4-format export |
| 3 | **Approval Centre** | Sidebar → `Approval Centre` | Unified queue with live sidebar count badge, SHA-256 `argsHash`, exact args preview, approve/reject with reason |
| 4 | **Direct Specialist Chat** | Sidebar → `Specialists` | 1-on-1 streaming DMs with inline tool/approval cards, voice/sources, model override |
| 5 | **Collaboration Rooms** | Sidebar → `Rooms` | Multi-agent threaded rooms with 6 color-coded collaboration pills (`delegate`, `question`, `share`, `challenge`, `verify_request`, `result`) & hop depth |
| 6 | **Specialist Agents & YAML Factory** | Sidebar → `Specialist Agents` | Roster cards, inline YAML editor, NL agent builder with **preview-before-save** and permission ceiling warnings |
| 7 | **Schedules & Occurrence Ledger** | Sidebar → `Schedules` | Interval/daily/weekly creator, pause/resume, manual trigger, durable occurrence ledger with terminal states |
| 8 | **Integrations & MCP Manager** | Sidebar → `Integrations & MCP` | 7-state verification badges, live GitHub Inspector, Notion Read/Append gate, HTTP & bounded stdio MCP server cards |
| 9 | **Skills & Data Lab** | Sidebar → `Skills & Data Lab` | 8 `SKILL.md` cards + tool readiness, CSV/TSV/XLSX upload, deterministic funnel KPIs, grouped tables, SVG charts |
| 10 | **Memory Workspace** | Sidebar → `Memory Workspace` | Shared (`user`, `project`, `decisions`, `task-history`), room, and agent Markdown editors with SHA-256 OCC conflict alerts |
| 11 | **Models & Usage Telemetry** | Sidebar → `Models & Telemetry` | Provider readiness probes, per-provider/per-agent/per-run usage breakdowns, honest `"Unverified"` cost badges |
| 12 | **Audit Log & Policy Matrix** | Sidebar → `Audit & Policy` | Filterable append-only audit trail (`approvalId`, `argsHash`, outcome) + collapsible explicit `ToolMetadata` matrix |

---

## 20. Seeded Specialist Roster (9 YAML Agents)

Located in `agents/`:
1. `chief-of-staff.yaml` (`@chief-of-staff`) — Orchestration, decomposition, synthesis
2. `market-researcher.yaml` (`@market-researcher`) — Source-cited market & audience research
3. `competitive-intelligence.yaml` (`@competitive-intelligence`) — Competitor pricing, feature & positioning deltas *(added in this sprint)*
4. `data-analyst.yaml` (`@data-analyst`) — Deterministic CSV/TSV/XLSX funnel & revenue analytics
5. `marketing-strategist.yaml` (`@marketing-strategist`) — GTM, positioning, channel mix, calendars
6. `content-writer.yaml` (`@content-writer`) — Campaign copy, executive briefs, email sequences
7. `developer.yaml` (`@developer`) — Repository inspection, code review, technical architecture
8. `operations.yaml` (`@operations`) — SOPs, schedules, checklists, project coordination
9. `verifier.yaml` (`@verifier`) — Fact verification, source auditing, risk/claim checks

---

## 21. Seeded Collaboration Rooms (4 Presets)

Seeded automatically on fresh DB boot (`SEED_VERSION = "3"`):
1. **Executive Briefings** (`#executive-briefings`) — `@chief-of-staff`, `@market-researcher`, `@data-analyst`, `@verifier`
2. **Growth & Campaigns** (`#growth-campaigns`) — `@chief-of-staff`, `@marketing-strategist`, `@content-writer`, `@competitive-intelligence`
3. **Engineering & Product** (`#engineering-product`) — `@developer`, `@operations`, `@verifier`
4. **Research & Intelligence** (`#research-intelligence`) — `@market-researcher`, `@competitive-intelligence`, `@data-analyst`, `@verifier`

---

## 22. Bundled Skill Library (8 `SKILL.md` Files)

Located in `skills/<name>/SKILL.md`:
`code-review`, `competitor-analysis`, `data-analysis`, `email-drafting`, `financial-modelling`, `lead-generation`, `market-research`, `presentation-creation`.

---

## 23. Prerequisites & Environment Setup (Windows-First)

- **Node.js `>= 20`** (verified with `v22.22.3`)
- **pnpm `11.21.0`** via Corepack (use `pnpm.cmd` on Windows PowerShell when execution policy restricts `.ps1` shims)

### Windows (PowerShell)
```powershell
corepack enable
corepack prepare pnpm@11.21.0 --activate
Copy-Item .env.example .env
pnpm.cmd install --frozen-lockfile
node scripts/preflight.mjs
```

### macOS / Linux (bash/zsh)
```bash
corepack enable
corepack prepare pnpm@11.21.0 --activate
cp .env.example .env
pnpm install --frozen-lockfile
node scripts/preflight.mjs
```

---

## 24. Configuration & `.env` Reference

See `.env.example` for full inline documentation. Key variables:

| Variable | Purpose | Required? |
| --- | --- | --- |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Gemini live inference | Optional (any 1 LLM key enables live mode) |
| `GROQ_API_KEY` | Groq live inference | Optional |
| `NEBIUS_API_KEY` | Nebius Token Factory inference | Optional |
| `OPENAI_API_KEY` | OpenAI live inference | Optional |
| `ANTHROPIC_API_KEY` | Anthropic live inference | Optional |
| `OPENAI_COMPAT_BASE_URL` / `_API_KEY` | Custom OpenAI-compatible server | Optional |
| `OLLAMA_BASE_URL` | Local Ollama endpoint | Optional |
| `GITHUB_TOKEN` | GitHub REST API (verification + inspection) | Recommended for D4 |
| `NOTION_TOKEN` / `NOTION_PAGE_ID` | Notion REST API (use disposable test page!) | Recommended for D7 |
| `SLACK_BOT_TOKEN` | Slack Web API (optional) | Optional |
| `COMPOSIO_API_KEY` | Composio connector hub (optional) | Optional |
| `NEXORA_DENIED_TOOLS` | Comma-separated global tool deny-list (overrides `full`) | Optional security policy |
| `NEXORA_ALLOW_STDIO_MCP` | Set `1` to enable opt-in local stdio MCP spawning | Default off (`0`) |
| `NEXORA_MCP_ALLOWED_DIRS` | Allowed root directories for bounded stdio MCP | Required if stdio enabled |
| `SCHEDULER_POLL_MS` | Scheduler poll interval in ms (default `15000`) | Optional |
| `OPENCREWBOT_ALLOWED_HOSTS` | Extra hostnames allowed by `src/proxy.ts` (supports explicit `*.domain`) | Localhost only by default |
| `NEXORA_MAX_OUTPUT_TOKENS` | Default completion cap propagated as `max_tokens` (default `1024`) | Optional |
| `NEXORA_GROQ_TPM` | Configurable local Groq TPM quota (account default `8000`, not a universal Groq limit; `0` disables) | Optional |
| `NEXORA_GROQ_MAX_REQUEST_TOKENS` | Single-request token ceiling for Groq incl. tools, reasoning & output (default `7000`) | Optional |
| `NEXORA_GROQ_RPM` | Configurable Groq requests-per-minute quota (default `30`) | Optional |
| `NEXORA_MODEL_LIMITS_JSON` | JSON map of per-model `{ tpm, rpm, maxRequestTokens, maxOutputTokens }` overrides | Optional |
| `NEXORA_RATE_LIMIT_MAX_WAIT_MS` | Max bounded, cancellation-aware wait for shared TPM quota (default `65000`) | Optional |
| `NEXORA_WEB_FETCH_MAX_CHARS` | Max extracted webpage characters returned by `web_fetch` (default `2800`) | Optional |
| `NEXORA_UPSTREAM_CONTEXT_CHARS` | Max upstream task output chars per dependency (default `1400`; total `3200`) | Optional |
| `NEXORA_MEMORY_LAST_MESSAGES` | Recent conversation history window kept per agent session (default `10`) | Optional |

> **Live inference budget note:** Groq defaults (`8,000` TPM / `7,000` max request tokens / `1,024` max output tokens) are configurable account-level defaults tailored for constrained free/on-demand tiers — adjust `NEXORA_<PROVIDER>_*` or `NEXORA_MODEL_LIMITS_JSON` in `.env` to match your actual provider quota. Sanitized inference diagnostics (actual selected model, fallback status, estimated vs. actual tokens, reduction actions, wait time, redacted errors) are exposed at `GET /api/usage`.

---

## 25. Running Nexora Locally

### Windows (PowerShell)
```powershell
# Development server (binds 127.0.0.1:3000)
pnpm.cmd dev

# Production build & run
pnpm.cmd build
pnpm.cmd start
```

### macOS / Linux
```bash
pnpm dev
# or production:
pnpm build && pnpm start
```

Open **`http://127.0.0.1:3000`** in your browser. Without any LLM API key in `.env`, Nexora launches cleanly in **explicit `[MOCK]` mode** (clearly badged in the UI header).

---

## 26. API Route Reference (37 Endpoints)

| Group | Routes |
| --- | --- |
| Core & Live Stream | `GET /api/bootstrap`, `GET /api/events` (SSE) |
| Orchestration & Tasks | `GET/POST/PATCH /api/runs`, `GET/DELETE /api/runs/[id]`, `GET /api/runs/[id]/export?format=md\|json\|csv\|slides`, `GET/POST/PATCH /api/tasks` |
| Governance & Audit | `GET/POST /api/approvals`, `GET /api/audit` |
| Agents & Rooms | `GET/POST /api/agents`, `GET/PUT/DELETE /api/agents/[fileName]`, `GET/POST /api/bots`, `GET/PATCH/DELETE /api/bots/[id]`, `GET/POST /api/rooms`, `GET/PATCH/DELETE /api/rooms/[id]` |
| Conversations | `GET/POST /api/conversations/[id]/messages`, `POST .../approval`, `POST .../answer`, `POST .../clear`, `POST .../read`, `POST .../stop` |
| Memory | `GET/PUT /api/memory`, `GET/PUT /api/bots/[id]/memory` |
| Skills & Data Lab | `GET /api/skills`, `GET/POST/PUT /api/uploads`, `GET /api/charts/[fileName]` |
| Integrations & MCP | `GET/POST /api/integrations`, `GET /api/connections`, `POST /api/connections/changed`, `GET/POST /api/connections/mcp`, `DELETE /api/connections/mcp/[id]`, `POST /api/connections/mcp/[id]/test`, `POST /api/connections/composio/{connect,disconnect,search}` |
| Schedules & Models | `GET/POST/PUT/DELETE /api/schedules`, `GET/POST /api/models`, `GET /api/usage` |

---

## 27. SQLite Schema v7 & Storage Layout

- `data/opencrewbot.db` (ignored by Git, WAL mode enabled outside transaction prior to batch DDL):
  - Core tables: `bots`, `rooms`, `messages`, `settings`, `conversations`
  - Engine tables: `runs`, `tasks`, `pending_approvals`, `audit_log`, `schedules`, `usage_events`
  - Hardening v7 tables: `room_queues`, `schedule_occurrences`, `integration_checks`, `idempotency_keys`
- `data/memory/*.md` — shared (`user.md`, `project.md`, `decisions.md`, `task-history.md`), per-room, and per-agent Markdown memory files (`0o600`).
- `data/uploads/` & `data/charts/` — uploaded CSV/TSV/XLSX files and generated SVG charts.

---

## 28. Security Model & Non-Public Deployment Notice

**DO NOT expose Nexora directly to the public internet without adding authentication and TLS termination.** Like upstream OpenCrewBot, Nexora is designed as a single-owner local application protected by:
1. Default `127.0.0.1` loopback binding.
2. `src/proxy.ts` verifying `Host`, `Origin`, and `Sec-Fetch-Site` on `/api/*` (verified returning `HTTP 403` for unallowlisted hosts).
3. Fail-closed server-side `permission-gate.ts` with SHA-256 `argsHash` approval binding and global tool deny-list.
4. SSRF blocking in `web-fetch.ts`.
5. Path traversal confinement, atomic writes, and secret redaction in `memory-files.ts`.

---

## 29. Live vs Explicit `[MOCK]` Mode

Full matrix in [`docs/LIVE_VS_MOCK.md`](docs/LIVE_VS_MOCK.md). Summary:
- **Deterministic / Real even without LLM keys:** SQLite persistence, DAG execution, `AbortSignal` cancellation, concurrency proof, fail-closed permission gate, audit log, Markdown memory + OCC + redaction, CSV/TSV/XLSX analyzer + SVG charts, clock-triggered scheduler, 4-format deliverable exporter, SSE stream, and YAML agent factory validation.
- **Live verified in this sandbox:** GitHub REST API (`api.github.com/rate_limit` → `connected_verified`, `265ms`, + live read-only inspection of `Studio1-OSS/OpenCrewBot`).
- **Explicit `[MOCK]` in this sandbox:** LLM text completions (because zero LLM API keys are set in the sandbox). Switching to live inference simply requires setting any single supported LLM API key in `.env`. **A failing live provider NEVER silently degrades to mock output.**

---

## 30. Running Verification Demos (D1–D8)

See [`docs/DEMO_GUIDE.md`](docs/DEMO_GUIDE.md) for complete prompts and steps. Fresh verifiable outputs generated on **2026-12-05** against a running production server live in [`demos/nexora-2026-12-05/`](demos/nexora-2026-12-05/):
- **D1:** Market Intelligence brief + `.md`/`.json`/`.csv`/`.slides.md` exports *(mock LLM mode)*
- **D2:** Aspirations Class 11 campaign + mid-run revision *(mock LLM mode)*
- **D3:** Labelled **synthetic** MeetUniversity funnel CSV (`24` rows, `6,311` leads, `1,592` applications, `596` enrolments, `₹26,760,000` revenue, `1` missing cell, `1` all-zero row, `3` Nexora SVG charts) *(100% real deterministic engine)*
- **D4:** **LIVE** GitHub verification (`configured_unverified` → `connected_verified`, `265ms`) & inspection of `Studio1-OSS/OpenCrewBot` *(100% live API)*
- **D5:** **LIVE** clock-triggered recurring schedule (`occurrenceKey: b889f5ab:2026-12-05T10:01:20.805Z`, `status: completed`) *(100% real timer)*
- **D6:** Persistent Markdown memory + INR `₹` / 5 sections + HTTP `409` stale OCC rejection + secret redaction *(100% real disk persistence)*
- **D7:** Rejected Notion append block (`approvalId: cf98712f`, `argsHash: 9c026c5d1022c37daea0f2533bd0958f`, `blocked: true`, **0 remote mutations**) *(100% real gate)*
- **D8:** Unseen-business scenario (rural dairy solar cold-storage pilot in Anand, Gujarat — zero `"meetuniversity"` hits) *(mock LLM mode)*

---

## 31. Automated Test & Verification Summary

See [`docs/TEST_EVIDENCE.md`](docs/TEST_EVIDENCE.md) for exact logs.

```powershell
# Windows PowerShell verification gate
pnpm.cmd exec next typegen
pnpm.cmd exec tsc --noEmit
pnpm.cmd run lint
pnpm.cmd test
pnpm.cmd build
```

- `tsc --noEmit`: **0 errors**
- `eslint` (`pnpm run lint`): **0 errors** (5 pre-existing unused-var warnings in inherited test files)
- `pnpm test` (Vitest): **13/13 files, 93/93 tests passed** (includes 16 new hardening tests in `tests/nexora-hardening.test.ts`)
- Live GitHub integration test (`NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt pnpm exec vitest run tests/integrations.test.ts`): **4/4 passed**
- Production `pnpm build`: **Succeeded** (37 dynamic API routes + `/` + `/icon.svg`)
- Live server smoke (`next start -H 0.0.0.0 -p 3000`): caught and fixed file-backed SQLite `PRAGMA journal_mode = WAL` inside transaction; re-verified all 12 E2E checks + `curl` host guard (`403` evil host, `200` localhost & allowlisted preview host).

---

## 32. PDF §8 Deliverables Index

| Deliverable | File |
| --- | --- |
| Executive Submission Summary | [`SUBMISSION.md`](SUBMISSION.md) |
| Architecture & Module Specifications | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Feature & Provenance Audit | [`docs/FEATURE_AUDIT.md`](docs/FEATURE_AUDIT.md) |
| Final Rubric Audit | [`docs/FINAL_AUDIT.md`](docs/FINAL_AUDIT.md) |
| Demo Walkthrough Guide (D1–D8) | [`docs/DEMO_GUIDE.md`](docs/DEMO_GUIDE.md) |
| Live vs Mock Honesty Matrix | [`docs/LIVE_VS_MOCK.md`](docs/LIVE_VS_MOCK.md) |
| Automated & Live Test Evidence | [`docs/TEST_EVIDENCE.md`](docs/TEST_EVIDENCE.md) |
| Model Pricing & Cost Controls | [`docs/COSTS.md`](docs/COSTS.md) |
| Known Limitations & Security Notes | [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) |
| Evaluator Live Runbook | [`docs/LIVE_EVAL_RUNBOOK.md`](docs/LIVE_EVAL_RUNBOOK.md) |
| Demo Video Recording Checklist | [`docs/VIDEO_CHECKLIST.md`](docs/VIDEO_CHECKLIST.md) |
| Licenses & AI Disclosure | [`docs/LICENSES.md`](docs/LICENSES.md) |
| Sprint Progress Log | [`docs/PROGRESS.md`](docs/PROGRESS.md) |
| Fresh Demo Artifacts (2026-12-05) | [`demos/nexora-2026-12-05/`](demos/nexora-2026-12-05/) |

---

## 33. PDF 14-Item Acceptance Matrix

Full evidence pointers in [`docs/FEATURE_AUDIT.md`](docs/FEATURE_AUDIT.md).

| # | PDF Criterion | Status | Verification Mode |
| --- | --- | --- | --- |
| 1 | Genuine GitHub fork of `Studio1-OSS/OpenCrewBot` | ⚠️ **Action Required** | Currently imported snapshot (`isFork: false`); transfer guide in §4 |
| 2 | High-level goal → schema-validated DAG + synthesis | ✅ Verified | Vitest + Live server D1/D2 *(mock LLM; rerun w/ live LLM key)* |
| 3 | >=8 specialist YAML agents + NL factory w/ preview | ✅ Verified | 9 YAML agents + preview + `full` ceiling blocked (`400/403`) |
| 4 | >=4 preset rooms + structured multi-agent collab + queue | ✅ Verified | 4 seeded rooms, 6 collab types, durable `room_queues`, loop caps |
| 5 | Concurrent DAG execution + `AbortSignal` + recovery | ✅ Verified | Timestamp overlap proof in Vitest, late-result rejection, reconciliation |
| 6 | Mid-run interruption preserving completed work | ✅ Verified | `PATCH /api/runs` D2 + Vitest isolating superseded outputs |
| 7 | Persistent editable Markdown memory + edit adaptation | ✅ Verified | D6 live server (`409` OCC, secret redaction) + Vitest restart test |
| 8 | >=8 skills + SSRF research + deterministic CSV/XLSX | ✅ Verified | 8 `SKILL.md` + D3 synthetic funnel CSV (`24` rows, 3 SVG charts) |
| 9 | Fail-closed server-side permission gate & approvals | ✅ Verified | D7 live server (`argsHash` bound, rejected = 0 mutations) + Vitest |
| 10 | >=3 real integrations excl. web search + honest states | ⚠️ **Partial Live** | GitHub **LIVE verified**; Notion/MCP code & gate verified (no `NOTION_TOKEN` in sandbox) |
| 11 | Durable scheduler w/ terminal states & timed proof | ✅ Verified | D5 real clock-triggered occurrence → `completed` |
| 12 | Provider-agnostic model router w/ no silent mock fallback | ✅ Verified | 8 providers, preflight, `null` pricing, fallback tests in Vitest |
| 13 | All 7 MeetUniversity demos + unseen-business scenario | ⚠️ **Partial Live** | D3/D4/D5/D6/D7 real; D1/D2/D8 ran in explicit `[MOCK]` LLM mode |
| 14 | 10–15 min demo video + screenshots + complete docs | ⚠️ **Video Pending** | Docs & 37-section README complete; video/screenshots require local browser + recorder |

---

## 34. Archived Inherited Evidence

Inherited baseline artifacts from commit `07c1456` were separated without rewriting Git history so evaluators never confuse prior-snapshot outputs with fresh verification:
- `archive/inherited-evidence/demos/` — inherited demo runs (includes legacy Notion sample ID `426ad7a0eca380b3a64ccb15ed10b462`)
- `archive/inherited-evidence/screenshots/` — inherited dark-theme OpenCrewBot screenshots
- `archive/inherited-agents/` — upstream coffee sample agents (`bean.yaml`, `cup.yaml`, `roast.yaml`)
- `docs/demo-video.mp4` (9.6 MB inherited binary) — removed from the working tree via `git rm` (original commit history preserved)

---

## 35. Known Limitations & Failure Modes

See [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) for the complete list, including single-owner no-auth model, uncancellable in-flight external HTTP writes (handled via ambiguous-write reconciliation), heuristic planner limitations when no LLM key is set, and Turbopack's informational dynamic-path tracing warnings.

---

## 36. Troubleshooting (Windows & TLS Proxies)

- **PowerShell script execution blocked (`pnpm.ps1`):** run `pnpm.cmd` instead of `pnpm` (e.g., `pnpm.cmd install`, `pnpm.cmd dev`, `pnpm.cmd test`).
- **Corporate / sandbox TLS proxy (`unable to verify the first certificate`):** never disable TLS verification in code. Pass your CA bundle via Node's env variable:
  ```powershell
  $env:NODE_EXTRA_CA_CERTS="C:\path\to\corp-ca.crt"
  pnpm.cmd dev
  ```
- **SQLite file lock (`SQLITE_BUSY`):** WAL mode + `busy_timeout = 5000` are enabled automatically on boot. Ensure only one Nexora server writes to `data/opencrewbot.db` at a time.
- **HTTP 403 `Blocked: Nexora only answers on localhost`:** set `OPENCREWBOT_ALLOWED_HOSTS=your.proxy.host` when accessing through an explicit reverse proxy or preview tunnel.

---

## 37. License & Upstream Credits

- **License:** MIT License — see [`LICENSE`](LICENSE) (`Copyright (c) 2026 Studio1HQ`).
- **Upstream Foundation:** [`Studio1-OSS/OpenCrewBot`](https://github.com/Studio1-OSS/OpenCrewBot).
- **Third-Party Attribution:** See [`docs/LICENSES.md`](docs/LICENSES.md).
