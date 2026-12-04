// Types shared by the server and the browser. Everything here is plain JSON.

export type ApprovalMode = "ask" | "full";

/** Which permission policy a bot runs under (PRD FR-G1). */
export type PermissionLevel = "ask_first" | "controlled" | "full";

/** Per-agent model config: a primary ref plus an ordered fallback chain (PRD FR-J2). */
export interface BotModelConfig {
  /** e.g. "nebius/MiniMaxAI/MiniMax-M3", "anthropic/claude-sonnet-4-5", "local/qwen3:8b". */
  primary: string;
  /** Tried in order when the primary fails. Refs with unset env keys are skipped. */
  fallback: string[];
}

export interface ProviderStatus {
  id: string;
  label: string;
  /** How models are resolved: the Mastra registry (env key) or an explicit OpenAI-compatible URL. */
  kind: "registry" | "openai-compatible" | "mock";
  configured: boolean;
  /** The env keys that must be set, for display. Values are never returned. */
  envKeys: string[];
  note?: string;
}

export interface BotTools {
  /** Tavily search, extract and crawl. */
  webSearch: boolean;
  /** Read and update the bot's MEMORY.md. */
  memory: boolean;
  /** Let the model write one TypeScript function that calls several tools at once. */
  codeMode: boolean;
  /** A real browser (Playwright) the bot can drive. */
  browser: boolean;
  /** The bot may stop and ask you a question with a card in chat. */
  askUser: boolean;
  /** analyse_data: real CSV computations and charts (module F tool registry). */
  dataAnalysis?: boolean;
}

export interface Bot {
  id: string;
  name: string;
  /** Lowercase handle used for @mentions in rooms. */
  handle: string;
  title: string;
  description: string;
  instructions: string;
  emoji: string;
  color: string;
  model: string;
  /** Multi-model config. Falls back to `{ primary: model, fallback: [] }` when unset. */
  modelConfig?: BotModelConfig;
  tools: BotTools;
  /** Connection ids this bot may use: `composio:<toolkit>` or `mcp:<serverId>`. */
  connections: string[];
  /** Permission level (PRD FR-G1). Legacy rows with "ask" normalize to "ask_first". */
  approval: PermissionLevel;
  /** Tool name prefixes that skip the ask in `controlled` mode. Empty: sensitive tools ask. */
  allowList?: string[];
  /** Skill names from the agent spec; matched skills load per task (module F). */
  skills?: string[];
  /** Set when this bot is hot-loaded from an /agents spec file (module B). */
  agentSpecPath?: string;
  pinned: boolean;
  createdAt: string;
}

export type BotInput = Omit<Bot, "id" | "createdAt" | "handle" | "connections"> & { handle?: string; connections?: string[] };

export type RoomResponder = "auto" | "lead" | "everyone";

/** Collaboration loop limits (PRD FR-C3). */
export interface RoomLimits {
  /** How many bot-to-bot hand-offs deep one person message can go. */
  maxDepth: number;
  /** Max bot replies per person message before the room stops and asks. */
  maxTurns: number;
  /** Spend cap for one room run in USD (0 = no cap). */
  budgetUsd: number;
}

export interface Room {
  id: string;
  name: string;
  topic: string;
  emoji: string;
  memberIds: string[];
  leadId: string | null;
  responder: RoomResponder;
  /** Sequential (one bot at a time) or parallel (responders run together). */
  mode?: "sequential" | "parallel";
  limits?: RoomLimits;
  pinned: boolean;
  createdAt: string;
}

export type RoomInput = Omit<Room, "id" | "createdAt">;

/** `dm:<botId>` or `room:<roomId>`. */
export type ConversationId = string;

export interface Source {
  title: string;
  url: string;
}

export type ToolStatus = "running" | "awaiting-approval" | "done" | "error" | "denied";

export type Part =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | {
      kind: "tool";
      toolCallId: string;
      name: string;
      label: string;
      detail?: string;
      status: ToolStatus;
      preview?: string;
      sources?: Source[];
    }
  | {
      kind: "question";
      toolCallId: string;
      question: string;
      options: { label: string; description?: string }[];
      answer?: string;
    };

export type MessageStatus = "streaming" | "done" | "error" | "stopped";

export interface RouteNote {
  by: "mention" | "jev" | "lead" | "everyone" | "handoff";
  confidence?: number;
}

export interface ChatMessage {
  id: string;
  conversationId: ConversationId;
  role: "user" | "bot" | "notice";
  botId?: string;
  createdAt: string;
  status: MessageStatus;
  parts: Part[];
  model?: string;
  usage?: { input: number; output: number; costUsd: number | null };
  route?: RouteNote;
  error?: string;
  /** Collaboration typing (PRD FR-C2), recorded by the room runner. */
  collab?: {
    type: "delegate" | "question" | "share" | "challenge" | "verify_request" | "result";
    /** Bot-to-bot hand-off depth for delegate messages. */
    depth?: number;
  };
}

export interface ConversationSummary {
  id: ConversationId;
  lastMessage?: { text: string; createdAt: string; author: string };
  running: string[];
  unread: number;
}

export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  context: number;
  tools: boolean;
  reasoning: boolean;
  vision: boolean;
  inputPerM: number | null;
  outputPerM: number | null;
  live: boolean;
}

export interface AppStatus {
  mock: boolean;
  keys: { nebius: boolean; tavily: boolean; jev: boolean; browserbase: boolean; composio: boolean };
  providers: ProviderStatus[];
  dataDir: string;
}

/** Events the server pushes to the browser over one SSE stream. */
export type ServerEvent =
  | { type: "message"; message: ChatMessage }
  | { type: "delta"; conversationId: ConversationId; messageId: string; partIndex: number; kind: "text" | "reasoning"; delta: string }
  | { type: "running"; conversationId: ConversationId; botIds: string[] }
  | { type: "bots-changed" }
  | { type: "rooms-changed" }
  | { type: "memory-changed"; botId: string }
  | { type: "runs-changed" }
  | { type: "tasks-changed"; runId?: string }
  | { type: "approvals-changed" }
  | { type: "schedules-changed" }
  /** A bot's Browserbase live view opened (url) or closed (null). */
  | { type: "browser-session"; botId: string; liveUrl: string | null }
  | { type: "connections-changed" };

/** An app from Composio's catalog, with this install's connection state. */
export interface ComposioApp {
  slug: string;
  name: string;
  logo?: string;
  connected: boolean;
}

/** A remote MCP server you added. The token never leaves the server. */
export interface McpServer {
  id: string;
  name: string;
  url: string;
  hasToken: boolean;
  headerNames: string[];
}

export interface ConnectionsState {
  composio: { enabled: boolean; apps: ComposioApp[]; error?: string };
  mcpServers: McpServer[];
}

/** Something a bot can be given access to. */
export interface ConnectionOption {
  id: string;
  name: string;
  kind: "composio" | "mcp";
  logo?: string;
}

// ── integrations (PRD module H) ─────────────────────────────────────────

export interface IntegrationStatus {
  id: "github" | "notion" | "slack" | "mcp" | "composio" | "gmail";
  label: string;
  /** LIVE: real API calls with a configured token. NOT_CONFIGURED: real code, no token. MOCK: scripted output. */
  status: "LIVE" | "NOT_CONFIGURED" | "MOCK";
  envKeys: string[];
  /** What the integration can do once configured. */
  abilities: string[];
}

// ── approvals (PRD module G) ────────────────────────────────────────────

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface PendingApproval {
  id: string;
  botId?: string;
  botName?: string;
  /** Tool about to run, e.g. "mcp_github_create_issue" or a task action. */
  tool: string;
  /** Human-readable one-liner of what would happen. */
  preview: string;
  /** Truncated args for display; never contains secrets. */
  argsPreview?: string;
  level: PermissionLevel;
  status: ApprovalStatus;
  /** Linked orchestration task, when the gate is parking a task. */
  taskId?: string;
  runId?: string;
  conversationId?: string;
  requestedAt: string;
  decidedAt?: string;
  decidedBy?: string;
  reason?: string;
}

// ── execution engine (PRD module D) ─────────────────────────────────────

export type TaskStatus = "pending" | "running" | "waiting_approval" | "succeeded" | "failed" | "cancelled" | "timed_out";

export type RunStatus = "planning" | "running" | "waiting_approval" | "done" | "failed" | "cancelled" | "interrupted";

export interface TaskEvent {
  at: string;
  type: "created" | "assigned" | "started" | "succeeded" | "retry_scheduled" | "failed" | "timed_out" | "cancelled" | "approval_requested" | "approved" | "rejected" | "note";
  detail?: string;
}

export interface TaskRecord {
  id: string;
  runId: string;
  title: string;
  /** What the task needs: "research", "analysis", "writing", "code-review", … */
  capability: string;
  agentId: string;
  dependsOn: string[];
  status: TaskStatus;
  /** The instruction this task gives its agent. */
  input: string;
  output?: string;
  error?: string;
  retries: number;
  maxRetries: number;
  timeoutMs: number;
  needsApproval: boolean;
  approval?: { granted: boolean; decidedBy?: string; at?: string; reason?: string };
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
  history: TaskEvent[];
}

export interface RunRecord {
  id: string;
  title: string;
  /** The user's original instruction. */
  instruction: string;
  status: RunStatus;
  /** Validated plan JSON (PRD FR-A1) — kept for transparency and re-planning. */
  plan?: unknown;
  /** The consolidated deliverable (PRD FR-A6), set when the run finishes. */
  deliverable?: string;
  error?: string;
  conversationId?: string;
  /** Set when a schedule (module I) started this run. */
  scheduleId?: string;
  createdAt: string;
  completedAt?: string;
}

// ── scheduled workflows (PRD module I) ──────────────────────────────────

export type ScheduleRecurrence =
  | { kind: "interval"; everyMinutes: number }
  | { kind: "daily"; atTime: string }
  | { kind: "weekly"; weekday: number; atTime: string };

export interface ScheduleRecord {
  id: string;
  name: string;
  /** The instruction the Chief of Staff runs each time. */
  instruction: string;
  recurrence: ScheduleRecurrence;
  enabled: boolean;
  /** Conversation the scheduled run reports into, when set. */
  conversationId?: string;
  lastRunAt?: string;
  nextRunAt: string;
  lastStatus?: "ok" | "failed";
  lastError?: string;
  createdAt: string;
}

export interface TaskDraft {
  title: string;
  capability: string;
  agentId: string;
  /** Stable plan-level key; `dependsOn` entries reference these keys and are
   * remapped to real task ids when the tasks are created. */
  key?: string;
  dependsOn?: string[];
  input: string;
  needsApproval?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
}
