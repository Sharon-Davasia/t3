# DEMO_GUIDE.md

Reproduce every demo: `pnpm dev` in one terminal, `node scripts/run-demos.mjs` in another (or run each: `node scripts/run-demos.mjs D3`). Outputs land in `/demos` with `MODE:`/`WEB:` headers. For a deterministic crash demo use `MOCK_TASK_DELAY_MS=8000 pnpm dev` and see `demos/failure-recovery.md`.

UI path for each demo (Work = clipboard icon in the sidebar): D1/D2/D4 → Work → Tasks → type instruction → watch plan; approvals pop in Work → Approvals (or inline on the task card); D3 → `POST /api/uploads` + `PUT /api/uploads` (or the file is already at `demos/D3-sales-analysis/`); D5 → Work → Schedules → Run now; D6 → chat "remember …" + Work → Memory edit; D7 → Work → Approvals → Reject, then Work → Audit log.

## Video script (≈7 minutes)

1. **0:00–0:40 — Setup & honesty.** `pnpm dev`, open localhost:3000. Point at `.env.example`: every key optional; without a key the app is honest about MOCK-MODEL. Show `docs/LIVE_VS_MOCK.md` registry.
2. **0:40–1:40 — Team & specs.** Work → Team: type "A social media analyst who tracks engagement metrics and reports weekly summaries" → agent created, spec file `agents/*.yaml` opens in any editor; hit "Reload spec files" — no restart, no code edits. Show the 8 seeded agents + 4 preset rooms in the sidebar.
3. **1:40–3:00 — One instruction → plan → parallel work (D1).** Work → Tasks: "Research the online test-prep market for MeetUniversity, analyse our sales sheet, and draft a campaign outline". Show the live plan: research task runs the **real** web_search (Wikipedia/DuckDuckGo URLs in the output), independent tasks parallel, consolidation merges. Open the deliverable.
4. **3:00–3:50 — Spreadsheet (D3).** Show `synthetic-sales.csv` (labelled synthetic), the exact sums in `analysis.json`, and the SVG chart at `/api/charts/demo-sales-sum-by-product.svg`.
5. **3:50–4:50 — Approvals (D7).** Start "…post the summary to the announcements channel" → task parks `waiting_approval` → Work → Approvals → **Reject** → task cancelled, audit log shows "did NOT run", nothing was posted. Approve a D2-style task to show the allow path.
6. **4:50–5:50 — Memory (D6).** Chat: "remember that I like short answers" → open the bot's memory file (provenance: what/when/why/source) → **kill the server, restart** → memory intact → edit the file by hand in Work → Memory → next reply respects it (files re-read every run).
7. **5:50–6:50 — Failure recovery.** With `MOCK_TASK_DELAY_MS=8000`: start a run, `taskkill` the server mid-task, restart → task re-queued, run completes. Then approval-parked task surviving restart. Show `demos/failure-recovery.md`.
8. **6:50–7:30 — Schedules, integrations, audit.** Work → Schedules: competitor monitor, Run now, history (22 runs). Integrations page: LIVE / NOT_CONFIGURED / MOCK badges. Audit log: append-only trail. Close on the cost tracking (Models & cost tab) and `git log` showing small, tagged commits.
