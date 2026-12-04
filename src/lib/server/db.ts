// App storage: bots, rooms, and the chat transcript the UI shows. Mastra keeps
// its own store (mastra.db) for each bot's model-facing thread history.
import { createClient, type Client } from "@libsql/client";
import { APP_DB_URL } from "./config";
import type {
  Bot,
  ChatMessage,
  ConversationId,
  PendingApproval,
  Room,
  RunRecord,
  ScheduleRecord,
  TaskRecord,
} from "@/lib/shared/types";

// Cached across hot reloads, together with the file it points at, so a
// changed database path opens a fresh connection instead of reusing one
// bound to a file that has moved.
const g = globalThis as unknown as { __opencrewbotDb?: { url: string; schema?: number; client: Promise<Client> } };

/** Bump when a table is added, so a hot-reloaded server re-runs the CREATE statements. */
const SCHEMA_VERSION = 6;

async function open(): Promise<Client> {
  const db = createClient({ url: APP_DB_URL });
  await db.batch(
    [
      "CREATE TABLE IF NOT EXISTS bots (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
      `CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id, created_at)",
      "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT NOT NULL)",
      `CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        generation INTEGER NOT NULL DEFAULT 0,
        last_read_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        run_id TEXT,
        task_id TEXT,
        bot_id TEXT,
        model TEXT NOT NULL,
        provider TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS usage_by_created ON usage_events (created_at)",
      "CREATE INDEX IF NOT EXISTS usage_by_run ON usage_events (run_id)",
      "CREATE INDEX IF NOT EXISTS usage_by_bot ON usage_events (bot_id)",
      `CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS tasks_by_run ON tasks (run_id, created_at)",
      `CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS approvals_by_status ON approvals (status, requested_at)",
      `CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS schedules_by_next ON schedules (enabled, next_run_at)",
      `CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS audit_by_at ON audit_log (at)",
    ],
    "write",
  );
  return db;
}

export function db(): Promise<Client> {
  const cached = g.__opencrewbotDb;
  if (cached?.url === APP_DB_URL && cached.schema === SCHEMA_VERSION) return cached.client;
  // Close the old connection (an older build cached the bare promise).
  const stale = cached && "client" in cached ? cached.client : (cached as unknown as Promise<Client> | undefined);
  void stale?.then((c) => c.close()).catch(() => {});
  const client = open();
  g.__opencrewbotDb = { url: APP_DB_URL, schema: SCHEMA_VERSION, client };
  return client;
}

// ── settings (small JSON values) ────────────────────────────────────────

export async function getSetting<T>(key: string): Promise<T | undefined> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM settings WHERE key = ?", args: [key] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as T) : undefined;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await (await db()).execute({
    sql: "INSERT INTO settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
    args: [key, JSON.stringify(value)],
  });
}

// ── bots ────────────────────────────────────────────────────────────────

import { migrateBotModel } from "./model-router";

/** Fill in fields added after a bot was saved, so older rows keep working.
 * Also migrates model configs whose provider has no key (idempotent). */
function normalizeBot(raw: Bot): Bot {
  // "ask" was the pre-2.0 name of ask_first; stored rows may still say it.
  const approval = (raw as { approval: string }).approval === "ask" ? "ask_first" : raw.approval;
  const migrated = migrateBotModel(raw);
  // Keep the display/default model in sync with the effective chain primary.
  const syncModel = !migrated && raw.modelConfig?.primary && raw.model !== raw.modelConfig.primary
    ? { model: raw.modelConfig.primary }
    : {};
  return {
    ...raw,
    connections: raw.connections ?? [],
    approval,
    allowList: raw.allowList ?? [],
    ...(migrated ? { modelConfig: migrated.modelConfig, model: migrated.model } : {}),
    ...syncModel,
  };
}

export async function listBots(): Promise<Bot[]> {
  const rows = await (await db()).execute("SELECT data FROM bots");
  return rows.rows
    .map((r) => normalizeBot(JSON.parse(String(r.data)) as Bot))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function getBot(id: string): Promise<Bot | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM bots WHERE id = ?", args: [id] });
  return rows.rows[0] ? normalizeBot(JSON.parse(String(rows.rows[0].data)) as Bot) : null;
}

export async function saveBot(bot: Bot): Promise<void> {
  await (await db()).execute({
    sql: "INSERT INTO bots (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    args: [bot.id, JSON.stringify(bot)],
  });
}

export async function deleteBotRow(id: string): Promise<void> {
  await (await db()).execute({ sql: "DELETE FROM bots WHERE id = ?", args: [id] });
}

// ── rooms ───────────────────────────────────────────────────────────────

export async function listRooms(): Promise<Room[]> {
  const rows = await (await db()).execute("SELECT data FROM rooms");
  return rows.rows
    .map((r) => JSON.parse(String(r.data)) as Room)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function getRoom(id: string): Promise<Room | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM rooms WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as Room) : null;
}

export async function saveRoom(room: Room): Promise<void> {
  await (await db()).execute({
    sql: "INSERT INTO rooms (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    args: [room.id, JSON.stringify(room)],
  });
}

export async function deleteRoomRow(id: string): Promise<void> {
  await (await db()).execute({ sql: "DELETE FROM rooms WHERE id = ?", args: [id] });
}

// ── messages ────────────────────────────────────────────────────────────

export async function saveMessage(message: ChatMessage): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO messages (id, conversation_id, created_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
    args: [message.id, message.conversationId, message.createdAt, JSON.stringify(message)],
  });
}

export async function listMessages(conversationId: ConversationId, limit = 200): Promise<ChatMessage[]> {
  const rows = await (await db()).execute({
    sql: `SELECT data FROM (
            SELECT data, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?
          ) ORDER BY created_at ASC`,
    args: [conversationId, limit],
  });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as ChatMessage);
}

export async function clearMessages(conversationId: ConversationId): Promise<void> {
  await (await db()).execute({ sql: "DELETE FROM messages WHERE conversation_id = ?", args: [conversationId] });
}

/** The newest message per conversation, for sidebar previews. */
export async function lastMessages(): Promise<Map<ConversationId, ChatMessage>> {
  const rows = await (await db()).execute(
    `SELECT m.data FROM messages m
     JOIN (SELECT conversation_id, MAX(created_at) AS latest FROM messages GROUP BY conversation_id) l
       ON m.conversation_id = l.conversation_id AND m.created_at = l.latest`,
  );
  const out = new Map<ConversationId, ChatMessage>();
  for (const r of rows.rows) {
    const m = JSON.parse(String(r.data)) as ChatMessage;
    out.set(m.conversationId, m);
  }
  return out;
}

export async function unreadCounts(): Promise<Map<ConversationId, number>> {
  const rows = await (await db()).execute(
    `SELECT m.conversation_id AS id, COUNT(*) AS n FROM messages m
     LEFT JOIN conversations c ON c.id = m.conversation_id
     WHERE m.created_at > COALESCE(c.last_read_at, '') AND m.data NOT LIKE '%"role":"user"%'
     GROUP BY m.conversation_id`,
  );
  return new Map(rows.rows.map((r) => [String(r.id), Number(r.n)]));
}

export async function markRead(conversationId: ConversationId): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO conversations (id, last_read_at) VALUES (?, ?)
          ON CONFLICT(id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    args: [conversationId, new Date().toISOString()],
  });
}

/** Bumped by "Clear chat" so each bot starts a fresh model-side thread. */
export async function conversationGeneration(conversationId: ConversationId): Promise<number> {
  const rows = await (await db()).execute({
    sql: "SELECT generation FROM conversations WHERE id = ?",
    args: [conversationId],
  });
  return rows.rows[0] ? Number(rows.rows[0].generation) : 0;
}

export async function bumpGeneration(conversationId: ConversationId): Promise<number> {
  await (await db()).execute({
    sql: `INSERT INTO conversations (id, generation) VALUES (?, 1)
          ON CONFLICT(id) DO UPDATE SET generation = generation + 1`,
    args: [conversationId],
  });
  return conversationGeneration(conversationId);
}

// ── runs and tasks (execution engine rows) ──────────────────────────────

export async function saveRunRow(run: unknown): Promise<void> {
  const r = run as { id: string; status: string; createdAt: string };
  await (await db()).execute({
    sql: `INSERT INTO runs (id, status, created_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
    args: [r.id, r.status, r.createdAt, JSON.stringify(run)],
  });
}

export async function listRunRows(limit = 100): Promise<RunRecord[]> {
  const rows = await (await db()).execute({
    sql: "SELECT data FROM runs ORDER BY created_at DESC LIMIT ?",
    args: [limit],
  });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as RunRecord);
}

export async function saveTaskRow(task: unknown): Promise<void> {
  const t = task as { id: string; runId: string; status: string; createdAt: string };
  await (await db()).execute({
    sql: `INSERT INTO tasks (id, run_id, status, created_at, data) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
    args: [t.id, t.runId, t.status, t.createdAt, JSON.stringify(task)],
  });
}

export async function getTaskRow(id: string): Promise<TaskRecord | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM tasks WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as TaskRecord) : null;
}

export async function listTaskRows(runId?: string): Promise<TaskRecord[]> {
  const rows = runId
    ? await (await db()).execute({
        sql: "SELECT data FROM tasks WHERE run_id = ? ORDER BY created_at ASC",
        args: [runId],
      })
    : await (await db()).execute("SELECT data FROM tasks ORDER BY created_at DESC LIMIT 500");
  return rows.rows.map((r) => JSON.parse(String(r.data)) as TaskRecord);
}

// ── approval queue (persisted, so pending asks survive a restart) ───────

export async function saveApproval(approval: PendingApproval): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO approvals (id, status, requested_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
    args: [approval.id, approval.status, approval.requestedAt, JSON.stringify(approval)],
  });
}

export async function getApproval(id: string): Promise<PendingApproval | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM approvals WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as PendingApproval) : null;
}

export async function listApprovals(status?: PendingApproval["status"], limit = 100): Promise<PendingApproval[]> {
  const rows = status
    ? await (await db()).execute({
        sql: "SELECT data FROM approvals WHERE status = ? ORDER BY requested_at DESC LIMIT ?",
        args: [status, limit],
      })
    : await (await db()).execute({ sql: "SELECT data FROM approvals ORDER BY requested_at DESC LIMIT ?", args: [limit] });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as PendingApproval);
}

// ── schedules (module I rows) ───────────────────────────────────────────

export async function saveScheduleRow(schedule: ScheduleRecord): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO schedules (id, enabled, next_run_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, next_run_at = excluded.next_run_at, data = excluded.data`,
    args: [schedule.id, schedule.enabled ? 1 : 0, schedule.nextRunAt, JSON.stringify(schedule)],
  });
}

export async function getScheduleRow(id: string): Promise<ScheduleRecord | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM schedules WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as ScheduleRecord) : null;
}

export async function listScheduleRows(): Promise<ScheduleRecord[]> {
  const rows = await (await db()).execute("SELECT data FROM schedules ORDER BY next_run_at ASC");
  return rows.rows.map((r) => JSON.parse(String(r.data)) as ScheduleRecord);
}

export async function deleteScheduleRow(id: string): Promise<void> {
  await (await db()).execute({ sql: "DELETE FROM schedules WHERE id = ?", args: [id] });
}

// ── audit log (append-only; module G reads it, nothing ever updates it) ─

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  target?: string;
  argsPreview?: string;
  decision: string;
  decidedBy: string;
  result: string;
}

export async function appendAudit(entry: AuditEntry): Promise<void> {
  await (await db()).execute({
    sql: "INSERT INTO audit_log (at, data) VALUES (?, ?)",
    args: [entry.at, JSON.stringify(entry)],
  });
}

export async function listAudit(limit = 200): Promise<AuditEntry[]> {
  const rows = await (await db()).execute({
    sql: "SELECT data FROM audit_log ORDER BY id DESC LIMIT ?",
    args: [limit],
  });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as AuditEntry);
}

// ── usage events (token + cost tracking per message/bot/run/task) ───────

export interface UsageEvent {
  id: string;
  conversationId?: string;
  runId?: string;
  taskId?: string;
  botId?: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  createdAt: string;
}

export async function saveUsageEvent(event: UsageEvent): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO usage_events (id, conversation_id, run_id, task_id, bot_id, model, provider, input_tokens, output_tokens, cost_usd, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      event.id,
      event.conversationId ?? null,
      event.runId ?? null,
      event.taskId ?? null,
      event.botId ?? null,
      event.model,
      event.provider,
      event.inputTokens,
      event.outputTokens,
      event.costUsd,
      event.createdAt,
    ],
  });
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  byProvider: Array<{ provider: string; inputTokens: number; outputTokens: number; costUsd: number }>;
  byBot: Array<{ botId: string; inputTokens: number; outputTokens: number; costUsd: number }>;
  byRun: Array<{ runId: string; inputTokens: number; outputTokens: number; costUsd: number }>;
}

/** Roll grouped rows into JS objects. `sqlKey` is the aliased SQL column, `jsKey` the output field. */
function roll(rows: Array<Record<string, unknown>>, sqlKey: string, jsKey: string): Array<{ [k: string]: string | number }> {
  return rows.map((r) => ({
    [jsKey]: String(r[sqlKey]),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    costUsd: Math.round(Number(r.cost ?? 0) * 1e6) / 1e6,
  }));
}

/** Token and cost rollups. One dimension of `group` may be null (whole-app view). */
export async function usageSummary(since?: string): Promise<UsageSummary> {
  const client = await db();
  const where = since ? "WHERE created_at >= ?" : "";
  const args = since ? [since] : [];
  const totals = await client.execute({
    sql: `SELECT COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
                 COALESCE(SUM(cost_usd),0) AS cost FROM usage_events ${where}`,
    args,
  });
  const byProvider = await client.execute({
    sql: `SELECT provider, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost
          FROM usage_events ${where} GROUP BY provider ORDER BY cost DESC`,
    args,
  });
  const byBot = await client.execute({
    sql: `SELECT bot_id, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost
          FROM usage_events ${where} GROUP BY bot_id ORDER BY cost DESC`,
    args,
  });
  const byRun = await client.execute({
    sql: `SELECT run_id, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost
          FROM usage_events ${where ? `${where} AND run_id IS NOT NULL` : "WHERE run_id IS NOT NULL"} GROUP BY run_id ORDER BY created_at DESC LIMIT 100`,
    args,
  });
  const t = totals.rows[0] ?? {};
  const num = (v: unknown) => Number(v ?? 0);
  return {
    inputTokens: num(t.input_tokens),
    outputTokens: num(t.output_tokens),
    costUsd: Math.round(num(t.cost) * 1e6) / 1e6,
    byProvider: roll(byProvider.rows as Array<Record<string, unknown>>, "provider", "provider") as UsageSummary["byProvider"],
    byBot: roll(byBot.rows as Array<Record<string, unknown>>, "bot_id", "botId") as UsageSummary["byBot"],
    byRun: roll(byRun.rows as Array<Record<string, unknown>>, "run_id", "runId") as UsageSummary["byRun"],
  };
}
