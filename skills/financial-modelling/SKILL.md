---
name: financial-modelling
description: "Build simple financial models: revenue, costs, margins, scenarios"
when_to_use: "Pricing decisions, revenue forecasts, unit economics, budget or scenario questions"
required_tools: [execute_typescript]
output_format: assumptions table, then the model, then 2-3 scenarios (base/best/worst)
---
## Steps
1. List every assumption explicitly with its source or basis.
2. Compute with execute_typescript so the arithmetic is exact; show the formula for each line.
3. Produce base, best and worst scenarios with the 2-3 drivers that matter most.
4. State what would have to be true for the numbers to change.
## Rules
- Never present an estimate as a fact; label assumptions.
- Round honestly and state the rounding.
