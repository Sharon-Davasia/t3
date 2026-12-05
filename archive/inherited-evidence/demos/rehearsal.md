MODE: LIVE (Gemini: gemini-3-flash-preview primary, flash-lite fallback)
WEB: REAL

# Unseen-business rehearsal — D2C coffee-subscription launch (2026-11-28)

No code was edited. Everything below ran through the product's own APIs.

| Step | Detail |
|---|---|
| Agents from text | Bean, Roast, Cup — created via `POST /api/agents {description}` |
| Room | "Coffee Launch Room" (3 members, parallel mode) |
| One instruction | "Launch planning for a D2C coffee-subscription startup: research the market and two competitors with pricing, develop the launch campaign concept and a 7-day content plan; finish with one consolidated launch brief." |
| Visible plan | `plan source: model` — tasks: t1 Market and Competitor Research -> Bean; t2 Launch Campaign Concept -> Roast; t3 7-Day Content Plan -> Content Writer; t4 Consolidate Launch Brief -> Chief of Staff |
| Parallel delegation | t1 (research) and t2 (campaign) ran concurrently (no deps) |
| Real tools | research task ran real web_search (URLs in task output) |
| Mid-run interruption | new instruction: pivot to a premium rare-beans club, drop the content plan → 3 new tasks added, old plan cancelled |
| Memory edit mid-run | Chief-of-Staff MEMORY.md got "every coffee launch brief must open with the one-line tagline 'Beans on repeat.'" while tasks were running |
| Consolidated deliverable | run `77d82f77` → done — the brief's first line IS the tagline: **tagline_respected = True** |

Full JSON: `demos/rehearsal.json`. Deliverable excerpt:

---
Beans on repeat.

# Consolidated Final Launch Brief: The Reserve Cru (Premium Rare-Beans Club)

## Executive Summary

This definitive launch brief synthesizes competitive pricing intelligence and strategic positioning for **The Reserve Cru**, an ultra-exclusive direct-to-consumer (D2C) rare-beans coffee club. Designed for connoisseurs rather than convenience shoppers, the brand positions itself as a private cellar providing limited-allocation micro-lots rather than an automated subscription box. 

Market intelligence reveals that while incumbent aggregators (Trade Coffee) and premium roasters 
---
