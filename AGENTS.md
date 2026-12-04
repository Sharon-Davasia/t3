# AGENTS.md — Instructions for coding assistants (Codex / Claude Code) + Seed agent roster

## Part 0: Next.js version notice (managed by `next dev`, keep)

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Part A: For the AI coding assistant
Read `CLAUDE.md` and `PRD.md` first; they are the source of truth. Summary of non-negotiables:
- Extend the existing OpenCrewBot code; keep MIT license + attribution.
- One PermissionGate for every sensitive/external action; rejected actions never run.
- No secrets in code; provider-agnostic models; mock mode must work.
- Persistent, restart-safe state; editable Markdown memory with provenance.
- Label LIVE vs MOCK honestly. No hard-coded demos.
- Write tests for each module and run them before declaring done.

## Part B: Seed agents the product must ship (at least 8)
Store each as a config file in `/agents` (the format must match whatever the agent factory generates). Fields: name, role, persona, model config, tools, skills, memory path, permission level, output format.

| # | Agent | Role | Default skills | Tools | Default permission |
|---|---|---|---|---|---|
| 1 | Chief of Staff | Plans, assigns, monitors, consolidates | planning, consolidation | task engine, agent factory, memory | controlled |
| 2 | Market Researcher | Finds competitors, pricing, trends with sources | market-research, competitor-analysis | web search/fetch | controlled |
| 3 | Data Analyst | Analyses spreadsheets, charts, KPIs | data-analysis, financial-modelling | file read, python/data tool | controlled |
| 4 | Marketing Strategist | Audience, positioning, campaign concepts | market-research, presentation-creation | web, docs | controlled |
| 5 | Content Writer | Drafts posts, emails, calendars | email-drafting | docs, messaging (draft only) | ask_first |
| 6 | Developer / Code Reviewer | Inspects repos, finds issues, proposes changes | code-review | GitHub (read), file | ask_first for writes |
| 7 | Verifier / Critic | Challenges claims, checks evidence | verification | web fetch, memory | controlled |
| 8 | Operations / Scheduler | Runs workflows, monitors, reports failures | lead-generation, reporting | scheduler, Slack/Notion | controlled |
| 9 (optional) | Sales / Lead Gen | Lead lists and outreach drafts | lead-generation, email-drafting | web, CRM mock | ask_first |

## Part C: Seed rooms (at least 4)
1. **Market Intelligence Room** — Chief of Staff, Market Researcher, Verifier, Strategist
2. **Campaign Studio** — Chief of Staff, Marketing Strategist, Content Writer, Verifier
3. **Business Analysis Room** — Chief of Staff, Data Analyst, Strategist, Verifier
4. **Dev Team Room** — Chief of Staff, Developer, Verifier, Operations
(Add a blank "Custom Room" template for the live evaluation.)

## Part D: Collaboration protocol
Message types: `delegate`, `question`, `share`, `challenge`, `verify_request`, `result`.
Limits (configurable): max delegation depth 3, max turns per room run 30, per-run token/cost budget, duplicate-delegation detection. On limit hit: stop, summarize, ask human.

## Part E: Skill file template (`/skills/<name>/SKILL.md`)
```
---
name: competitor-analysis
description: Compare competitors on product, pricing, target customer, positioning
when_to_use: User asks about competitors, market landscape, benchmarking
required_tools: [web_search, web_fetch]
output_format: comparison table + findings with source URLs
---
## Steps
1. Identify competitors (direct + adjacent)
2. Collect evidence per competitor with URLs
3. Fill comparison table (mark unknowns as "not found")
4. Derive opportunities and risks
## Rules
- Cite sources; never invent pricing.
```
Required skills: market-research, competitor-analysis, financial-modelling, presentation-creation, email-drafting, code-review, data-analysis, lead-generation.

## Part F: Agent spec template
```
---
name: Market Researcher
role: Competitive and market research
model: {primary: <config>, fallback: [<config>]}
skills: [market-research, competitor-analysis]
tools: [web_search, web_fetch, memory_write]
permission_level: controlled
memory: memory/agents/market-researcher.md
output_format: findings with evidence links + table
---
Persona/instructions: ...
```
