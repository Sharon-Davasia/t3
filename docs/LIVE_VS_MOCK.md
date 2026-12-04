# LIVE_VS_MOCK.md — honest status (verified 2026-11-28 with credentials)

| Feature | Status | Evidence |
|---|---|---|
| Model calls (Google Gemini) | **LIVE** — `google/gemini-3-flash-preview` primary, `google/gemini-flash-lite-latest` fallback; real tokens recorded | chat turn 2,415 in/17 out; every `MODE: LIVE` run in `/demos`; live fallback proof: primary's daily-quota failure → fallback served all later runs |
| Chief of Staff planning | **LIVE** — LLM produces the JSON plan (zod-validated, repair-retry); heuristic planner is only the no-key fallback | `plan source: model` in demos/D1, D2, D4, rehearsal |
| Web search / fetch | **LIVE** (tool, not integration) | real URLs in D1/D5 task outputs; `tests/web-fetch.test.ts` |
| GitHub | **LIVE** integration | `demos/integrations/github.json` (repo + issues via api.github.com) |
| Notion | **LIVE** integration: page read; append through the gate — approve → block added (0→1), reject → page unchanged | `demos/integrations/notion.json`, `notion.md` |
| MCP | **LIVE** integration: official filesystem server (stdio), 16 tools; gated write (file absent → approve → file created) + audit row | `demos/integrations/mcp.md` |
| Task engine / scheduler / memory / audit | **LIVE local components** (SQLite + Markdown) | `/demos`, 76 tests |
| Spreadsheet analysis | **LIVE computation over disclosed synthetic data** | `demos/D3-sales-analysis/` |
| Gmail | **MOCK/absent** — no OAuth; honestly labelled | Integrations page |
| Browser (Browserbase) | **NOT_CONFIGURED** (real code, no key) | baseline |
| Composio apps | **NOT_CONFIGURED** (no key) | baseline |

**Integration count (PRD H): 3 real — GitHub, Notion, MCP.** Web search/fetch is a tool and is not counted as an integration. Gemini quota note: free tier = 20 requests/day on gemini-3-flash; the model name lives in `agents/*.yaml` config (verified against Google's models endpoint 2026-11-28).
