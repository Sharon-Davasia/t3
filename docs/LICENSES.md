# Licenses, Upstream Attribution & AI Disclosure

## 1. Upstream MIT License (Preserved Unmodified)

This project is built on **[OpenCrewBot](https://github.com/Studio1-OSS/OpenCrewBot)** by **Studio1HQ**, licensed under the **MIT License**. The original [`LICENSE`](../LICENSE) file and copyright notice (`Copyright (c) 2026 Studio1HQ`) are preserved intact in the repository root.

Required product attribution appears in the Nexora sidebar footer, settings drawer, preflight script, and documentation:
> *"Built on the OpenCrewBot open-source foundation."*

## 2. Primary Runtime Dependencies (from `pnpm-lock.yaml`)

| Package | Version | License |
| --- | --- | --- |
| `next` | `16.4.0` | MIT |
| `react` / `react-dom` | `19.3.0` | MIT |
| `@mastra/core` | `1.76.0` | Apache-2.0 |
| `@libsql/client` | `0.18.0` | MIT |
| `tailwindcss` | `4.3.3` | MIT |
| `lucide-react` | See `package.json` | ISC |
| `zod` | `4.6.7` | MIT |
| `vitest` | `5.1.2` | MIT |

No unnecessary dependency upgrades were made during this sprint; `pnpm-lock.yaml` was kept reproducible (`pnpm install --frozen-lockfile`).

## 3. Three-Layer Code Authorship Attribution

- **Layer 1 (`Studio1-OSS/OpenCrewBot`):** Original multi-bot chat application, Mastra integration, SQLite/libSQL setup, SSE bus, localhost proxy guard, and MIT license.
- **Layer 2 (`Sharon-Davasia/t3` @ `07c1456f723ec784c411d01020d60d1239f0c327`):** Inherited first-pass assignment snapshot imported prior to this sprint.
- **Layer 3 (Branch `arena/f6f81d40-t3`):** Hardening of Modules A–J, WAL boot fix, 16 new automated tests, `competitive-intelligence.yaml`, Nexora UI/UX redesign with interactive Execution Canvas SVG DAG, fresh demo runs (`demos/nexora-2026-12-05/`), and updated documentation.

## 4. Honest AI-Assisted Development Disclosure

EDXSO Assignment 3 asks candidates to document AI-assisted tooling and cites Claude Code or OpenAI Codex. **This sprint was executed using Arena.ai Agent Mode** (which does not provide Claude Code or OpenAI Codex CLI directly). We disclose this openly rather than falsely claiming Claude Code or Codex CLI usage. All verification claims are backed by executed commands, passing automated tests, live GitHub REST API responses, and saved workspace artifacts.
