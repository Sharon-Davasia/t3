# PRD — OpenCrewBot 2.0: Autonomous AI Workforce

Base: fork of https://github.com/Studio1-OSS/OpenCrewBot (MIT). Extend; do not rewrite. Keep LICENSE and attribution.

## 1. Goal
One complex user instruction -> Chief of Staff plans -> agents execute in parallel/sequence with collaboration -> sensitive actions need human approval -> memory persists -> one consolidated deliverable.

## 2. Users
Business users with no AI knowledge. UI must be plain-language: "Tasks", "Approvals", "Team", not "DAG" or "orchestrator".

## 3. Principles
1. Extend existing architecture; document what was reused.
2. General, not demo-specific: it must handle an unseen business problem.
3. One permission gate for every external/sensitive action.
4. Everything persisted (restart-safe).
5. Honest labelling: LIVE vs MOCK on every output and integration.
6. Provider-agnostic models; secrets only in env.

## 4. Functional requirements

### A. Chief of Staff
- FR-A1 Parse instruction -> JSON plan {tasks[], capability, agent, depends_on[], needs_approval, model_hint}.
- FR-A2 Validate plan (schema, no cycles, agents exist; else create/assign).
- FR-A3 Execute DAG with parallelism for independent tasks.
- FR-A4 Monitor; on failure retry, reassign, or re-plan.
- FR-A5 Accept mid-run interruption and revise remaining plan.
- FR-A6 Consolidate outputs into one deliverable with source references.

### B. Agent factory
- FR-B1 Create agent from natural language.
- FR-B2 Spec fields: name, role, persona/instructions, model config, tools, skills, memory path, permissions, output format.
- FR-B3 Stored as editable files (e.g. /agents/<id>.md or .yaml); hot-loaded, no code edits.
- FR-B4 Minimum 8 agents seeded (e.g. Chief of Staff, Researcher, Analyst, Strategist, Marketer/Writer, Developer, Reviewer/Verifier, Operations).

### C. Collaboration rooms
- FR-C1 Rooms with member agents, shared log, shared memory. Minimum 4 preset rooms.
- FR-C2 Message types: delegate, question, share, challenge, verify_request, result.
- FR-C3 Loop control: max delegation depth, max turns, token/cost budget, duplicate-request detection, escalate to human on limit.
- FR-C4 Parallel and sequential modes. Resume after interruption.

### D. Execution engine
- FR-D1 Visible plan for every complex request.
- FR-D2 Task record: id, agent, depends_on, status (pending, running, waiting_approval, succeeded, failed, cancelled, timed_out), started_at, completed_at, output, error, retries, needs_approval.
- FR-D3 Retry with backoff, timeouts, cancel (task or whole run), startup recovery of interrupted tasks, execution history.

### E. Memory
- FR-E1 Markdown files: agent, room, project, user preferences, decisions, task history.
- FR-E2 Provenance per entry: what, when, why, source (task/user/agent).
- FR-E3 UI to read/edit; edits take effect on the next run (files re-read, not cached stale).
- FR-E4 Survives restart (test required).

### F. Skills & tools
- FR-F1 Skill = folder with SKILL.md (name, description, when-to-use, steps, output format, required tools).
- FR-F2 Minimum 8 skills: Market Research, Competitor Analysis, Financial Modelling, Presentation Creation, Email Drafting, Code Review, Data Analysis, Lead Generation.
- FR-F3 Agents select and load skills dynamically by task.
- FR-F4 Tool registry (web search/fetch, file read/write, spreadsheet/data analysis with charts, GitHub, messaging, MCP client).

### G. Approvals
- FR-G1 Levels: Ask First, Controlled Access (allow-list + limits), Full Access.
- FR-G2 Action preview, approve/reject, per-tool permission, audit log (append-only), cancel.
- FR-G3 Rejected actions never execute (automated test with spy).
- FR-G4 Credentials from env/secret store only; never logged or shown.

### H. Integrations
- FR-H1 >= 3 real working integrations (suggested: GitHub, Slack or Notion, MCP server). Others (e.g. Gmail) may be mock but labelled.
- FR-H2 Integration Manager shows status: connected / not configured / MOCK.

### I. Scheduled workflows
- FR-I1 Cron/interval schedule, manual run, pause/resume, run history, failure report.
- FR-I2 Templates: competitor monitoring, weekly report, content calendar, repo monitoring, daily summary.

### J. Multi-model
- FR-J1 Providers: OpenAI-compatible, Anthropic, Google (optional), local (Ollama / any OpenAI-compatible URL).
- FR-J2 Per-agent model, task-based routing, fallback chain.
- FR-J3 Token and cost tracking per task/agent/run.
- FR-J4 MockProvider for offline/mock mode.

## 5. Non-functional
- Local run with one documented command; tested environment stated.
- Mock mode (`MOCK_MODE=true`) runs everything without keys, outputs tagged `[MOCK]`.
- Persistent storage (SQLite + Markdown/YAML files unless the repo already has a better fit).
- Tests for critical paths; structured logging; no secrets in repo.

## 6. Architecture (target)
```
UI -> API -> Chief of Staff -> Planner -> Task Engine (queue, DAG, retries, recovery)
                                   |            |
                              Room Manager   Agent Runtime -> Skill Loader
                                   |            |             Memory Service (MD files)
                                   +------> Permission Gate -> Tool Registry -> Integrations/MCP
                                                |
                                          Approval Queue + Audit Log
Model Router -> Providers (hosted/local/mock) + Cost Tracker
Scheduler -> Chief of Staff
```
Update with the real module names after the audit.

## 7. UI pages
Agent workspace; individual chat; multi-agent rooms; create agent; memory manager; skills & tools manager; task dashboard (plan/status/timeline); approval centre; integration manager; model configuration; scheduled workflows; execution history. Reuse existing UI.

## 8. Required demos (MeetUniversity; product lines: Aspirations, Study Abroad / University Applications, School Partnerships)
1. Market intelligence: delegated research, evidence, comparison table, opportunities, consolidated report.
2. Class 11 Aspirations campaign: audience research, strategy, concepts, 30-day calendar, sample assets.
3. Sales spreadsheet: real analysis, calculations, charts, recommendations (sample CSV created and disclosed as synthetic).
4. GitHub repo review: inspection, issues, prioritized improvements, plan, approval before any change.
5. Recurring competitor monitor: schedule, history, report.
6. Memory: teach preference, restart, verify, edit file, verify.
7. Human intervention: external action rejected, proof of non-execution.
Plus: failure-recovery demonstration. Save under /demos with LIVE/MOCK labels.

## 9. Acceptance criteria
Configurable agents >= 8; rooms >= 4; dynamic creation works; parallel execution works; individual + shared project memory work; skills >= 8; real integrations >= 3; 3 permission levels; scheduler works; approval centre works; execution history works; failure recovery demonstrated; 7 demos done.

## 10. Deliverables
README, docs/ARCHITECTURE.md, docs/FEATURE_AUDIT.md, docs/LIVE_VS_MOCK.md, docs/COSTS.md, docs/LIMITATIONS.md, docs/LICENSES.md, docs/TEST_EVIDENCE.md, /demos, /tests, 5–10 min demo video, GitHub repo link.

## 11. Final-evaluation readiness
Checklist: create agents from text; create room; one instruction; visible plan; real tool use; approval on sensitive action; mid-run interruption handled; memory edit respected; consolidated output. Rehearse with a fictional new business.

## 12. Risks
| Risk | Mitigation |
|---|---|
| Time | Backbone first; cut UI polish |
| Agent loops/cost | Depth/turn/budget limits, cost caps |
| Fake-looking demos | Real tools, labelled outputs, saved logs |
| LLM invalid JSON plans | Schema validation + repair retry |
| Integration auth delays | Pick GitHub PAT, Slack webhook/bot, and a simple MCP server first |
