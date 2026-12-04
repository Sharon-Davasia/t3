// Your own MCP servers (GitHub's remote server, a company server, anything
// that speaks MCP over HTTP). Tokens are stored server-side in the app's
// database and never sent to the browser.
import { randomUUID } from "node:crypto";
import { MCPClient } from "@mastra/mcp";
import type { ToolsInput } from "@mastra/core/agent";
import type { McpServer } from "@/lib/shared/types";
import { getSetting, setSetting } from "./db";
import { InputError } from "./errors";

interface StoredServer {
  id: string;
  name: string;
  url: string;
  /** "http" (default) speaks streamable HTTP to `url`; "stdio" spawns `command`. */
  transport?: "http" | "stdio";
  /** stdio only: executable (must be npx) and its args. No shell is involved. */
  command?: string;
  args?: string[];
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** Extra headers, e.g. a toolset filter. Values can be secret too. */
  headers?: Record<string, string>;
}

const KEY = "mcp.servers";

async function stored(): Promise<StoredServer[]> {
  return (await getSetting<StoredServer[]>(KEY)) ?? [];
}

function toPublic(s: StoredServer): McpServer {
  return { id: s.id, name: s.name, url: s.url, hasToken: Boolean(s.token), headerNames: Object.keys(s.headers ?? {}) };
}

export async function listServers(): Promise<McpServer[]> {
  // Collapse same-name duplicates (keep the first) so the UI never shows repeats.
  const all = await stored();
  const seen = new Set<string>();
  const kept: StoredServer[] = [];
  for (const s of all) {
    const key = s.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(s);
  }
  if (kept.length !== all.length) await setSetting(KEY, kept);
  return kept.map(toPublic);
}

/** Tool names are prefixed with the server key, so keep it short and safe. */
export function serverKey(id: string): string {
  return `mcp_${id}`;
}

function validate(input: { name?: string; url?: string; transport?: string; command?: string; args?: string[] }) {
  if (!input.name?.trim()) throw new InputError("Give the server a name.");
  if (input.transport === "stdio") {
    // Only allow npx-launched official @modelcontextprotocol servers: no shell,
    // no arbitrary binaries, args passed as an array.
    if (input.command !== "npx") throw new InputError("stdio servers must launch via npx.");
    const args = input.args ?? [];
    if (!args.some((a) => a.startsWith("@modelcontextprotocol/"))) {
      throw new InputError("Only official @modelcontextprotocol/* servers are allowed.");
    }
    if (args.some((a) => /[&|><;"]/.test(a))) throw new InputError("Args contain shell characters.");
    return;
  }
  try {
    const url = new URL(input.url ?? "");
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new InputError("Use an https:// URL (http is only allowed for localhost).");
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("That doesn't look like a URL.");
  }
}

export async function addServer(input: { name: string; url?: string; transport?: "http" | "stdio"; command?: string; args?: string[]; token?: string; headers?: Record<string, string> }): Promise<McpServer> {
  validate(input);
  // Idempotent by name: re-adding a server updates it instead of duplicating.
  const existing = (await stored()).find((s) => s.name === input.name.trim().slice(0, 40));
  if (existing) {
    const updated: StoredServer = { ...existing, url: input.url?.trim() ?? existing.url, transport: input.transport ?? existing.transport, command: input.command ?? existing.command, args: input.args ?? existing.args, token: input.token?.trim() || existing.token, headers: input.headers ?? existing.headers };
    await setSetting(KEY, (await stored()).map((s) => (s.id === existing.id ? updated : s)));
    return toPublic(updated);
  }
  const server: StoredServer = {
    id: randomUUID().slice(0, 6),
    name: input.name.trim().slice(0, 40),
    url: input.url?.trim() ?? "stdio://local",
    transport: input.transport === "stdio" ? "stdio" : "http",
    command: input.transport === "stdio" ? input.command : undefined,
    args: input.transport === "stdio" ? input.args : undefined,
    token: input.token?.trim() || undefined,
    headers: Object.fromEntries(Object.entries(input.headers ?? {}).filter(([k, v]) => k.trim() && v.trim())),
  };
  await setSetting(KEY, [...(await stored()), server]);
  return toPublic(server);
}

export async function removeServer(id: string): Promise<void> {
  await setSetting(
    KEY,
    (await stored()).filter((s) => s.id !== id),
  );
}

function clientFor(servers: StoredServer[], id: string): MCPClient {
  return new MCPClient({
    id,
    timeout: 30_000,
    servers: Object.fromEntries(
      servers.map((s) => [
        serverKey(s.id),
        s.transport === "stdio"
          ? { command: s.command!, args: s.args ?? [] }
          : {
              url: new URL(s.url),
              requestInit: {
                headers: { ...(s.headers ?? {}), ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}) },
              },
            },
      ]),
    ),
  });
}

/** Connect once and report how many tools the server offers. */
export async function testServer(id: string): Promise<{ tools: number }> {
  const server = (await stored()).find((s) => s.id === id);
  if (!server) throw new InputError("That server doesn't exist.");
  const client = clientFor([server], `test-${id}-${Date.now()}`);
  try {
    return { tools: Object.keys(await client.listTools()).length };
  } finally {
    await client.disconnect().catch(() => {});
  }
}

/** Tools from the given servers for one bot. The returned close() disconnects them. */
export async function mcpTools(ids: string[], clientId: string): Promise<{ tools: ToolsInput; close: () => Promise<void>; errors: string[] }> {
  const servers = (await stored()).filter((s) => ids.includes(s.id));
  if (servers.length === 0) return { tools: {}, close: async () => {}, errors: [] };
  const tools: ToolsInput = {};
  const errors: string[] = [];
  const clients: MCPClient[] = [];
  // One client per server, so one unreachable server doesn't take the others down.
  for (const server of servers) {
    const client = clientFor([server], `${clientId}-${server.id}`);
    clients.push(client);
    try {
      Object.assign(tools, await client.listTools());
    } catch (error) {
      errors.push(`${server.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { tools, errors, close: async () => void (await Promise.all(clients.map((c) => c.disconnect().catch(() => {})))) };
}
