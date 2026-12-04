# TEST_EVIDENCE.md — real output, captured 2026-11-28

## Test suite (`pnpm test`, 12 files / 76 tests, all passing)

```
✓ tests/model-router.test.ts (16) — provider refs, chains, costs, MOCK_MODE, provider status
✓ tests/model-fallback.test.ts (2)
   ✓ uses the fallback when the primary provider fails
✓ tests/task-engine.test.ts (7)
   ✓ runs independent tasks concurrently (wall-clock assertion)
   ✓ retries failures with backoff and then succeeds
   ✓ marks a task timed_out when retries are exhausted
   ✓ cancels a run: queued tasks never start and results are discarded
   ✓ parks needs-approval tasks, runs them when approved, cancels when rejected
   ✓ recovers mid-flight tasks after a simulated crash and re-drives them
✓ tests/permission-gate.test.ts (9)
   ✓ rejected actions never execute (FR-G3, spy test) — spy tool called zero times when rejected; audit proves it
✓ tests/rooms.test.ts (5) — runaway loop stops at turn limit, duplicate detection, budget stop, depth cap
✓ tests/orchestrator.test.ts (8)
   ✓ plans, runs tasks in parallel, interrupts, re-plans, and delivers
✓ tests/memory.test.ts (5) — provenance format, redaction, manual-edit pickup, restart via file
✓ tests/agent-factory.test.ts (4) — seed specs parse (8+), hot-load edit applies, NL creation
✓ tests/skills.test.ts (8) — 8 skills parse, auto-selection, exact grouped calculations, real SVG chart
✓ tests/integrations.test.ts (4) — honest statuses, write tools ask-first, real GitHub API call (skips offline)
✓ tests/web-fetch.test.ts (4) — real web_fetch + real keyless search
✓ tests/scheduler.test.ts (4) — recurrence math, due firing, pause, manual run, history

Test Files  12 passed (12)      Tests  76 passed (76)      Duration ~17.5s
Typecheck: 0 errors             Lint: 0 errors
```

## Demos (`node scripts/run-demos.mjs` → `/demos`, every file starts with MODE/WEB header)

| Demo | Result | Key evidence |
|---|---|---|
| D1 market intelligence | run `done` | research task output contains real results: `{"provider":"wikipedia","results":[{"title":"Racial achievement gap in the United States","url":"https://en.wikipedia.org/wiki/Racial_achievement_gap_in_the…"}]}` — real tool call, mock-model narration |
| D2 campaign + approval | run `done` (3 tasks) | publish step parked `waiting_approval` → person approved mid-run (`approval-decision.json`) → succeeded |
| D3 spreadsheet | exact sums: Study Abroad $52,500 · School Partnerships $75,800 · Aspirations $47,640 | real computation over disclosed synthetic CSV + SVG chart at `/api/charts/demo-sales-sum-by-product.svg` |
| D4 GitHub | LIVE API reads: Studio1-OSS/OpenCrewBot, 20 stars | `repo-live.json` (repo metadata + 5 recent commits); improvement plan from mock run |
| D5 competitor monitor | 22 runs in schedule history | latest run research cited real Wikipedia URLs (Byju's); pause/resume + run-now exercised |
| D6 memory | taught via chat → file written w/ provenance → hand-edit saved | `step1-taught.json`, `step2-hand-edited.md`; restart persistence proven by `tests/memory.test.ts` + the real restart below |
| D7 rejected approval | task `cancelled`, **no output, no external call** | `02-rejected.json`: `finalTaskStatus: cancelled`, audit rows `did NOT run` |

## Failure recovery (real restarts — see `demos/failure-recovery.md`)

- Run `dedaf433`: task `running` → server force-killed → restart → task re-queued and re-ran → run `done` (`01-mid-crash.json`, `02-after-restart.json`).
- Run `765dfa1f`: task parked `waiting_approval` → server killed → **still parked after restart** → approved → run `done` (`03…05` JSON files).
- CI equivalent: `tests/task-engine.test.ts > recovers mid-flight tasks after a simulated crash`.

## Mock-mode honesty

All demo headers read `MODE: MOCK-MODEL … WEB: REAL`. The scripted model's narration is mock; the search/fetch/GitHub calls, SQLite persistence, task engine, permission gate, audit log, memory files and scheduler are real components running locally. Nothing was labelled LIVE without a real external call.


## Live-credentials era (2026-11-28, Google Gemini + Notion + MCP)

- `pnpm exec tsc --noEmit` → 0 errors; `pnpm lint` → 0 errors; `pnpm test` → 76/76.
- Live chat turn: `google/gemini-3-flash-preview`, usage 3,484 in / 434 out (real tokens).
- Live planning: `plan source: model` in D1/D2/D4/rehearsal (zod-validated JSON; repair-retry path present).
- Forced-failure fallback: gemini-3-flash hit its free-tier daily quota → every subsequent run was served by the `gemini-flash-lite-latest` fallback (live, not simulated).
- Integrations (all through the gate + audit): GitHub reads (`demos/integrations/github.json`), Notion read + approve-append (blocks 0→1) + reject (page unchanged, rejected text absent) (`demos/integrations/notion.json`), MCP filesystem stdio — 16 tools, gated write: file absent → approved → file created → audit "executed" (`demos/integrations/mcp.md`).
- Demos re-run LIVE: D1 (5 tasks, all succeeded, real URLs), D2 (done), D4 (done, 4 tasks), D5 (26 schedule runs; latest all succeeded), D7 (Notion reject, page byte-identical).
- D6 live: agent reply before/after hand-corrected memory differs exactly as corrected (step6-reply1/2.json).
- Unseen-business rehearsal: coffee subscription — NL agents, room, LLM plan (2 parallel tasks), mid-run memory edit + interruption, consolidated brief opening with the mid-run tagline (`demos/rehearsal.md`).
- Engine fixes found and tested by live use: plan-key→task-id remap regression test, deadlock on failed deps, parking race — all covered in `tests/task-engine.test.ts` + `tests/orchestrator.test.ts` (76/76).

## Close-out addendum (2026-11-29)
- Model-defaults migration verified live: Scout + Chief of Staff reply on `google/gemini-3-flash-preview` with real tokens and no mock text on fresh threads (`demos/model-defaults-verification.json`). Regression test added (77/77).
- UI fixes verified in-browser: LIVE/MOCK chip next to the model, room/MCP duplicate cleanup, hydration warning suppressed.
- 4 screenshots captured into docs/screenshots/ and embedded in README.
- Groq fallback: verified live earlier (qwen3.8-27b), later HTTP 403 from this network - see LIMITATIONS #12.
