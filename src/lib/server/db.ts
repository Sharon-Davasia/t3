// App storage: bots, rooms, transcripts, orchestration runs/tasks, approvals,
// durable room collaboration queues, schedule occurrences, integration checks,
// idempotency keys, usage events and append-only audit log.
// Mastra keeps its own store (mastra.db) for each bot's model-facing thread history.
import { createClient, type Client } from "@libsql/client";
import { APP_DB_URL } from "./config";
import type {
  Bot,
  ChatMessage,
  ConversationId,
  InferenceDiagnostic,
  IntegrationVerificationState,
  PendingApproval,
  Room,
  RunRecord,
  ScheduleOccurrenceRecord,
  ScheduleRecord,
  TaskRecord,
} from "@/lib/shared/types";

const g = globalThis as unknown as { __opencrewbotDb?: { url: string; schema?: number; client: Promise<Client> } };

/** Bump when tables/columns are added, so a hot-reloaded server migrates safely. */
const SCHEMA_VERSION = 8;

async function safeAlter(db: Client, sql: string): Promise<void> {
  try {
    await db.execute(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/duplicate column/i.test(msg)) throw err;
  }
}

async function open(): Promise<Client> {
  const db = createClient({ url: APP_DB_URL });
  // SQLite forbids changing journal_mode inside a transaction (which db.batch opens).
  // Run connection pragmas individually outside any transaction first.
  await db.execute("PRAGMA busy_timeout = 5000");
  await db.execute("PRAGMA journal_mode = WAL");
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
        latency_ms INTEGER,
        fallback_used INTEGER NOT NULL DEFAULT 0,
        fallback_from TEXT,
        error TEXT,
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
      `CREATE TABLE IF NOT EXISTS schedule_occurrences (
        occurrence_key TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL,
        scheduled_for TEXT NOT NULL,
        run_id TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS occurrences_by_schedule ON schedule_occurrences (schedule_id, created_at)",
      `CREATE TABLE IF NOT EXISTS room_queues (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS room_queues_by_status ON room_queues (status, updated_at)",
      `CREATE TABLE IF NOT EXISTS integration_checks (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        tool TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        data TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS audit_by_at ON audit_log (at)",
    ],
    "write",
  );
  // Migrate pre-v8 usage_events tables cleanly without dropping rows.
  await safeAlter(db, "ALTER TABLE usage_events ADD COLUMN latency_ms INTEGER");
  await safeAlter(db, "ALTER TABLE usage_events ADD COLUMN fallback_used INTEGER NOT NULL DEFAULT 0");
  await safeAlter(db, "ALTER TABLE usage_events ADD COLUMN fallback_from TEXT");
  await safeAlter(db, "ALTER TABLE usage_events ADD COLUMN error TEXT");
  await safeAlter(db, "ALTER TABLE usage_events ADD COLUMN diagnostics_json TEXT");
  return db;
}

export function db(): Promise<Client> {
  const cached = g.__opencrewbotDb;
  if (cached?.url === APP_DB_URL && cached.schema === SCHEMA_VERSION) return cached.client;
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

function normalizeBot(raw: Bot): Bot {
  const approval = (raw as { approval: string }).approval === "ask" ? "ask_first" : raw.approval;
  const migrated = migrateBotModel(raw);
  const syncModel =
    !migrated && raw.modelConfig?.primary && raw.model !== raw.modelConfig.primary
      ? { model: raw.modelConfig.primary }
      : {};
  return {
    ...raw,
    connections: raw.connections ?? [],
    approval,
    allowList: raw.allowList ?? [],
    capabilities: raw.capabilities ?? [],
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

// ── durable room collaboration queues (Module C restart recovery) ───────

export interface PersistedRoomQueue {
  id: string;
  roomId: string;
  conversationId: string;
  status: "active" | "completed" | "escalated" | "stopped";
  startedAt: string;
  updatedAt: string;
  turns: number;
  tokens: number;
  costUsd: number;
  escalated: string | null;
  seenPrompts: string[];
  completedKeys: string[];
  pending: Array<{
    botId: string;
    route: ChatMessage["route"];
    depth: number;
    type: NonNullable<ChatMessage["collab"]>["type"];
    parentMessageId?: string;
    fromBotId?: string;
  }>;
}

export async function saveRoomQueue(queue: PersistedRoomQueue): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO room_queues (id, room_id, conversation_id, status, created_at, updated_at, data)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data = excluded.data`,
    args: [queue.id, queue.roomId, queue.conversationId, queue.status, queue.startedAt, queue.updatedAt, JSON.stringify(queue)],
  });
}

export async function listActiveRoomQueues(): Promise<PersistedRoomQueue[]> {
  const rows = await (await db()).execute("SELECT data FROM room_queues WHERE status = 'active' ORDER BY updated_at ASC");
  return rows.rows.map((r) => JSON.parse(String(r.data)) as PersistedRoomQueue);
}

export async function listRoomQueues(roomId?: string, limit = 50): Promise<PersistedRoomQueue[]> {
  const rows = roomId
    ? await (await db()).execute({
        sql: "SELECT data FROM room_queues WHERE room_id = ? ORDER BY updated_at DESC LIMIT ?",
        args: [roomId, limit],
      })
    : await (await db()).execute({ sql: "SELECT data FROM room_queues ORDER BY updated_at DESC LIMIT ?", args: [limit] });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as PersistedRoomQueue);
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

export async function getRunRow(id: string): Promise<RunRecord | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM runs WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as RunRecord) : null;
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

/** Atomic compare-and-swap task status transition. Returns true iff updated. */
export async function transitionTaskRowAtomic(
  id: string,
  expectedStatuses: string[],
  next: TaskRecord,
): Promise<boolean> {
  const placeholders = expectedStatuses.map(() => "?").join(", ");
  const res = await (await db()).execute({
    sql: `UPDATE tasks SET status = ?, data = ? WHERE id = ? AND status IN (${placeholders})`,
    args: [next.status, JSON.stringify(next), id, ...expectedStatuses],
  });
  return (res.rowsAffected ?? 0) === 1;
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

// ── approval queue (atomic transitions prevent conflicting decisions) ───

export async function saveApproval(approval: PendingApproval): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO approvals (id, status, requested_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
    args: [approval.id, approval.status, approval.requestedAt, JSON.stringify(approval)],
  });
}

/** Atomic transition from one exact status (e.g. "pending" -> "approved"|"rejected"|"expired"|"cancelled",
 * or "approved" -> "consumed"). Returns true iff this caller won the race. */
export async function transitionApprovalAtomic(
  id: string,
  expectedStatus: PendingApproval["status"],
  next: PendingApproval,
): Promise<boolean> {
  const res = await (await db()).execute({
    sql: "UPDATE approvals SET status = ?, data = ? WHERE id = ? AND status = ?",
    args: [next.status, JSON.stringify(next), id, expectedStatus],
  });
  return (res.rowsAffected ?? 0) === 1;
}

export async function getApproval(id: string): Promise<PendingApproval | null> {
  const rows = await (await db()).execute({ sql: "SELECT data FROM approvals WHERE id = ?", args: [id] });
  return rows.rows[0] ? (JSON.parse(String(rows.rows[0].data)) as PendingApproval) : null;
}

export async function findApprovalByToolCall(conversationId: string, toolCallId: string): Promise<PendingApproval | null> {
  const rows = await (await db()).execute({
    sql: "SELECT data FROM approvals WHERE data LIKE ? ORDER BY requested_at DESC LIMIT 10",
    args: [`%${toolCallId}%`],
  });
  for (const r of rows.rows) {
    const a = JSON.parse(String(r.data)) as PendingApproval;
    if (a.conversationId === conversationId && a.toolCallId === toolCallId) return a;
  }
  return null;
}

export async function findPendingApprovalByTask(taskId: string): Promise<PendingApproval | null> {
  const rows = await (await db()).execute({
    sql: "SELECT data FROM approvals WHERE status = 'pending' AND data LIKE ? ORDER BY requested_at DESC LIMIT 10",
    args: [`%${taskId}%`],
  });
  for (const r of rows.rows) {
    const a = JSON.parse(String(r.data)) as PendingApproval;
    if (a.taskId === taskId) return a;
  }
  return null;
}

export async function listApprovals(status?: PendingApproval["status"], limit = 200): Promise<PendingApproval[]> {
  const rows = status
    ? await (await db()).execute({
        sql: "SELECT data FROM approvals WHERE status = ? ORDER BY requested_at DESC LIMIT ?",
        args: [status, limit],
      })
    : await (await db()).execute({ sql: "SELECT data FROM approvals ORDER BY requested_at DESC LIMIT ?", args: [limit] });
  return rows.rows.map((r) => JSON.parse(String(r.data)) as PendingApproval);
}

// ── schedules & durable occurrences (Module I) ──────────────────────────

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

/** Atomically claim one schedule occurrence key. Returns false if already claimed (prevents duplicates). */
export async function claimScheduleOccurrence(
  occurrenceKey: string,
  scheduleId: string,
  scheduledFor: string,
  status: ScheduleOccurrenceRecord["status"] = "triggered",
): Promise<boolean> {
  const now = new Date().toISOString();
  const res = await (await db()).execute({
    sql: `INSERT OR IGNORE INTO schedule_occurrences (occurrence_key, schedule_id, scheduled_for, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [occurrenceKey, scheduleId, scheduledFor, status, now, now],
  });
  return (res.rowsAffected ?? 0) === 1;
}

export async function updateScheduleOccurrence(
  occurrenceKey: string,
  patch: { runId?: string; status?: ScheduleOccurrenceRecord["status"] },
): Promise<void> {
  const now = new Date().toISOString();
  if (patch.runId !== undefined && patch.status !== undefined) {
    await (await db()).execute({
      sql: "UPDATE schedule_occurrences SET run_id = ?, status = ?, updated_at = ? WHERE occurrence_key = ?",
      args: [patch.runId, patch.status, now, occurrenceKey],
    });
  } else if (patch.status !== undefined) {
    await (await db()).execute({
      sql: "UPDATE schedule_occurrences SET status = ?, updated_at = ? WHERE occurrence_key = ?",
      args: [patch.status, now, occurrenceKey],
    });
  } else if (patch.runId !== undefined) {
    await (await db()).execute({
      sql: "UPDATE schedule_occurrences SET run_id = ?, updated_at = ? WHERE occurrence_key = ?",
      args: [patch.runId, now, occurrenceKey],
    });
  }
}

export async function listScheduleOccurrences(scheduleId?: string, limit = 100): Promise<ScheduleOccurrenceRecord[]> {
  const rows = scheduleId
    ? await (await db()).execute({
        sql: "SELECT occurrence_key, schedule_id, scheduled_for, run_id, status, created_at, updated_at FROM schedule_occurrences WHERE schedule_id = ? ORDER BY created_at DESC LIMIT ?",
        args: [scheduleId, limit],
      })
    : await (await db()).execute({
        sql: "SELECT occurrence_key, schedule_id, scheduled_for, run_id, status, created_at, updated_at FROM schedule_occurrences ORDER BY created_at DESC LIMIT ?",
        args: [limit],
      });
  return rows.rows.map((r) => ({
    occurrenceKey: String(r.occurrence_key),
    scheduleId: String(r.schedule_id),
    scheduledFor: String(r.scheduled_for),
    runId: r.run_id ? String(r.run_id) : undefined,
    status: String(r.status) as ScheduleOccurrenceRecord["status"],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

// ── integration verification checks (Module H) ──────────────────────────

export interface IntegrationCheckRecord {
  id: string;
  verificationState: IntegrationVerificationState;
  checkedAt: string;
  lastVerifiedAt?: string;
  detail?: string;
  lastError?: string;
  latencyMs?: number;
}

export async function saveIntegrationCheck(record: IntegrationCheckRecord): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO integration_checks (id, status, checked_at, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at, data = excluded.data`,
    args: [record.id, record.verificationState, record.checkedAt, JSON.stringify(record)],
  });
}

export async function listIntegrationChecks(): Promise<Map<string, IntegrationCheckRecord>> {
  const rows = await (await db()).execute("SELECT data FROM integration_checks");
  const out = new Map<string, IntegrationCheckRecord>();
  for (const r of rows.rows) {
    const rec = JSON.parse(String(r.data)) as IntegrationCheckRecord;
    out.set(rec.id, rec);
  }
  return out;
}

// ── idempotency keys (Module D external writes) ─────────────────────────

export interface IdempotencyRecord {
  key: string;
  tool: string;
  status: "in_flight" | "succeeded" | "failed" | "ambiguous";
  resultJson?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export async function claimIdempotencyKey(key: string, tool: string): Promise<{ acquired: boolean; existing?: IdempotencyRecord }> {
  const now = new Date().toISOString();
  const res = await (await db()).execute({
    sql: `INSERT OR IGNORE INTO idempotency_keys (key, tool, status, created_at, updated_at) VALUES (?, ?, 'in_flight', ?, ?)`,
    args: [key, tool, now, now],
  });
  if ((res.rowsAffected ?? 0) === 1) return { acquired: true };
  const row = await (await db()).execute({
    sql: "SELECT key, tool, status, result_json, error, created_at, updated_at FROM idempotency_keys WHERE key = ?",
    args: [key],
  });
  const r = row.rows[0];
  return {
    acquired: false,
    existing: r
      ? {
          key: String(r.key),
          tool: String(r.tool),
          status: String(r.status) as IdempotencyRecord["status"],
          resultJson: r.result_json ? String(r.result_json) : undefined,
          error: r.error ? String(r.error) : undefined,
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        }
      : undefined,
  };
}

export async function finishIdempotencyKey(
  key: string,
  status: "succeeded" | "failed" | "ambiguous",
  payload?: { result?: unknown; error?: string },
): Promise<void> {
  await (await db()).execute({
    sql: "UPDATE idempotency_keys SET status = ?, result_json = ?, error = ?, updated_at = ? WHERE key = ?",
    args: [
      status,
      payload?.result !== undefined ? JSON.stringify(payload.result).slice(0, 20_000) : null,
      payload?.error ?? null,
      new Date().toISOString(),
      key,
    ],
  });
}

// ── audit log (append-only; Module G) ───────────────────────────────────

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  target?: string;
  argsPreview?: string;
  argsHash?: string;
  approvalId?: string;
  runId?: string;
  taskId?: string;
  attemptId?: string;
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

// ── usage events (measured tokens, latency, fallback, estimated cost) ───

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
  /** null when pricing is unknown — never coerced to 0 for hosted models. */
  costUsd: number | null;
  latencyMs?: number | null;
  fallbackUsed?: boolean;
  fallbackFrom?: string;
  error?: string;
  /** Sanitized inference budget/rate-limit diagnostic snapshots (no keys or raw prompts). */
  diagnostics?: InferenceDiagnostic[];
  createdAt: string;
}

export async function saveUsageEvent(event: UsageEvent): Promise<void> {
  await (await db()).execute({
    sql: `INSERT INTO usage_events
          (id, conversation_id, run_id, task_id, bot_id, model, provider, input_tokens, output_tokens, cost_usd, latency_ms, fallback_used, fallback_from, error, diagnostics_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      event.latencyMs ?? null,
      event.fallbackUsed ? 1 : 0,
      event.fallbackFrom ?? null,
      event.error ?? null,
      event.diagnostics?.length ? JSON.stringify(event.diagnostics.slice(-8)) : null,
      event.createdAt,
    ],
  });
}

export interface UsageBucket {
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD across priced events only; null when every event in this bucket had unknown pricing. */
  costUsd: number;
  estimatedCostUsd: number | null;
  pricedEvents: number;
  unpricedEvents: number;
  requests: number;
  avgLatencyMs: number | null;
  fallbacks: number;
  errors: number;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  /** Sum across priced events (backward compatible field). Always inspect unpricedEvents / hasUnpricedUsage. */
  costUsd: number;
  estimatedCostUsd: number | null;
  requests: number;
  pricedEvents: number;
  unpricedEvents: number;
  hasUnpricedUsage: boolean;
  avgLatencyMs: number | null;
  fallbacks: number;
  errors: number;
  byProvider: Array<{ provider: string } & UsageBucket>;
  byBot: Array<{ botId: string } & UsageBucket>;
  byRun: Array<{ runId: string } & UsageBucket>;
  recent: UsageEvent[];
}

function roll(rows: Array<Record<string, unknown>>, sqlKey: string, jsKey: string): Array<Record<string, unknown>> {
  return rows.map((r) => {
    const pricedEvents = Number(r.priced_events ?? 0);
    const unpricedEvents = Number(r.unpriced_events ?? 0);
    const sumCost = Math.round(Number(r.cost ?? 0) * 1e6) / 1e6;
    return {
      [jsKey]: String(r[sqlKey] ?? "unknown"),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      costUsd: sumCost,
      estimatedCostUsd: pricedEvents > 0 ? sumCost : null,
      pricedEvents,
      unpricedEvents,
      requests: Number(r.requests ?? 0),
      avgLatencyMs: r.avg_latency !== null && r.avg_latency !== undefined ? Math.round(Number(r.avg_latency)) : null,
      fallbacks: Number(r.fallbacks ?? 0),
      errors: Number(r.errors ?? 0),
    };
  });
}

export async function runUsageTotals(runId: string): Promise<{ requests: number; tokens: number; estimatedCostUsd: number | null }> {
  const rows = await (await db()).execute({
    sql: `SELECT COUNT(*) AS requests,
                 COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
                 SUM(cost_usd) AS cost,
                 SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS priced
          FROM usage_events WHERE run_id = ?`,
    args: [runId],
  });
  const r = rows.rows[0] ?? {};
  const priced = Number(r.priced ?? 0);
  return {
    requests: Number(r.requests ?? 0),
    tokens: Number(r.tokens ?? 0),
    estimatedCostUsd: priced > 0 ? Math.round(Number(r.cost ?? 0) * 1e6) / 1e6 : null,
  };
}

export async function usageSummary(since?: string): Promise<UsageSummary> {
  const client = await db();
  const where = since ? "WHERE created_at >= ?" : "";
  const args = since ? [since] : [];
  const agg = `COUNT(*) AS requests,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(cost_usd), 0) AS cost,
               SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS priced_events,
               SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced_events,
               AVG(latency_ms) AS avg_latency,
               COALESCE(SUM(fallback_used), 0) AS fallbacks,
               SUM(CASE WHEN error IS NOT NULL AND error != '' THEN 1 ELSE 0 END) AS errors`;
  const totals = await client.execute({ sql: `SELECT ${agg} FROM usage_events ${where}`, args });
  const byProvider = await client.execute({
    sql: `SELECT provider, ${agg} FROM usage_events ${where} GROUP BY provider ORDER BY input_tokens + output_tokens DESC`,
    args,
  });
  const byBot = await client.execute({
    sql: `SELECT bot_id, ${agg} FROM usage_events ${where} GROUP BY bot_id ORDER BY input_tokens + output_tokens DESC`,
    args,
  });
  const byRun = await client.execute({
    sql: `SELECT run_id, ${agg} FROM usage_events ${where ? `${where} AND run_id IS NOT NULL` : "WHERE run_id IS NOT NULL"} GROUP BY run_id ORDER BY MAX(created_at) DESC LIMIT 100`,
    args,
  });
  const recentRows = await client.execute({
    sql: `SELECT id, conversation_id, run_id, task_id, bot_id, model, provider, input_tokens, output_tokens, cost_usd, latency_ms, fallback_used, fallback_from, error, diagnostics_json, created_at
          FROM usage_events ${where} ORDER BY created_at DESC LIMIT 50`,
    args,
  });
  const t = totals.rows[0] ?? {};
  const pricedEvents = Number(t.priced_events ?? 0);
  const unpricedEvents = Number(t.unpriced_events ?? 0);
  const sumCost = Math.round(Number(t.cost ?? 0) * 1e6) / 1e6;
  return {
    inputTokens: Number(t.input_tokens ?? 0),
    outputTokens: Number(t.output_tokens ?? 0),
    costUsd: sumCost,
    estimatedCostUsd: pricedEvents > 0 ? sumCost : null,
    requests: Number(t.requests ?? 0),
    pricedEvents,
    unpricedEvents,
    hasUnpricedUsage: unpricedEvents > 0,
    avgLatencyMs: t.avg_latency !== null && t.avg_latency !== undefined ? Math.round(Number(t.avg_latency)) : null,
    fallbacks: Number(t.fallbacks ?? 0),
    errors: Number(t.errors ?? 0),
    byProvider: roll(byProvider.rows as Array<Record<string, unknown>>, "provider", "provider") as unknown as UsageSummary["byProvider"],
    byBot: roll(byBot.rows as Array<Record<string, unknown>>, "bot_id", "botId") as unknown as UsageSummary["byBot"],
    byRun: roll(byRun.rows as Array<Record<string, unknown>>, "run_id", "runId") as unknown as UsageSummary["byRun"],
    recent: recentRows.rows.map((r) => ({
      id: String(r.id),
      conversationId: r.conversation_id ? String(r.conversation_id) : undefined,
      runId: r.run_id ? String(r.run_id) : undefined,
      taskId: r.task_id ? String(r.task_id) : undefined,
      botId: r.bot_id ? String(r.bot_id) : undefined,
      model: String(r.model),
      provider: String(r.provider),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      costUsd: r.cost_usd !== null && r.cost_usd !== undefined ? Number(r.cost_usd) : null,
      latencyMs: r.latency_ms !== null && r.latency_ms !== undefined ? Number(r.latency_ms) : null,
      fallbackUsed: Boolean(r.fallback_used),
      fallbackFrom: r.fallback_from ? String(r.fallback_from) : undefined,
      error: r.error ? String(r.error) : undefined,
      diagnostics: r.diagnostics_json
        ? (() => {
            try {
              return JSON.parse(String(r.diagnostics_json)) as InferenceDiagnostic[];
            } catch {
              return undefined;
            }
          })()
        : undefined,
      createdAt: String(r.created_at),
    })),
  };
}
