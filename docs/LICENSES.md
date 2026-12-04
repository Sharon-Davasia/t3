# LICENSES.md

- **Original OpenCrewBot**: MIT License, © 2026 Studio1HQ — kept verbatim in [`LICENSE`](../LICENSE), with README attribution to Studio1-OSS. This project is an extension of that fork, not a rewrite.
- **This fork's 2.0 additions**: MIT, same license.

## Added dependencies (all MIT unless noted)

| Package | Version | License | Why |
|---|---|---|---|
| `gray-matter` | 4.x | MIT | parse `/agents/*.yaml` frontmatter and `/skills/*/SKILL.md` |
| `vitest` | 5.x | MIT | test runner (dev only) |

Everything else was already in the baseline `package.json` (Next.js/Apache-2.0-with-conditions for `@mastra/*` — MIT for core, see each package; libsql client Apache-2.0; Tavily/Composio SDKs MIT). No new heavy runtime dependencies were added; the model/gate/task/scheduler layers use the existing Mastra + libsql stack.

## Data provenance

- Seed agent personas, skills and demo instructions were written for this project (no external dataset).
- Demo D3's CSV is synthetic, generated in `scripts/run-demos.mjs` and labelled as such.
- Demo D4 reads the public GitHub API for `Studio1-OSS/OpenCrewBot` — upstream's own data, cited in the file.
