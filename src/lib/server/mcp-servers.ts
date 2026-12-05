// MCP Server Registry (Module H): supports remote HTTPS streamable-HTTP MCP
// servers AND bounded local stdio servers (e.g. @modelcontextprotocol/server-filesystem)
// restricted strictly to explicitly permitted directories.
// Tokens stay server-side in SQLite and are never sent to the browser.
import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import { MCPClient } from "@mastra/mcp";
import type { ToolsInput } from "@mastra/core/agent";
import type { McpServer } from "@/lib/shared/types";
import { DATA_DIR } from "./config";
import { getSetting, saveIntegrationCheck, setSetting } from "./db";
import { InputError } from "./errors";
import { publish } from "./bus";

interface StoredServer {
  id: string;
  name: string;
  url: string;
  transport?: "http" | "stdio";
  command?: string;
  args?: string[];
  allowedDirs?: string[];
  token?: string;
  headers?: Record<string, string>;
  lastVerifiedAt?: string;
  toolCount?: number;
  lastError?: string;
}

const KEY = "mcp.servers";

/** Directories a local stdio filesystem MCP server is permitted to access. */
export function permittedMcpRoots(): string[] {
  const configured = (process.env.MCP_ALLOWED_DIRS ?? "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => resolve(p));
  return configured.length ? configured : [resolve(DATA_DIR), resolve("./demos"), resolve("./skills")];
}

function isDirPermitted(dirArg: string): boolean {
  if (dirArg.includes("..")) return false;
  const full = resolve(dirArg);
  // Never expose filesystem root or system directories.
  if (full === "/" || /^(\/etc|\/root|\/proc|\/sys|\/var|\/usr|C:\\Windows)/i.test(full)) return false;
  return permittedMcpRoots().some((root) => full === root || full.startsWith(`${root}${sep}`));
}

async function stored(): Promise<StoredServer[]> {
  return (await getSetting<StoredServer[]>(KEY)) ?? [];
}

function toPublic(s: StoredServer): McpServer {
  return {
    id: s.id,
    name: s.name,
    url: s.url,
    transport: s.transport ?? "http",
    hasToken: Boolean(s.token),
    headerNames: Object.keys(s.headers ?? {}),
    allowedDirs: s.allowedDirs,
    lastVerifiedAt: s.lastVerifiedAt,
    toolCount: s.toolCount,
    lastError: s.lastError,
  };
}

export async function listServers(): Promise<McpServer[]> {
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

export function serverKey(id: string): string {
  return `mcp_${id}`;
}

function validate(input: { name?: string; url?: string; transport?: string; command?: string; args?: string[]; authorizeStdio?: boolean }) {
  if (!input.name?.trim()) throw new InputError("Give the server a name.");
  if (input.transport === "stdio") {
    if (input.command !== "npx" && input.command !== "npx.cmd" && input.command !== "node") {
      throw new InputError("stdio MCP servers must launch via npx (or node for a local official script).");
    }
    const args = input.args ?? [];
    if (args.some((a) => /[&|><;"`$]/.test(a))) throw new InputError("Args contain forbidden shell characters.");
    if (input.command.startsWith("npx") && !args.some((a) => a.startsWith("@modelcontextprotocol/"))) {
      throw new InputError("Only official @modelcontextprotocol/* servers are allowed via npx.");
    }
    // For filesystem server, enforce explicit permitted directory boundaries.
    const fsIdx = args.findIndex((a) => a.includes("server-filesystem"));
    if (fsIdx >= 0) {
      const dirArgs = args.slice(fsIdx + 1).filter((a) => !a.startsWith("-"));
      if (dirArgs.length === 0) {
        throw new InputError("Specify at least one explicitly permitted directory for the MCP filesystem server.");
      }
      for (const dir of dirArgs) {
        if (!isDirPermitted(dir)) {
          throw new InputError(
            `Directory "${dir}" is outside permitted MCP roots (${permittedMcpRoots().join(", ")}). Set MCP_ALLOWED_DIRS to permit another path explicitly.`,
          );
        }
      }
    }
    return;
  }
  try {
    const url = new URL(input.url ?? "");
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new InputError("Use an https:// URL (http is only allowed for localhost).");
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("That doesn't look like a valid URL.");
  }
}

export async function addServer(input: {
  name: string;
  url?: string;
  transport?: "http" | "stdio";
  command?: string;
  args?: string[];
  token?: string;
  headers?: Record<string, string>;
  authorizeStdio?: boolean;
}): Promise<McpServer> {
  validate(input);
  const cleanName = input.name.trim().slice(0, 40);
  const fsIdx = (input.args ?? []).findIndex((a) => a.includes("server-filesystem"));
  const allowedDirs =
    input.transport === "stdio" && fsIdx >= 0
      ? (input.args ?? []).slice(fsIdx + 1).filter((a) => !a.startsWith("-")).map((d) => resolve(d))
      : undefined;

  const existing = (await stored()).find((s) => s.name.toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    const updated: StoredServer = {
      ...existing,
      url: input.url?.trim() ?? existing.url,
      transport: input.transport ?? existing.transport,
      command: input.command ?? existing.command,
      args: input.args ?? existing.args,
      allowedDirs: allowedDirs ?? existing.allowedDirs,
      token: input.token?.trim() || existing.token,
      headers: input.headers ?? existing.headers,
    };
    await setSetting(
      KEY,
      (await stored()).map((s) => (s.id === existing.id ? updated : s)),
    );
    publish({ type: "integrations-changed" });
    return toPublic(updated);
  }
  const server: StoredServer = {
    id: randomUUID().slice(0, 6),
    name: cleanName,
    url: input.url?.trim() ?? (input.transport === "stdio" ? `stdio://${input.command ?? "npx"}` : ""),
    transport: input.transport === "stdio" ? "stdio" : "http",
    command: input.transport === "stdio" ? input.command : undefined,
    args: input.transport === "stdio" ? input.args : undefined,
    allowedDirs,
    token: input.token?.trim() || undefined,
    headers: Object.fromEntries(Object.entries(input.headers ?? {}).filter(([k, v]) => k.trim() && v.trim())),
  };
  await setSetting(KEY, [...(await stored()), server]);
  publish({ type: "integrations-changed" });
  return toPublic(server);
}

export async function removeServer(id: string): Promise<void> {
  await setSetting(
    KEY,
    (await stored()).filter((s) => s.id !== id),
  );
  publish({ type: "integrations-changed" });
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

/** Connect once, discover live tools, persist verification metadata on the server + integration_checks. */
export async function testServer(id: string): Promise<{ tools: number; toolNames: string[] }> {
  const all = await stored();
  const server = all.find((s) => s.id === id);
  if (!server) throw new InputError("That server doesn't exist.");
  const client = clientFor([server], `test-${id}-${Date.now()}`);
  const t0 = Date.now();
  const now = new Date().toISOString();
  try {
    const listed = await client.listTools();
    const toolNames = Object.keys(listed);
    const updated: StoredServer = { ...server, lastVerifiedAt: now, toolCount: toolNames.length, lastError: undefined };
    await setSetting(KEY, all.map((s) => (s.id === id ? updated : s)));
    await saveIntegrationCheck({
      id: "mcp",
      verificationState: "connected_verified",
      checkedAt: now,
      lastVerifiedAt: now,
      latencyMs: Date.now() - t0,
      detail: `Verified "${server.name}" (${toolNames.length} tool(s) discovered).`,
    });
    publish({ type: "integrations-changed" });
    return { tools: toolNames.length, toolNames };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 180) : String(err);
    const updated: StoredServer = { ...server, lastError: msg };
    await setSetting(KEY, all.map((s) => (s.id === id ? updated : s)));
    await saveIntegrationCheck({
      id: "mcp",
      verificationState: "unavailable",
      checkedAt: now,
      latencyMs: Date.now() - t0,
      lastError: `${server.name}: ${msg}`,
    });
    publish({ type: "integrations-changed" });
    throw err;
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
  for (const server of servers) {
    const client = clientFor([server], `${clientId}-${server.id}`);
    clients.push(client);
    try {
      Object.assign(tools, await client.listTools());
    } catch (error) {
      errors.push(`${server.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    tools,
    errors,
    close: async () => void (await Promise.all(clients.map((c) => c.disconnect().catch(() => {})))),
  };
}
