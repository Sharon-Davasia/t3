# VIDEO_CHECKLIST.md — 10-minute recording script

Prep (before recording): `pnpm preflight` → all PASS; `pnpm dev` running; browser at http://127.0.0.1:3000; Notion page open in another tab; screen recorder on. If a **quota error** appears on any live call, say: *"the free-tier daily quota triggered the automatic fallback to the next model — the run continues"* (that's a feature, show it).

| Min | Scene | Exact actions | Expected result | Fallback line |
|---|---|---|---|---|
| 0:00–0:30 | Intro | Show README + `docs/LIVE_VS_MOCK.md`. Say: "fork of Studio1-OSS, extended into an AI workforce — everything labelled LIVE vs MOCK." | — | — |
| 0:30–1:00 | Setup proof | Terminal: `pnpm preflight` | 7+ PASS lines, values never printed | "GitHub token optional — public reads work without it" |
| 1:00–2:00 | Live plan + parallel (D1) | Work → Tasks → type: *"Research the online test-prep market for MeetUniversity, compare two competitors with pricing, and produce a market intelligence report with a comparison table and three opportunities."* → Start a run | Plan appears instantly (`source: model`), research + strategy tasks run **in parallel**, real URLs in outputs, deliverable at the end | Same, on fallback model |
| 2:00–2:40 | Spreadsheet (D3) | Show `demos/D3-sales-analysis/synthetic-sales.csv` (labelled synthetic) + `analysis.json` + open `/api/charts/demo-sales-sum-by-product.svg` | Exact sums per segment + SVG chart | "computation is real; the data is disclosed synthetic" |
| 2:40–3:40 | Approvals — approve (D2) | Tasks → start: *"…30-day content calendar with one post per day…"* → task parks **waiting_approval** → Approve | Task resumes and completes | "approval queue is persisted — survives restart" |
| 3:40–4:40 | Approvals — reject (D7) + Notion | Terminal: `node scripts/run-demos.mjs D7` (or Work → queue a Notion append → Reject). Show Notion page tab | Audit log: `rejected — the action did NOT run`; Notion page byte-identical | "the write never reaches api.notion.com" |
| 4:40–6:00 | Crash + recovery | Terminal with `MOCK_TASK_DELAY_MS=8000 pnpm dev`. Start any run → `taskkill /F /PID <pid>` while a task is **running** → restart `pnpm dev` → Work → Tasks | Task re-queued, run completes; then show `demos/failure-recovery.md` (approval also survived restart) | — |
| 6:00–7:00 | Memory (D6) | Chat: *"remember that when writing reports always lead with an executive summary"* → open the bot's MEMORY.md (provenance!) → ask *"how should you write reports?"* → **edit the file** → ask again | Reply changes to respect the correction (real model) | — |
| 7:00–8:00 | Integrations | Work → Integrations (GitHub LIVE / Notion LIVE / MCP LIVE / Gmail MOCK). Terminal: `cat demos/integrations/mcp.md` + the Notion page showing the appended block | 3 real integrations, one MOCK | — |
| 8:00–9:00 | Schedules | Work → Schedules → "Competitor monitoring" → **Run now** → history (20+ runs) | New run appears; report cites real URLs | — |
| 9:00–9:40 | Unseen business | Show `demos/rehearsal.md`: agents from text, room, one instruction, mid-run interruption + memory edit, deliverable opening with "Beans on repeat." | "No code was edited — this is the generality proof" | — |
| 9:40–10:00 | Close | `git log --oneline -5`, `docs/TEST_EVIDENCE.md` | — | — |
