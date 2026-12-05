// Types shared by the server and the browser. Everything here is plain JSON.

export type ApprovalMode = "ask" | "full";

/** Which permission policy a bot runs under (PRD FR-G1). */
export type PermissionLevel = "ask_first" | "controlled" | "full";

/** Per-agent model config: a primary ref plus an ordered fallback chain (PRD FR-J2). */
export interface BotModelConfig {
  /** e.g. "google/gemini-2.5-flash", "nebius/MiniMaxAI/MiniMax-M3", "local/qwen3:8b". */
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
  /** Optional readiness verification from a preflight probe (never inferred solely from env key presence). */
  verified?: boolean;
  lastCheckedAt?: string;
  error?: string;
}

export interface BotTools {
  /** Web search & extract tools (Tavily when configured, keyless DuckDuckGo/Wikipedia otherwise). */
  webSearch: boolean;
  /** Read and update the bot's MEMORY.md. */
  memory: boolean;
  /** Let the model write one TypeScript function inside QuickJS isolate. */
  codeMode: boolean;
  /** A real browser (Playwright/Browserbase) the bot can drive. */
  browser: boolean;
  /** The bot may stop and ask you a question with a card in chat. */
  askUser: boolean;
  /** analyze_data: deterministic CSV/XLSX computations, funnel analysis, and SVG charts (Module F). */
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
  /** Connection ids this bot may use: `composio:<toolkit>`, `mcp:<serverId>`, or `direct:<id>`. */
  connections: string[];
  /** Permission level (PRD FR-G1). Legacy rows with "ask" normalize to "ask_first". */
  approval: PermissionLevel;
  /** Explicitly pre-approved tools/prefixes that skip approval in `controlled` mode. */
  allowList?: string[];
  /** Capabilities advertised for intelligent Chief-of-Staff routing (Module A/B). */
  capabilities?: string[];
  /** Expected output format summary for this specialist (Module B). */
  outputFormat?: string;
  /** Memory scope descriptor (e.g. "agent", "shared-project", path). */
  memoryScope?: string;
  /** Skill names from the agent spec; matched skills load per task (Module F). */
  skills?: string[];
  /** Set when this bot is hot-loaded from an /agents spec file (Module B). */
  agentSpecPath?: string;
  pinned: boolean;
  createdAt: string;
}

export type BotInput = Omit<Bot, "id" | "createdAt" | "handle" | "connections"> & {
  handle?: string;
  connections?: string[];
};

export type RoomResponder = "auto" | "lead" | "everyone";

/** Collaboration loop limits (PRD FR-C3 / Module C). */
export interface RoomLimits {
  /** How many bot-to-bot hand-offs deep one person message can go. */
  maxDepth: number;
  /** Max bot replies per person message before the room stops and asks. */
  maxTurns: number;
  /** Estimated spend cap for one room run in USD (0 = no cap). Note: estimate only where pricing is known. */
  budgetUsd: number;
  /** Time budget for one room collaboration wave in ms (0 = default 180s). */
  maxDurationMs?: number;
  /** Token budget (input + output) for one room collaboration wave (0 = no cap). */
  maxTokens?: number;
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
  accessedAt?: string;
  excerpt?: string;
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
      approvalId?: string;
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

export type CollaborationMessageType =
  | "delegate"
  | "question"
  | "share"
  | "challenge"
  | "verify_request"
  | "result";

export interface ChatMessage {
  id: string;
  conversationId: ConversationId;
  role: "user" | "bot" | "notice";
  botId?: string;
  createdAt: string;
  status: MessageStatus;
  parts: Part[];
  model?: string;
  usage?: {
    input: number;
    output: number;
    costUsd: number | null;
    latencyMs?: number;
    fallbackUsed?: boolean;
    fallbackFrom?: string;
  };
  route?: RouteNote;
  error?: string;
  /** Structured collaboration metadata & persisted parent-child links (Module C). */
  collab?: {
    type: CollaborationMessageType;
    /** Bot-to-bot hand-off depth for delegate messages. */
    depth?: number;
    /** Parent message that triggered this delegation/response. */
    parentMessageId?: string;
    /** Originating bot (for handoffs/challenges/verification requests). */
    fromBotId?: string;
    /** Queue/session identifier linking a collaboration wave across restarts. */
    sessionId?: string;
    /** Explicit target bot ids if mentioned. */
    targetBotIds?: string[];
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
  structuredOutput?: boolean;
  inputPerM: number | null;
  outputPerM: number | null;
  live: boolean;
  pricingNote?: string;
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
  | { type: "integrations-changed" }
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

/** A remote or bounded local stdio MCP server. Tokens never leave the server. */
export interface McpServer {
  id: string;
  name: string;
  url: string;
  transport?: "http" | "stdio";
  hasToken: boolean;
  headerNames: string[];
  allowedDirs?: string[];
  lastVerifiedAt?: string;
  toolCount?: number;
  lastError?: string;
}

export interface ConnectionsState {
  composio: { enabled: boolean; apps: ComposioApp[]; error?: string };
  mcpServers: McpServer[];
}

/** Something a bot can be given access to. */
export interface ConnectionOption {
  id: string;
  name: string;
  kind: "composio" | "mcp" | "direct";
  logo?: string;
}

// ── integrations (Module H — honest verification states) ────────────────

export type IntegrationVerificationState =
  | "not_configured"
  | "configured_unverified"
  | "connected_verified"
  | "auth_failed"
  | "rate_limited"
  | "unavailable"
  | "simulated";

export type IntegrationStatusBadge =
  | "LIVE"
  | "CONFIGURED_UNVERIFIED"
  | "NOT_CONFIGURED"
  | "AUTH_FAILED"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "MOCK";

export interface IntegrationStatus {
  id: "github" | "notion" | "slack" | "mcp" | "composio" | "gmail";
  label: string;
  /** High-level status badge. LIVE requires a real verified check (never set merely because a key exists). */
  status: IntegrationStatusBadge;
  /** Granular verification state per Module H requirements. */
  verificationState: IntegrationVerificationState;
  /** Whether integration code is implemented in this codebase (distinct from live-verified). */
  codeImplemented: boolean;
  envKeys: string[];
  /** What the integration can do once configured and verified. */
  abilities: string[];
  /** ISO timestamp of last connectivity check attempt. */
  lastCheckedAt?: string;
  /** ISO timestamp of last successful real API / tool-discovery check. */
  lastVerifiedAt?: string;
  /** Non-secret diagnostic summary (e.g. HTTP status, rate-limit reset, tool count). */
  detail?: string;
  lastError?: string;
  latencyMs?: number;
}

// ── approvals & tool metadata (Module G) ────────────────────────────────

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "consumed" | "cancelled";

export type ToolCapabilityKind = "read" | "write" | "execute";
export type ToolSensitivity = "low" | "medium" | "high" | "critical";

export interface ToolMetadata {
  name: string;
  capability: ToolCapabilityKind;
  scope: "local" | "external";
  sensitivity: ToolSensitivity;
  resourceScope: string;
  requiredPermission: "none" | "controlled_allow" | "explicit_approval" | "denied";
  sideEffects: string;
  known: boolean;
}

export interface PendingApproval {
  id: string;
  botId?: string;
  botName?: string;
  /** Tool about to run, e.g. "notion_append_block" or "github_create_issue". */
  tool: string;
  /** Human-readable one-liner of what would happen. */
  preview: string;
  /** Secret-redacted truncated args for display. */
  argsPreview?: string;
  /** SHA-256 binding digest over agent + tool + exact args + destination + task + run + attempt. */
  argsHash?: string;
  /** Target external resource / destination (e.g. repo owner/name, Notion pageId, Slack channel). */
  destination?: string;
  /** Potential consequences / side effects surfaced to the reviewer. */
  consequences?: string;
  /** Sensitivity classification from ToolMetadata. */
  sensitivity?: ToolSensitivity;
  level: PermissionLevel;
  status: ApprovalStatus;
  /** Linked orchestration task / run / execution attempt. */
  taskId?: string;
  runId?: string;
  attemptId?: string;
  /** Linked chat conversation & Mastra toolCallId (for unified chat + Approval Centre decisions). */
  conversationId?: string;
  toolCallId?: string;
  requestedAt: string;
  expiresAt?: string;
  decidedAt?: string;
  decidedBy?: string;
  consumedAt?: string;
  reason?: string;
}

// ── execution engine (Module D) ─────────────────────────────────────────

export type TaskStatus = "pending" | "running" | "waiting_approval" | "succeeded" | "failed" | "cancelled" | "timed_out";

export type RunStatus =
  | "planning"
  | "running"
  | "waiting_approval"
  | "done"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface TaskEvent {
  at: string;
  type:
    | "created"
    | "assigned"
    | "started"
    | "checkpoint"
    | "succeeded"
    | "retry_scheduled"
    | "failed"
    | "timed_out"
    | "cancelled"
    | "stale_result_rejected"
    | "ambiguous_external"
    | "approval_requested"
    | "approved"
    | "rejected"
    | "superseded"
    | "note";
  detail?: string;
  attemptId?: string;
}

export interface DispatchedExternalAction {
  tool: string;
  idempotencyKey: string;
  destination?: string;
  at: string;
  status: "in_flight" | "succeeded" | "failed" | "ambiguous";
  reconciled?: boolean;
  note?: string;
}

export interface TaskRecord {
  id: string;
  runId: string;
  /** Plan-level key preserved for graph inspection (e.g. "t1"). */
  planKey?: string;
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
  /** Classification of the last failure for retry / reconciliation safety. */
  errorKind?: "retryable" | "non_retryable" | "timeout" | "cancelled" | "ambiguous_external";
  retries: number;
  /** Total execution attempts launched (1-indexed once started). */
  attemptCount?: number;
  /** Generation token for the currently active attempt — blocks stale late results. */
  activeAttemptId?: string;
  maxRetries: number;
  timeoutMs: number;
  needsApproval: boolean;
  approvalId?: string;
  approval?: { granted: boolean; decidedBy?: string; at?: string; reason?: string };
  /** Skills & tools recommended by the Chief of Staff plan. */
  skillsRequired?: string[];
  toolsRequired?: string[];
  expectedOutput?: string;
  /** True when a mid-run interruption superseded this task so its output never enters the final deliverable. */
  superseded?: boolean;
  /** Revision generation (0 = initial plan, 1+ = post-interruption re-plan). */
  revision?: number;
  /** External side-effecting call log for idempotency & ambiguous-failure reconciliation. */
  externalActions?: DispatchedExternalAction[];
  /** Durable last checkpoint string. */
  checkpoint?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  createdAt: string;
  updatedAt: string;
  history: TaskEvent[];
}

export interface ConcurrencyOverlap {
  taskA: string;
  taskB: string;
  overlapMs: number;
  from: string;
  to: string;
}

export interface ConcurrencyEvidence {
  maxConcurrent: number;
  overlaps: ConcurrencyOverlap[];
  verified: boolean;
}

export interface RunRevision {
  revision: number;
  at: string;
  instruction: string;
  preservedTaskIds: string[];
  cancelledTaskIds: string[];
  addedTaskIds: string[];
  planningMode: "live_llm" | "heuristic";
}

export interface RunBudget {
  maxRequests?: number;
  maxTokens?: number;
  /** Practical estimated cost limit (USD) where model pricing is known — NOT a hard provider billing guarantee. */
  maxEstimatedCostUsd?: number;
}

export interface MissingSpecialistProposal {
  name: string;
  role: string;
  reason: string;
  suggestedSkills: string[];
  permissionLevel: "ask_first" | "controlled";
  description: string;
}

export interface RunRecord {
  id: string;
  title: string;
  /** The user's original instruction. */
  instruction: string;
  status: RunStatus;
  /** Explicit honesty label for how the plan was produced. Never marks heuristic fallback as live_llm. */
  planningMode?: "live_llm" | "heuristic" | "mixed";
  /** Explicit honesty label for how tasks actually executed. */
  executionMode?: "live" | "mock" | "mixed";
  /** Why the planner fell back to heuristic (when applicable). */
  plannerFallbackReason?: string;
  /** Validated plan JSON (Module A) — kept for transparency and re-planning. */
  plan?: unknown;
  /** Distinct classification of the final deliverable. */
  deliverableKind?: "complete" | "partial" | "failed" | "cancelled";
  /** The consolidated deliverable (Module A), built from actual completed task outputs only. */
  deliverable?: string;
  /** Specialist gaps detected during planning (can be created with human confirmation). */
  missingSpecialists?: MissingSpecialistProposal[];
  /** Non-fatal routing notices (e.g. unknown agent remapped by capability). */
  routingWarnings?: string[];
  /** Wall-clock overlap evidence computed from actual persisted task timestamps. */
  concurrencyEvidence?: ConcurrencyEvidence;
  /** Mid-run interruption revision log. */
  revisions?: RunRevision[];
  /** Optional run-level request/token/estimated-cost budget. */
  budget?: RunBudget;
  error?: string;
  conversationId?: string;
  /** Set when a schedule (Module I) started this run. */
  scheduleId?: string;
  /** Durable occurrence key preventing duplicate scheduled execution. */
  occurrenceKey?: string;
  createdAt: string;
  completedAt?: string;
}

// ── scheduled workflows (Module I) ──────────────────────────────────────

export type ScheduleRecurrence =
  | { kind: "interval"; everyMinutes: number }
  | { kind: "daily"; atTime: string }
  | { kind: "weekly"; weekday: number; atTime: string };

export type ScheduleRunState =
  | "triggered"
  | "planning"
  | "running"
  | "waiting_approval"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";

export interface ScheduleOccurrenceRecord {
  occurrenceKey: string;
  scheduleId: string;
  scheduledFor: string;
  runId?: string;
  status: ScheduleRunState | "skipped_overlap";
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRecord {
  id: string;
  name: string;
  /** The instruction the Chief of Staff runs each time. */
  instruction: string;
  recurrence: ScheduleRecurrence;
  enabled: boolean;
  /** Conversation the scheduled run reports into, when set. */
  conversationId?: string;
  /** IANA timezone label used for display/documentation (storage is UTC ISO-8601). */
  timezone?: string;
  /** What happens on boot when one or more runs were missed while stopped. */
  missedRunPolicy?: "catch_up_once" | "skip";
  /** Prevent launching a new occurrence while the previous run is still active. Default true. */
  preventOverlap?: boolean;
  /** Optional model/token/cost budget inherited by triggered runs. */
  budget?: RunBudget;
  lastRunId?: string;
  lastRunAt?: string;
  lastCompletedAt?: string;
  nextRunAt: string;
  /** Terminal/live lifecycle status reflecting the actual run (never "completed" merely on start). */
  lastStatus?: ScheduleRunState;
  lastError?: string;
  occurrenceCount?: number;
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
  skillsRequired?: string[];
  toolsRequired?: string[];
  expectedOutput?: string;
  revision?: number;
}

// ── persistent memory metadata (Module E) ───────────────────────────────

export interface MemoryProvenanceEntry {
  title: string;
  remembered: string;
  when?: string;
  why?: string;
  source?: string;
  related?: string;
}

export interface MemoryFileRecord {
  scope: string;
  label: string;
  kind: "shared" | "agent" | "room";
  path: string;
  content: string;
  revision: string;
  bytes: number;
  updatedAt?: string;
  entries: MemoryProvenanceEntry[];
}

// ── sanitized inference budgeting & rate-limit diagnostics ──────────────

export interface InferenceDiagnostic {
  id: string;
  at: string;
  caller: "planner" | "turn" | "direct";
  runId?: string;
  taskId?: string;
  conversationId?: string;
  botId?: string;
  primaryModel: string;
  selectedModel: string;
  isFallback: boolean;
  provider: string;
  limitTpm: number | null;
  limitMaxRequestTokens: number | null;
  limitMaxOutputTokens: number;
  estimatedInputTokens: number;
  toolSchemaTokens: number;
  reasoningReserveTokens: number;
  requestedOutputTokens: number;
  totalEstimatedTokens: number;
  actualInputTokens?: number;
  actualOutputTokens?: number;
  reductionActions: string[];
  rateLimitWaitMs: number;
  latencyMs: number;
  outcome: "succeeded" | "failed" | "aborted" | "rejected_oversized";
  errorKind?: string;
  /** Redacted, truncated error message — never contains API keys or prompt content. */
  error?: string;
}

