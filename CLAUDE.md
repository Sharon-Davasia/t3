# CLAUDE.md — OpenCrewBot 2.0

## Project
Extending the MIT-licensed OpenCrewBot (fork of Studio1-OSS/OpenCrewBot) into an autonomous AI workforce. Full requirements: `PRD.md`. Plan and prompts: `01_ASSIGNMENT_EXPLAINED_AND_PLAN.md`. Agent roles: `AGENTS.md`.

## Project stack (discovered during audit)
Next.js 16 (App Router, React 19, Tailwind 4, TypeScript), Mastra harness (`@mastra/core` AgentController per bot), libsql/SQLite storage (`data/opencrewbot.db`, `data/mastra.db`), pnpm. Server code in `src/lib/server/`, API routes in `src/app/api/`, chat UI in `src/components/`. Mock model built in (`src/lib/server/mock-model.ts`). See `docs/FEATURE_AUDIT.md`.

## Prime rules
1. EXTEND, don't rewrite. Read existing code before changing it. Preserve existing features, structure, LICENSE and attribution.
2. First task in a fresh session: read PRD.md, then inspect the repo. Do not assume its stack; discover it (package files, entry points, folders) and follow its language, framework, and conventions.
3. Never hard-code demo outputs. The system must work on an unseen business problem.
4. Never present mock output as live. Tag mock outputs `[MOCK]`; keep `docs/LIVE_VS_MOCK.md` current.
5. Every external or sensitive action goes through the single PermissionGate. No direct tool/API calls from agents.
6. A rejected action must never execute. Test it.
7. Secrets only from environment variables / `.env` (gitignored). Maintain `.env.example`. Never log or print secrets.
8. Don't hard-code an LLM provider or model name in business logic; use the Model Router and config.
9. Every long-running thing needs a timeout, a retry limit, and a cancel path. Agent conversations need depth/turn/budget limits.
10. State must be persistent and restart-safe.

## Workflow
- Work in small steps matching the PRD modules (A–J). One module per branch/commit series.
- Before coding a module: state a short plan (files to touch, tests to add).
- After coding: run the app and the tests; fix failures; then summarize what changed and what is LIVE vs MOCK.
- Commit often with clear messages (`feat(module-d): task recovery on startup`).
- If requirements are ambiguous, choose the simplest option consistent with PRD.md, note the assumption in `docs/DECISIONS.md`, and continue.
- Don't add heavy dependencies without need; record any new dependency, its license, and cost in `docs/LICENSES.md` / `docs/COSTS.md`.

## Build order
Audit -> Model layer -> Task engine -> Permission gate -> Chief of Staff -> Agent factory -> Rooms -> Memory -> Skills -> Integrations -> Scheduler -> UI -> Demos/tests -> Docs.

## Conventions
- Follow the repo's existing code style and linter settings.
- Config-driven: agents in `/agents`, skills in `/skills`, memory in `/memory` (Markdown), schedules and tasks in the DB. Adding an agent or skill must need zero source edits.
- Memory entry format:
  ```
  ## <short title>
  - remembered: <fact>
  - when: <ISO timestamp>
  - why: <reason / trigger>
  - source: <user | task-id | agent-id>
  ```
- Plans are JSON validated by schema: `{tasks:[{id, title, capability, agent, depends_on[], needs_approval, model_hint}]}`.
- Task statuses: pending, running, waiting_approval, succeeded, failed, cancelled, timed_out.
- Permission levels: `ask_first`, `controlled`, `full`.
- Audit log is append-only and records: time, agent, tool, args preview, decision, decided_by, result.

## Testing (must exist and pass)
- Rejected approval -> action spy never called.
- Kill process mid-task -> restart -> task recovered/retried.
- Memory written -> restart -> still present; manual file edit -> next run uses it.
- Delegation loop -> stopped by limits and escalated.
- Independent tasks run concurrently (timing or ordering assertion).
- Provider failure -> fallback model used.
- Invalid LLM plan JSON -> repaired or safely failed.
- Mock mode runs end-to-end with no API keys.

## Don'ts
- Don't delete or rebrand existing features just to simplify.
- Don't swallow errors silently; record them on the task.
- Don't invent integrations. If an API isn't actually called, it is MOCK.
- Don't commit secrets, large generated files, or node_modules / venv.
- Don't skip tests to "save time".

## Definition of done (per module)
Works in the UI or API, persisted, covered by a test, documented in README/ARCHITECTURE, labelled LIVE/MOCK, and doesn't break existing features.

## Commands
- Install: `pnpm install`
- Run: `pnpm dev` (http://localhost:3000, binds 127.0.0.1)
- Production: `pnpm build && pnpm start`
- Test: `pnpm test` (vitest, `tests/`)
- Lint: `pnpm lint` ; typecheck: `pnpm exec tsc --noEmit`
- Mock mode: default when `NEBIUS_API_KEY` is unset (no keys needed). Force with `MOCK_MODE=true`.
- Node: 22.13+ required (developed on 24); pnpm 11.
