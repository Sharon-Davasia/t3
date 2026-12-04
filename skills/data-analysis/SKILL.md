---
name: data-analysis
description: "Analyse a CSV or dataset: real calculations, distributions, trends, charts"
when_to_use: "Spreadsheet analysis, sales numbers, KPIs, or any request to look at data"
required_tools: [analyze_data, execute_typescript]
output_format: the exact calculations used, a table, a chart, then 3-5 recommendations
---
## Steps
1. Inspect the file: columns, row count, obvious data-quality issues.
2. Compute the asked metrics exactly (use analyze_data or execute_typescript; never eyeball numbers).
3. Look one level deeper: trends over time, outliers, top/bottom segments.
4. Present: table + chart + 3-5 recommendations, each tied to a number.
## Rules
- State the formulas you used.
- Label synthetic or sample data as synthetic.
- If the data can't answer the question, say what's missing.
