---
name: code-review
description: Inspect code or a repository, report issues by severity, propose a prioritized plan
when_to_use: Repository reviews, bug hunts, improvement plans, "look at this code" asks
required_tools: []
output_format: findings by severity with file references, then a prioritized improvement plan
---
## Steps
1. Read the code and its structure before judging it.
2. List findings by severity (critical / major / minor) with file and line references.
3. Propose a prioritized plan: quick wins first, structural fixes second.
4. Ask before making any change — writes go through approval.
## Rules
- File references are mandatory ("src/x.ts:42").
- Distinguish "broken" from "works but risky".
