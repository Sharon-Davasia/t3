MODE: LIVE (gemini-3-flash-preview primary; gemini-flash-lite-latest fallback)
WEB: REAL

# MCP integration — real filesystem server through the PermissionGate

Server: official `@modelcontextprotocol/server-filesystem` (v2.4.1), spawned by
the app as a **stdio** MCP server over a sandbox dir (`data/mcp-sandbox`),
registered via `POST /api/connections/mcp {transport:"stdio"}`.

Evidence chain:
1. Client test: `POST /api/connections/mcp/<id>/test` → `{"tools":16}` — a real
   MCP initialize + tools/list handshake (server id 092866, name "Filesystem (stdio)").
2. Read-only MCP call (auto-allowed by the gate's read classification):
   `mcp_092866_list_allowed_directories` → done.
3. Gated WRITE call: bot "MCP Demo" (ask_first) asked to write a file →
   `mcp_092866_write_file` card status `awaiting-approval` → file ABSENT
   (`ls` → 0) → person approved via the chat approval API (HTTP 200) →
   `data/mcp-sandbox/gated-write.txt` created with the exact content
   "gated write works" → audit row:
   `2026-11-28T17:14:12Z | MCP Demo (ecab7afc) | mcp_092866_write_file | allowed | executed`.

Transport note: a streamable-HTTP gateway (supergateway) also worked for raw
initialize/tools-list probes, but the app's Mastra client listed 0 tools over
HTTP; the stdio transport lists all 16 tools — so stdio is the shipped path.
