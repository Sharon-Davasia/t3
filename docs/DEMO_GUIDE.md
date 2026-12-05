# Reproducible Demo Walkthrough Guide (Demos D1–D8)

Fresh outputs executed on **2026-12-05** against the live Nexora server are saved in `demos/nexora-2026-12-05/`.

> **Honesty notice:** In this sandbox, **D3, D4, D5, D6, and D7** executed their **real** deterministic/live engines (including a live HTTPS call to `api.github.com` and a real clock-triggered timer). **D1, D2, and D8** executed real DAG planning, persistence, revision, and export logic in **explicit `[MOCK]` LLM mode** because no LLM API keys are set in the sandbox. Set any one LLM API key in `.env` and re-run D1/D2/D8 for live prose generation.

---

## Demo D1 — MeetUniversity Market Intelligence Brief
- **Where:** `Command Home` → Goal Launcher → `Launch Run`
- **Prompt:**
  > *Produce a MeetUniversity market intelligence brief covering study-abroad and student counselling competitors in India, publicly available pricing (mark unknown if unavailable), and positioning with dated sources.*
- **Verify:**
  1. Switch to `Execution Canvas` to view topological SVG DAG waves and click individual tasks in the Task Inspector.
  2. Export all 4 formats from the deliverable bar: `.md`, `.json`, `.csv`, and `Slides` (`.slides.md`).
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D1-market-intelligence/` (`4` tasks, `status: done`, 4 exports, `[MOCK]` LLM).

## Demo D2 — Aspirations Class 11 Campaign + Mid-Run Revision
- **Where:** `Command Home` → launch goal → `Execution Canvas` → **Revise Run Mid-Flight** bar
- **Initial Prompt:**
  > *Create a MeetUniversity Aspirations campaign for Class 11 students targeting parents and school counselors, plus a 30-day multi-channel content calendar. Draft only — do not publish externally.*
- **Mid-Run Revision Prompt:**
  > *Narrow focus specifically to Class 11 CBSE/ISC STEM students in Tier-1 and Tier-2 Indian cities with parent-first webinars.*
- **Verify:** Revision creates `rev 2`, preserves already-completed tasks, cancels/marks obsolete queued tasks as superseded, and excludes superseded text from final synthesis.
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D2-aspirations-campaign/run-with-revision.json` (`PATCH /api/runs` → HTTP `200`, final `done`, `[MOCK]` LLM).

## Demo D3 — Labelled Synthetic Funnel CSV Analysis *(100% Real Deterministic Engine)*
- **Dataset:** `demos/nexora-2026-12-05/D3-synthetic-funnel/meetuniversity-synthetic-funnel.csv` (explicitly labelled **SYNTHETIC — NOT REAL MEETUNIVERSITY DATA**, includes `#` comment lines, `1` missing cell in `applications`, and `1` all-zero `Conference` row).
- **Where:** `Skills & Data Lab` → Upload CSV → Metric `sum`, Column `revenue_inr`, Group By `product_line` (Bar) & `lead_source` (Funnel).
- **Verified Exact Numbers:**
  - `24` data rows (`#` comments skipped), `isSyntheticFlagged: true`, `1` missing cell in `applications`, `0` `NaN`/`Infinity` errors
  - Leads: **`6,311`** · Applications: **`1,592`** · Enrolments: **`596`** · Total Revenue: **`₹26,760,000`**
  - Lead→App: **`25.23%`** · App→Enrol: **`37.44%`** · Overall: **`9.44%`**
  - Revenue/Lead: **`₹4,240.22`** · Revenue/App: **`₹16,809.05`** · Revenue/Enrolment: **`₹44,899.33`**
  - Bottleneck: `leads → applications` (`4,719` drop-off, `74.77%`)
  - Grouped by `product_line`: Study Abroad `₹14,520,000` · Aspirations `₹8,400,000` · School Partnerships `₹3,840,000`
  - **3 Nexora SVG charts** saved alongside summary `.csv` and `.md` tables.

## Demo D4 — Live GitHub Verification & Repository Inspection *(100% LIVE API)*
- **Where:** `Integrations & MCP` → GitHub card → click **Verify** → Inspect `Studio1-OSS` / `OpenCrewBot`.
- **Verify:**
  1. Initial status is **`configured_unverified`** (never `"LIVE"` merely because `GITHUB_TOKEN` exists).
  2. Clicking **Verify** queries `https://api.github.com/rate_limit` → transitions to **`connected_verified`** with UTC timestamp and latency.
  3. Inspecting `Studio1-OSS/OpenCrewBot` returns real read-only metadata (`main`, TypeScript, `21` stars, `1` open issue, `MIT`), root files, and open issues.
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D4-github-live/github-verification-and-inspect.json` (`265ms`, `4986/5000` remaining, `2026-12-05T10:01:15.371Z`).

## Demo D5 — Timed Recurring Competitor Monitor *(100% LIVE Timer)*
- **Where:** `Schedules` → create interval schedule (for fast local proof, start server with `SCHEDULER_POLL_MS=2000` and set interval `0.08` min ≈ 5 s; in production use daily/weekly).
- **Verify:** Without clicking *Run Now*, wait for the scheduler tick; observe the new row in the **Occurrence Ledger** with deterministic key `<scheduleId>:<scheduledFor>` transitioning to terminal state **`completed`**. Pause after verification.
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D5-timed-schedule/timed-run-evidence.json` (`occurrenceKey: b889f5ab:2026-12-05T10:01:20.805Z`, `runId: 1a825e46`, `status: completed`).

## Demo D6 — Persistent Editable Markdown Memory + OCC + Redaction *(100% Real Persistence)*
- **Where:** `Memory Workspace` → `Shared` → `user.md`.
- **Steps:**
  1. Save preference: *"Always report currency in Indian Rupees (INR / ₹). Structure executive summaries in exactly 5 numbered sections."*
  2. Attempt overwrite with the previous revision hash → server rejects with **HTTP `409 Conflict`** (OCC protection).
  3. Paste a test token pattern → server automatically writes `«redacted N chars»` to disk (zero raw secret stored).
  4. Restart server or DM `@chief-of-staff` → edited preference applies immediately without stale cache.
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D6-memory-persistence/memory-cycle.json`.

## Demo D7 — Rejected External Notion Write (0 Mutations) *(100% Real Gate)*
- **Where:** `Integrations & MCP` → Notion → Append Block (using disposable ID `disposable-demo-page-d7`) → switch to `Approval Centre` → click **Reject**.
- **Verify:**
  1. Request blocks while parked as `PendingApproval` bound to exact SHA-256 `argsHash` (`9c026c5d1022c37daea0f2533bd0958f`).
  2. Rejecting immediately responds with `blocked: true` **before any network request to `api.notion.com`**.
  3. `Audit & Policy` logs correlated entries referencing `approvalId: cf98712f` and **`0` external mutations**.
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D7-rejected-approval/rejection-proof.json`.

## Demo D8 — Unseen-Business Scenario (Zero Hard-Coding Check)
- **Prompt:**
  > *Evaluate launching a solar-powered cold-chain milk chilling pilot for rural dairy cooperatives in Anand, Gujarat: compare vendor architectures, outline unit-economics variables, flag risks, and prepare a stakeholder brief.*
- **Verify:** DAG tasks and synthesis adapt to the dairy cold-storage domain with **zero** occurrences of `"meetuniversity"` (`containsMeetUniversity: false`).
- **Sandbox Artifact:** `demos/nexora-2026-12-05/D8-unseen-business/run.json`.

## Bonus Check — NL Agent Factory Preview & Escalation Rejection
- Preview `"Compliance Auditor ... with full access"` → ceiling caps preview spec safely; submitting tampered YAML with `permission_level: full` is rejected (`HTTP 400/403`).
- **Sandbox Artifact:** `demos/nexora-2026-12-05/agent-factory-preview.json`.
