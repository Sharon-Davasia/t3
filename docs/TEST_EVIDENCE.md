# Test & Verification Evidence (Freshly Executed 2026-12-05)

> All counts below come from **fresh command executions** on branch `arena/f6f81d40-t3` on **2026-12-05**. Inherited test evidence from baseline `07c1456` is NOT counted here.

## 1. Environment Baseline
- **Node.js:** `v22.22.3`
- **Package Manager:** `pnpm@11.21.0` (`pnpm install --frozen-lockfile` → 813 packages)
- **OS:** Linux sandbox (`x86_64`)
- **Outbound network note:** Under sandbox TLS proxy, Node `fetch` requires `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt` (we did **not** disable TLS verification in application code).
- **LLM API keys present:** None (`[MOCK]` LLM mode active)
- **Integration tokens present:** `GITHUB_TOKEN` / `GH_TOKEN` only (`NOTION_TOKEN`, `SLACK_BOT_TOKEN`, `COMPOSIO_API_KEY` unset)

## 2. Baseline vs Post-Sprint Comparison

| Check | Baseline (`07c1456`) | Post-Sprint (`arena/f6f81d40-t3`) |
| --- | --- | --- |
| `tsc --noEmit` | 21 `TS2304` errors | **0 errors** |
| `pnpm run lint` (`eslint`) | Not run at baseline | **0 errors** (5 pre-existing unused-var warnings in inherited `tests/`) |
| `pnpm test` (Vitest) | 75/77 passed (`integrations.test.ts` × 2 fail) | **13/13 files, 93/93 tests passed** (+16 new tests in `tests/nexora-hardening.test.ts`) |
| Live GitHub API test | Failed without env/CA handling | **4/4 passed** (live `api.github.com/repos/Studio1-OSS/OpenCrewBot`) |
| `pnpm build` (`next build`) | — | **Succeeded** (37 dynamic API routes + `/` + `/icon.svg`, zero Google Fonts network fetches) |
| File-backed SQLite boot | Bug: `PRAGMA journal_mode = WAL` inside `db.batch()` txn | **Fixed & verified** standalone `PRAGMA` before `db.batch()` |

## 3. Critical Runtime Bug Caught & Fixed During Live Verification

When booting `pnpm exec next start -H 0.0.0.0 -p 3000` against a fresh file-backed `data/opencrewbot.db`, `GET /api/bootstrap` initially returned:
```json
{"error":"SQLITE_ERROR: SQLITE_ERROR: cannot change into wal mode from within a transaction"}
```
**Root cause:** Vitest uses `:memory:` SQLite (where WAL pragma is a no-op), whereas file-backed libSQL opens an implicit transaction around `db.batch([...])`, where SQLite forbids switching `journal_mode`.  
**Fix (`src/lib/server/db.ts`):** Executed `PRAGMA busy_timeout = 5000` and `PRAGMA journal_mode = WAL` via individual `await db.execute(...)` calls before `await db.batch(...)`. Verified clean boot, seeding of 9 YAML agents and 4 rooms, and full E2E pass immediately afterward.

## 4. Live Server E2E Verification (`demos/nexora-2026-12-05/summary.json`)

Executed against `OPENCREWBOT_ALLOWED_HOSTS="*.e2b.app" SCHEDULER_POLL_MS=2000 NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt next start -H 0.0.0.0 -p 3000`:

| Check | Result | Recorded Fact |
| --- | --- | --- |
| `GET /` & `GET /icon.svg` | ✅ `200` | HTML renders Nexora branding; custom SVG favicon served |
| `src/proxy.ts` host guard (`curl`) | ✅ Pass | `Host: 127.0.0.1` → `200`, `Host: 3000-<id>.e2b.app` → `200`, `Host: evil.example.com` → **`403`** |
| `GET /api/bootstrap` | ✅ `200` | `9` specialist YAML agents, `4` seeded rooms, `mock: true` |
| `GET /api/events` (SSE) | ✅ `200` | `Content-Type: text/event-stream` |
| D1 Market Intel + 4 exports | ✅ Pass (`[MOCK]` LLM) | `status: "done"`, `4` DAG tasks, `.md`/`.json`/`.csv`/`.slides.md` written |
| D2 Aspirations + mid-run revision | ✅ Pass (`[MOCK]` LLM) | `PATCH /api/runs` → `200`, final `status: "done"` |
| D3 Synthetic Funnel CSV | ✅ **Pass (Real Engine)** | `24` rows, `#` comments skipped, `isSyntheticFlagged: true`, `6,311` leads, `1,592` apps, `596` enrolments, `₹26,760,000` revenue, `1` missing cell, `3` SVG charts |
| D4 GitHub Live API | ✅ **Pass (LIVE API)** | `configured_unverified` → `connected_verified` (`265ms`, `4986/5000` remaining at `2026-12-05T10:01:15.371Z`), inspected `Studio1-OSS/OpenCrewBot` (`main`, 21 stars, 1 open issue, MIT) |
| D5 Clock-Triggered Schedule | ✅ **Pass (LIVE Timer)** | `occurrenceKey: b889f5ab:2026-12-05T10:01:20.805Z`, `runId: 1a825e46`, auto-fired without manual trigger → `status: "completed"` |
| D6 Memory Persistence & OCC | ✅ **Pass (Real Disk)** | Stale revision rejected with **`HTTP 409`**, test token pattern redacted (`«redacted N chars»`), zero raw token strings persisted |
| D7 Rejected Notion Write | ✅ **Pass (Real Gate)** | `approvalId: cf98712f`, `argsHash: 9c026c5d1022c37daea0f2533bd0958f`, `blocked: true`, `0` outbound API calls, `2` correlated audit entries |
| D8 Unseen Business Scenario | ✅ Pass (`[MOCK]` LLM) | Rural dairy solar cold-storage pilot; `containsMeetUniversity: false` |
| NL Agent Factory Ceiling | ✅ **Pass (Real Guard)** | Tampered YAML with `permission_level: full` rejected (`HTTP 400/403`) |
| Preflight script | ✅ Pass | `node scripts/preflight.mjs` detects Node `22.22.3`, `9` agents, `8` skills, `GitHub: configured_unverified`, `Notion: not_configured` |

## 5. Automated Security & Secret Scan
- Checked `demos/nexora-2026-12-05/` for raw token prefixes (`ghp_`, `sk-`, `ntn_`, `xoxb-`) → **0 matches**.
- Checked non-archived repo for legacy third-party fork URL references → **0 matches** after cleanup.
- Checked runtime DBs under `data/` → ignored via `.gitignore` (`/data/`), never committed.
