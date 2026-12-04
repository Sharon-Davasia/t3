# LIMITATIONS.md — honest gaps (2026-11-28)

1. **Gemini free-tier daily quota (20 req/day on gemini-3-flash)** — the primary exhausts quickly during heavy runs; the `gemini-flash-lite-latest` fallback carries the load automatically (which doubles as the live fallback proof), but a paid tier or a second provider key removes the ceiling. Model names live in `agents/*.yaml` config, verified against Google's models endpoint 2026-11-28.
2. **Slack not configured** — real client exists (ask-first classified) but no token was supplied; GitHub + Notion + MCP are the three proven live integrations.
3. **DuckDuckGo search is brittle** — it often serves a bot challenge; the tool falls back to Wikipedia's API. `TAVILY_API_KEY` upgrades quality; long queries are shortened to their first 8 words.
5. **No hard cost cap** — usage is tracked and displayed, but a run-level budget ceiling is not enforced in the engine (room budgets are).
6. **Single-process assumption** — in-memory runtimes/sessions/executor are `globalThis`-cached (per baseline design); fine locally, not multi-instance.
7. **Room runs don't resume mid-queue after a crash** — chat room hand-offs restart from the transcript; only orchestrated runs (task engine) recover. Baseline behaviour, documented.
8. **Windows-first** — developed on Windows; the baseline targets macOS/Linux. Path handling uses `node:path` throughout, but Windows was the only verified OS.
9. **No auth** — loopback-only, per baseline. Not exposed to networks as-is.
10. **Mock planner is keyword-based** — in mock mode plans come from a deterministic heuristic (labelled `[MOCK]`), so unusual phrasings may produce generic plans until a real key is set.

11. **MCP over HTTP**: the app's Mastra client listed 0 tools via a streamable-HTTP gateway; the **stdio** transport (official @modelcontextprotocol servers via npx) is the shipped, verified path.

12. **Groq fallback intermittent (2026-11-29)**: the Groq API started returning HTTP 403 "Access denied" from this network (it worked earlier the same day - the model was verified live). The key may be network-gated or rate-limited; the fallback chain degrades gracefully since the two Gemini models are tried first. `pnpm preflight` reports Groq PASS/FAIL before a demo.
