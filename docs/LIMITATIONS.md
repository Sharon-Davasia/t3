# Known Limitations, Non-Public Security Model & Failure Modes

1. **Imported Snapshot vs Genuine GitHub Fork**
   - `Sharon-Davasia/t3` reports `isFork: false` on GitHub. Push `arena/f6f81d40-t3` onto a genuine fork of `Studio1-OSS/OpenCrewBot` before final assignment submission (`README.md` §4).

2. **Single-Owner Local Security Model (No User Auth)**
   - Inherited from OpenCrewBot: there is no login screen, multi-tenant RBAC, or session cookie. **Never deploy directly to the public internet without an authenticating reverse proxy and TLS.** Local safety relies on loopback binding (`127.0.0.1`) and `src/proxy.ts` (`Host`/`Origin`/`Sec-Fetch-Site` validation).

3. **Unverified Live LLM & Notion Tokens Inside This Sandbox**
   - This sprint verified live HTTPS connectivity to `api.github.com`, but had no LLM API keys and no `NOTION_TOKEN` env var. Accordingly, D1/D2/D8 prose ran in explicit `[MOCK]` mode, and Notion live page read/write awaits a disposable user token.

4. **Fresh UI Screenshots & Demo Video Pending**
   - `chromium`/`playwright` and `ffmpeg` are not installed in this sandbox. Inherited dark-theme screenshots were archived (`archive/inherited-evidence/screenshots/`) and inherited `docs/demo-video.mp4` was removed from the working tree so outdated footage is never mistaken for Nexora. Record fresh media using `docs/VIDEO_CHECKLIST.md`.

5. **Heuristic Planning Mode Limitations**
   - Without a live LLM key, `orchestrator.ts` falls back to its explicit `"heuristic"` task planner (tagged clearly in run metadata). Heuristic decomposition works well for generic multi-stage goals but lacks semantic nuance compared to `"live_llm"` planning.

6. **Uncancellable In-Flight External HTTP Writes**
   - Once an approved outbound HTTP mutation (e.g., creating a GitHub issue or appending a Notion block) leaves the socket, `AbortSignal` stops waiting locally but cannot guarantee the remote server did not commit the write. Nexora records the action's `idempotencyKey` as **`ambiguous`**, refuses to blindly retry it, and surfaces **Confirm Succeeded / Confirm Not Applied** buttons in the Execution Canvas Task Inspector.

7. **XLSX Parser Scope**
   - `src/lib/server/analyze.ts` parses standard single/first-sheet OOXML `.xlsx` workbooks (`sharedStrings.xml` + `sheet1.xml`) using Node's built-in `zlib` without adding heavy third-party native dependencies. Complex formulas, pivot tables, encrypted workbooks, or legacy `.xls` binaries should be exported to `.csv` first.

8. **Bounded Local Stdio MCP Is Opt-In**
   - Spawning local MCP subprocesses requires explicit operator opt-in (`NEXORA_ALLOW_STDIO_MCP=1`) and explicit root confinement (`NEXORA_MCP_ALLOWED_DIRS`). Only allowlisted filesystem directories may be accessed.

9. **Turbopack Static-Analysis Warnings (Non-Blocking)**
   - `pnpm build` emits 4 informational warnings for configurable paths (`OPENCREWBOT_AGENTS_DIR`, `OPENCREWBOT_SKILLS_DIR`) in `config.ts` and `skills.ts`. They are intentional so users and tests can override directories cleanly without touching source code.

10. **Timezone Representation in Scheduler**
    - All schedule calculations (`nextRunAt`, `occurrenceKey`) execute in **UTC ISO-8601** to stay DST-safe and deterministic across machines. The UI formats timestamps in the user's browser timezone alongside UTC keys.
