# Live vs Deterministic vs Explicit `[MOCK]` Matrix

Nexora **never** presents simulated outputs, env-key presence, or unverified pricing as live facts. Below is the exact status observed during the **2026-12-05** sandbox verification.

| Capability | Status in Sandbox | Why / How Verified | How to Enable Live Mode Locally |
| --- | --- | --- | --- |
| **SQLite Schema v7 & Persistence** | 🟢 **REAL** | File-backed `data/opencrewbot.db` (WAL mode) | Always active |
| **DAG Execution, Waves & `AbortSignal`** | 🟢 **REAL** | Live Next.js server + 93/93 Vitest tests | Always active |
| **Mid-Run Revision & Superseded Filtering** | 🟢 **REAL** | `PATCH /api/runs` (Demo D2) + unit tests | Always active |
| **4-Format Deliverable Exports** | 🟢 **REAL** | `.md`, `.json`, `.csv`, `.slides.md` generated via `/api/runs/[id]/export` | Always active |
| **YAML Agent Factory & Escalation Ceiling** | 🟢 **REAL** | 9 YAML specs + preview + `full` rejected (`400/403`) | Always active |
| **Markdown Memory, OCC (`409`) & Redaction** | 🟢 **REAL** | Atomic `0o600` files in `data/memory/` (Demo D6) | Always active |
| **CSV/TSV/XLSX Analyzer & SVG Charts** | 🟢 **REAL** | Synthetic funnel dataset (`24` rows, 3 SVG charts, Demo D3) | Always active |
| **Fail-Closed Permission Gate & Audit Log** | 🟢 **REAL** | SHA-256 `argsHash`, single-use CAS, rejected Notion write = 0 calls (Demo D7) | Always active |
| **Recurring Clock-Triggered Scheduler** | 🟢 **REAL** | Fired `occurrenceKey: b889f5ab:...` automatically after ~5s (Demo D5) | Always active |
| **SSE Live Reactivity (`/api/events`)** | 🟢 **REAL** | Verified `HTTP 200 text/event-stream` | Always active |
| **Localhost / Host Proxy Guard** | 🟢 **REAL** | `curl` verified: unallowlisted host → `403`, localhost & preview host → `200` | Always active |
| **GitHub Integration (Read-Only)** | 🟢 **LIVE VERIFIED** | Real HTTPS call to `api.github.com/rate_limit` (`265ms`, `4986/5000`) & `Studio1-OSS/OpenCrewBot` | Set `GITHUB_TOKEN` (already live in sandbox w/ `NODE_EXTRA_CA_CERTS`) |
| **Notion Integration** | 🟡 **CODE REAL / UNKEYED** | `not_configured` in sandbox; approval gate & rejection verified with 0 remote calls | Set `NOTION_TOKEN` + disposable `NOTION_PAGE_ID` in `.env`, click **Verify** |
| **Slack / Composio Integrations** | 🟡 **CODE REAL / UNKEYED** | `not_configured` in sandbox | Set `SLACK_BOT_TOKEN` / `COMPOSIO_API_KEY`, click **Verify** |
| **MCP Servers (HTTP & Bounded Stdio)** | 🟡 **CODE REAL / OPT-IN** | Path-restriction & transport validation verified in unit tests | Set `NEXORA_ALLOW_STDIO_MCP=1` & `NEXORA_MCP_ALLOWED_DIRS` or register HTTP MCP URL |
| **Web Search / Fetch (SSRF-guarded)** | 🟡 **OUTBOUND RESTRICTED** | SSRF IP blocking unit-tested; sandbox egress allowlist permits GitHub/npm/PyPI only | Unrestricted internet on local workstation |
| **LLM Inference (D1, D2, D8 prose)** | 🔵 **EXPLICIT `[MOCK]`** | Zero LLM API keys configured in sandbox env. UI header explicitly displays mock badge. | Set any 1 key (`GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY`, `NEBIUS_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `OLLAMA_BASE_URL`) |
| **Silent Live → Mock Fallback** | 🚫 **FORBIDDEN** | When a live provider fails, Nexora tries configured live fallbacks and then raises an explicit error — **never** silently substitutes mock output. | Verified in `tests/model-fallback.test.ts` & `tests/nexora-hardening.test.ts` |
