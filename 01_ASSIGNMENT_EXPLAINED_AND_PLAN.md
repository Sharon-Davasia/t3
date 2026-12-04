# OpenCrewBot 2.0 — Assignment Explained + Build Plan

Graded assignment: "OpenCrewBot 2.0 — Build an Autonomous AI Workforce" (Edxso AI Engineer Intern screening). 48–72 hours.

## Part 1: The assignment in simple words

The big idea: You get an existing open-source app (OpenCrewBot) where several AI agents exist. You must upgrade it into a small "AI company": the user gives ONE big instruction, and a team of agents plans, splits the work, does it in parallel, asks the human before risky actions, remembers things, and returns one finished report.

- **Chief of Staff** = the manager. Reads the request, makes a task list, assigns agents, tracks progress, merges results.
- **Agents** = employees (Researcher, Analyst, Writer, Developer...). Users can create new ones by just typing a description.
- **Rooms** = meeting rooms where agents talk, delegate, and challenge each other (with limits so they don't loop forever).
- **Execution engine** = the to-do board: every task has an ID, owner, dependencies, status, retries, timeouts, history.
- **Memory** = Markdown files per agent / room / project / user. Humans can open and edit them. They must survive a restart.
- **Skills** = reusable instruction packs (Market Research, Email Drafting, Code Review...) that agents load when needed.
- **Approvals** = 3 modes (Ask First / Controlled / Full). Rejected actions must NEVER run.
- **Integrations** = at least 3 real ones (e.g. GitHub, Slack, Notion, Gmail, MCP). Be honest about which are real vs mocked.
- **Scheduled workflows** = "every Monday research competitors" with history, pause/resume, failure reports.
- **Multi-model** = many LLM providers, per-agent model, fallback, cost tracking. Nothing hard-coded to one provider.

The test business: **MeetUniversity** (product lines: Aspirations, Study Abroad / University Applications, School Partnerships). 7 demos: market research, marketing campaign, spreadsheet analysis, GitHub repo review, recurring monitoring, memory persistence, and a rejected approval.

**Disqualification list:** rebuilding from scratch, only changing the UI, fake/hard-coded demos, fake integrations, no memory, no execution engine, no approval enforcement, no failure handling.

**Final evaluation:** they give a NEW business problem live. You create agents + a room, give one instruction, the Chief of Staff plans, you interrupt with a new instruction, edit a memory file, and the system must adapt. Generality matters more than perfect demos.

**Honesty rule:** label everything LIVE or MOCK. Never present mock as live.

## Part 2: Scoring-driven priorities

| Area | Weight | Focus |
|---|---|---|
| Orchestration | 15% | Planner -> DAG of tasks -> parallel execution -> merge |
| Collaboration | 15% | Rooms, delegation, loop limits, resume |
| Task reliability | 15% | Retries, timeouts, cancel, recovery after crash |
| Source understanding | 10% | Written feature audit of the original repo |
| Memory | 10% | Markdown files, provenance, restart test |
| Skills/Integrations | 10% | 8 skills, 3 REAL integrations |
| Security/Approvals | 10% | Central permission gate, audit log |
| UX / Schedule / Quality | 15% | Clean dashboard, scheduler, tests |

Build order = backbone first (engine, gate, memory), features second, UI polish last.

## Part 3: Timeline (72 hours; compress if you have 48)

- **Phase 0 (0–4):** Fork, LICENSE + attribution, run locally, `docs/FEATURE_AUDIT.md`, `.env.example`, `MOCK_MODE`, `docs/LIVE_VS_MOCK.md` skeleton, root docs. git tag `baseline`.
- **Phase 1 (4–16):** Backbone — Model layer (J), Task engine (D), Permission gate (G).
- **Phase 2 (16–32):** Intelligence — Chief of Staff (A), Agent factory (B), Rooms (C), Memory (E), Skills (F).
- **Phase 3 (32–44):** 3 real integrations (H) + Scheduler (I).
- **Phase 4 (44–56):** UI pages (task dashboard, approvals, memory, skills, schedules...).
- **Phase 5 (56–66):** 7 MeetUniversity demos + tests.
- **Phase 6 (66–72):** Docs + 5–10 min video.

Rule: if behind schedule, cut UI polish, never cut the engine, the approval gate, or memory.

## Part 4: Demo + test checklist

- [ ] D1 Market intelligence report (parallel research, comparison table, evidence links)
- [ ] D2 Class 11 Aspirations campaign + 30-day calendar
- [ ] D3 Real spreadsheet analysis (synthetic CSV, disclosed; real calculations + charts)
- [ ] D4 GitHub repo inspection + dev plan, approval before changes
- [ ] D5 Recurring competitor monitor with 2+ runs in history
- [ ] D6 Teach preference -> restart -> verified -> edit file -> verified
- [ ] D7 External action -> reject -> proof it did not run (audit log + no side effect)
- [ ] Failure recovery: kill the app mid-task, restart, task resumes/retries
- [ ] Final-eval rehearsal: brand-new business, new agents, new room, interrupt mid-run, edit memory

## Part 5: Module prompts

One module at a time (P0 audit → P12 demos/docs), run the app and tests after each. See `CLAUDE.md` for the module list and build order; the full per-module prompts live in the original plan and are summarized in CLAUDE.md's "Build order" and PRD section 4.

## Part 6: Common traps

- Don't hard-code demo outputs (final evaluation uses a new business).
- Don't skip the permission gate "for now" (retrofit is painful).
- Don't call APIs directly from agents; always go through the gate.
- Don't let agents talk forever: always set limits.
- Don't claim an integration is live unless you called the real API.
- Commit small and often; tag a working version before big refactors.
