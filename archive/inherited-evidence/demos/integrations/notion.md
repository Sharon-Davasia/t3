MODE: LIVE (real Notion API with NOTION_TOKEN; the report bot runs on Gemini)
WEB: REAL

# Notion integration — read + gated write through the PermissionGate

Page: NOTION_PAGE_ID (read via `POST /api/integrations {action:"read"}` — real
api.notion.com calls, gate-audited as read-only).

| Step | Evidence (demos/integrations/notion.json) | Result |
|---|---|---|
| Read page | `read_before` | real 200 from api.notion.com (0 blocks — page empty) |
| Append + APPROVE | `approve_decision`, `after_approve` | approval queued (`asked`) → approved → **blocks 0 → 1**, "appended via the permission gate" present in the page text |
| Append + REJECT | `reject_decision`, `after_reject` | approval rejected → **page unchanged** (blocks still 1) and "THIS MUST NEVER APPEAR" absent |
| Audit rows | `audit_notion` | `asked → approved → the action may run` and `asked → rejected → the action did NOT run` |

The append executes server-side only after the gate resolves: rejected writes
never reach api.notion.com (verified by the unchanged block count and text).
