# LIVE_EVAL_RUNBOOK.md — final-evaluation runbook (9 steps, new business)

The evaluators give a **new** business problem. Everything below is UI-first, API as backup. No code edits are ever needed. Sample phrasings use a fictional *D2C coffee-subscription* business — swap in the real one.

## 0. Before they start (2 min)
- `pnpm preflight` → expect all PASS. `pnpm dev` → open http://127.0.0.1:3000.

## 1. Create the required agents (from text)
- UI: Work → **Team** → "Describe a new teammate" → e.g. *"A market researcher called Bean Scout who researches the D2C coffee subscription market, competitors and pricing, always with sources."* → Create agent. Repeat for a strategist and a critic.
- API: `POST /api/agents {"description": "…"}`
- Check: agents appear instantly (spec file in `/agents/`), no restart.

## 2. Create a room
- UI: sidebar → + → New room → add the new agents → create.
- API: `POST /api/rooms {"name": "…", "memberIds": [...], "responder": "lead", "mode": "parallel"}`

## 3. Give ONE complex instruction
- UI: Work → **Tasks** → paste the whole business ask (goal + competitors + deliverables + *"produce one consolidated brief"*).
- API: `POST /api/runs {"instruction": "…", "conversationId": "room:<id>"}`

## 4. Visible plan
- The plan appears immediately (`source: model`). If the LLM is unreachable the heuristic planner runs — say it's the mock fallback, then check `.env`/preflight.

## 5. Delegation + parallel execution
- Tasks with no `depends_on` run **in parallel** (max 3). Watch statuses on the task dashboard; each task's chat stream is in `run:<id>`.

## 6. Real tools
- Research tasks call `web_search`/`web_fetch` (real URLs in outputs); Data Analyst tasks use `analyze_data`; GitHub/Notion/MCP when the instruction names them.

## 7. Approvals
- Anything that would act outside the machine parks in **waiting_approval** → Work → **Approvals** → Approve once / Reject. Rejected = task cancelled + audit row "did NOT run".
- API: `GET /api/approvals?status=pending` → `POST /api/approvals {"id", "approved"}`

## 8. Mid-run interruption
- Work → Tasks → open the run → "Interrupt with a new instruction" → send the pivot (e.g. *"Pivot: premium tier only; drop the content plan and compare pricing tiers instead"*).
- API: `PATCH /api/runs {"runId", "instruction"}` — remaining plan is re-planned from completed work.

## 9. Memory edit (theirs) + consolidated output
- Work → **Memory** (or the agent's Memory tab / the raw file) → add e.g. *"every brief must open with the tagline 'Beans on repeat.'"* while tasks run → the **next** task/consolidation respects it (files re-read every run, no cache).
- Final task card + run show the **consolidated deliverable**.

## Troubleshooting
| Symptom | Fix |
|---|---|
| 429 / quota errors | Automatic: fallback chain gemini-3-flash → flash-lite → Groq. If all exhausted, say so honestly; `MOCK_MODE` runs the engine end-to-end. |
| Notion 404 | Share the page with the integration (Notion → page → ⋯ → Connections → add the integration). |
| MCP server not starting | `npx -y @modelcontextprotocol/server-filesystem <abs dir>` standalone first; app transport is **stdio** (`POST /api/connections/mcp {transport:"stdio", command:"npx", args:[...]}`); port 8008 gateway optional. |
| Port 3000 stuck | Windows: `for /f "tokens=5" %a in ('netstat -ano ^| findstr :3000 ^| findstr LISTENING') do taskkill /F /PID %a` |
| A run stuck in `running` | It self-recovers on restart, or `POST /api/runs {"runId"}` to re-drive. |
| Agent replies feel generic | Check the agent's MEMORY.md is non-empty; memory is injected every turn. |
