# COSTS.md

All costs below are USD per 1M tokens unless noted. In mock mode (no key) **nothing accrues** — the scripted model is free and local.

| Provider | Models | Input | Output | Notes |
|---|---|---|---|---|
| Nebius Token Factory | e.g. MiniMaxAI/MiniMax-M3 | $0.30 | $1.20 | live-priced from the catalog (`/api/models`) |
| Anthropic | claude-sonnet-4-5 | $3 | $15 | static estimate (docs only) |
| Anthropic | claude-haiku-4-5 | $1 | $5 | static estimate |
| Google | gemini-2.5-flash / pro | $0.30 / $1.25 | $2.50 / $10 | static estimate |
| OpenAI | gpt-4o / mini | $2.50 / $0.15 | $10 / $0.60 | static estimate |
| Local (Ollama) | any | $0 | $0 | hardware only |

Non-Nebius prices are estimates for cost tracking and are only applied to models in the static table; unknown models record tokens but cost `null` (never invented).

**Non-model services** (optional keys): Tavily has a free tier (1k credits/mo) then paid plans; GitHub API free with a PAT (5k req/h authenticated); Notion/Slack free tiers sufficient for demos; Browserbase charges per session-hour; Composio free tier for a few apps.

**Where tracked:** every turn writes a `usage_events` row (provider, tokens, cost, run/task/bot ids); rollups at `GET /api/usage` and the Work → "Models & cost" page. Per-reply cost shows in chat. There is no hard spend cap yet (see LIMITATIONS).

**Google Gemini (used, LIVE):** free tier — 20 requests/day on gemini-3-flash-preview (which is why the fallback to gemini-flash-lite-latest engages); no billing attached, actual spend **$0.00**. Prices if upgraded: ~$0.30/$2.50 per 1M (estimates, see table above).

**Notion / GitHub / MCP (used, LIVE):** free tiers only — Notion integration API is free, GitHub API free with a PAT (5k/h), the filesystem MCP server is local. Actual spend **$0.00**.

**This project's total actual spend: $0.00** — everything ran on free tiers and local components.
