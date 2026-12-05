MODE: MOCK-MODEL (scripted mock model; no LLM key configured)
WEB: REAL (web_search via DuckDuckGo/Wikipedia APIs, web_fetch real HTTP, GitHub via api.github.com; storage, task engine, gate, memory, scheduler are real local components)

# Failure recovery — real demonstration (2026-11-28)

Environment: mock model (no LLM key), real SQLite persistence, real task engine.
`MOCK_TASK_DELAY_MS=8000` widened each task's "running" window so the crash
lands mid-task deterministically. All timestamps are local.

## 1. Task killed mid-flight → recovered on restart

- Run `dedaf433` ("Research the study abroad consulting market and write a
  positioning note"). After ~10s one task was running and the server process
  was force-killed:
  - `01-mid-crash.json`: `succeeded | running ("Draft the deliverable sections") | pending`
  - Kill at 18:24:09 (`taskkill /F` on the node process, port 3000).
- Restart `pnpm dev` (no delay env). Boot ran `recoverTasks()`
  (`running → pending`, retries preserved) and `resumeInterruptedRuns()`
  re-drove the run in the background.
- `02-after-restart.json`: all three tasks `succeeded`, run status `done`.

## 2. Approval parked → survives restart → approved → completes

- Run `765dfa1f` ("Research our competitor pricing and post the summary to the
  announcements channel"). The plan flagged the publish step `needs_approval`,
  so the task parked in `waiting_approval`. Server killed with the task parked:
  - `03-parked-before-crash.json`: research `succeeded`, publish `waiting_approval`
- After restart the parked task was still `waiting_approval`
  (`04-parked-after-restart.json`) — the approval queue is persisted in SQLite,
  not in memory.
- The person approved it via `POST /api/tasks {approved: true}`
  (`05-parked-approved-after-restart.json`): all tasks `succeeded`, run `done`.

## 3. Test coverage

`tests/task-engine.test.ts > recovers mid-flight tasks after a simulated crash
and re-drives them` covers the same path in CI: a task written as `running` is
re-queued by `recoverTasks()` and the run finishes via `resumeInterruptedRuns()`.
