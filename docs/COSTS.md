# Model Pricing, Unverified Cost Policy & Budget Controls

## 1. Honest `null` Pricing Policy

A critical integrity defect in the inherited snapshot was treating unknown model pricing as `$0.00 / 1M tokens`, which made usage dashboards falsely report free execution.

In **Nexora (`src/lib/server/models.ts` & `src/lib/server/db.ts`)**:
- `ModelOption.inputPerM` and `ModelOption.outputPerM` have type **`number | null`**.
- Any model without a verified reference price carries `null` (rendered in the UI as **`Unverified`** alongside `pricingNote`).
- `UsageSummary` separates `pricedEvents` from `unpricedEvents` (`hasUnpricedUsage: boolean`) and exposes `estimatedCostUsd: number | null`. When unpriced events exist, the dashboard explicitly warns operators that the dollar total covers priced events only.
- All reference per-million-token figures are **estimates only** — verify against your provider's live billing invoice before relying on them for accounting.

## 2. Supported Providers (`src/lib/server/model-router.ts`)

| Provider | Env Var(s) | Free / Low-Cost Tier Notes |
| --- | --- | --- |
| Google Gemini | `GOOGLE_GENERATIVE_AI_API_KEY` / `GOOGLE_API_KEY` | Check Google AI Studio current quota |
| Groq | `GROQ_API_KEY` | Fast inference; check current free-tier TPM limits |
| Nebius Token Factory | `NEBIUS_API_KEY` | Upstream OpenCrewBot default provider |
| OpenAI | `OPENAI_API_KEY` | Pay-as-you-go |
| Anthropic | `ANTHROPIC_API_KEY` | Pay-as-you-go |
| OpenAI-Compatible | `OPENAI_COMPAT_BASE_URL` (+ optional `_API_KEY`) | Custom gateways (OpenRouter, Together, vLLM) — pricing marked `Unverified` unless catalogued |
| Ollama (Local) | `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`) | Zero API charge (local electricity/hardware) |
| Explicit Mock | *(none required)* | Deterministic local mock; clearly badged `[MOCK]` |

## 3. Built-In Run & Room Budgets

Operators can cap any orchestrated run directly in `Command Home` or `POST /api/runs`:
- `maxTokens` — stops dispatching new turns/tasks when cumulative token budget is exhausted.
- `maxRequests` — bounds total LLM calls per run.
- `maxEstimatedCostUsd` — stops execution once estimated spend reaches the threshold.
- `maxDurationMs` / per-task timeout — propagates real `AbortSignal` cancellations.
- Collaboration rooms additionally cap hop depth, burst turns, and duplicate messages.

## 4. Actual Cost Spent in This Sandbox

- **LLM spend:** `$0.00` (no LLM API keys configured; executed in explicit `[MOCK]` mode).
- **GitHub API spend:** `$0.00` (read-only `/rate_limit` + repository inspection calls; `4986/5000` hourly requests remaining).
