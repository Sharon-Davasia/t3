import type {
  AppStatus,
  Bot,
  BotInput,
  ChatMessage,
  ComposioApp,
  ConnectionsState,
  ConversationId,
  ConversationSummary,
  IntegrationStatus,
  McpServer,
  MemoryFileRecord,
  MemoryProvenanceEntry,
  ModelOption,
  PendingApproval,
  ProviderStatus,
  Room,
  RoomInput,
  RunBudget,
  RunRecord,
  ScheduleOccurrenceRecord,
  ScheduleRecord,
  TaskRecord,
  ToolMetadata,
} from "@/lib/shared/types";

export interface ProviderPreflight {
  provider: string;
  configured: boolean;
  reachable: boolean;
  status: "ready" | "not_configured" | "auth_failed" | "rate_limited" | "unavailable" | "mock";
  modelsSample?: string[];
  modelCount?: number;
  latencyMs?: number;
  error?: string;
  checkedAt: string;
}

export interface UsageBucketClient {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  estimatedCostUsd: number | null;
  requests: number;
  pricedEvents: number;
  unpricedEvents: number;
}

export interface UsageSummaryClient {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  estimatedCostUsd: number | null;
  requests: number;
  pricedEvents: number;
  unpricedEvents: number;
  hasUnpricedUsage: boolean;
  avgLatencyMs: number | null;
  fallbacks: number;
  errors: number;
  byProvider: Array<{ provider: string } & UsageBucketClient>;
  byBot: Array<{ botId: string } & UsageBucketClient>;
  byRun: Array<{ runId: string } & UsageBucketClient>;
}

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.json !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const conv = (id: ConversationId) => `/api/conversations/${encodeURIComponent(id)}`;

export interface Bootstrap {
  status: AppStatus;
  bots: Bot[];
  rooms: Room[];
  conversations: ConversationSummary[];
  models: ModelOption[];
  liveViews: Record<string, string>;
}

export interface RoomMemoryMeta {
  roomId: string;
  roomName: string;
  path: string;
  content: string;
  revision: string;
  bytes: number;
  updatedAt: string;
  entries?: MemoryProvenanceEntry[];
}

export interface SkillInfo {
  name: string;
  description: string;
  whenToUse: string;
  requiredTools: string[];
  recommendedAgents?: string[];
  outputFormat: string;
  version?: string;
  body: string;
  keywords: string[];
  ready?: boolean;
  availableTools?: string[];
  missingTools?: string[];
}

export interface AnalyzeApiResult {
  file: string;
  format: string;
  isSyntheticFlagged: boolean;
  comments: string[];
  rows: number;
  columns: string[];
  numericColumns: string[];
  validation: {
    missingByColumn: Record<string, number>;
    invalidNumericByColumn: Record<string, number>;
    malformedRows: number;
  };
  overall: Record<string, number | string | null>;
  grouped?: Array<{ key: string; value: number }>;
  groupedDetailed?: Array<{ key: string; value: number; count: number; sharePct: number | null }>;
  funnel?: {
    totals: { leads: number; applications: number; enrolments: number; revenue: number };
    conversionRates: {
      leadToApplicationPct: number | null;
      applicationToEnrolmentPct: number | null;
      overallLeadToEnrolmentPct: number | null;
    };
    unitEconomics?: {
      revenuePerLead?: number | null;
      revenuePerEnrolment?: number | null;
      costPerLead?: number | null;
      costPerEnrolment?: number | null;
      roas?: number | null;
    };
    bottleneck?: string | null;
  };
  chartUrl?: string;
  charts?: Array<{ title: string; kind: string; url: string }>;
  markdownTable?: string;
  tableCsv?: string;
  notes: string[];
}

export interface AgentPreviewResult {
  fileName: string;
  yaml: string;
  warnings: string[];
  spec: {
    name: string;
    handle?: string;
    role: string;
    description: string;
    permission_level: string;
    skills: string[];
  };
}

export const api = {
  bootstrap: () => call<Bootstrap>("/api/bootstrap"),
  models: (refresh = false) =>
    call<{ models: ModelOption[]; providers: ProviderStatus[]; mock: boolean }>(`/api/models${refresh ? "?refresh=1" : ""}`),
  preflightModel: (provider: string) =>
    call<{ preflight: ProviderPreflight }>("/api/models", { method: "POST", json: { provider } }),

  createBot: (input: BotInput) => call<{ bot: Bot }>("/api/bots", { method: "POST", json: input }),
  updateBot: (id: string, patch: Partial<BotInput>) => call<{ bot: Bot }>(`/api/bots/${id}`, { method: "PATCH", json: patch }),
  deleteBot: (id: string) => call(`/api/bots/${id}`, { method: "DELETE" }),

  getMemory: (id: string) =>
    call<{
      content: string;
      path: string;
      revision: string;
      bytes: number;
      updatedAt: string;
      entries?: MemoryProvenanceEntry[];
      limit: { lines: number; bytes: number };
    }>(`/api/bots/${id}/memory`),
  saveMemory: (id: string, content: string, expectedRevision?: string) =>
    call<{ content: string; revision: string; redacted?: boolean }>(`/api/bots/${id}/memory`, {
      method: "PUT",
      json: { content, expectedRevision },
    }),

  createRoom: (input: RoomInput) => call<{ room: Room }>("/api/rooms", { method: "POST", json: input }),
  updateRoom: (id: string, patch: Partial<RoomInput>) => call<{ room: Room }>(`/api/rooms/${id}`, { method: "PATCH", json: patch }),
  deleteRoom: (id: string) => call(`/api/rooms/${id}`, { method: "DELETE" }),

  messages: (id: ConversationId) => call<{ messages: ChatMessage[]; running: string[] }>(`${conv(id)}/messages`),
  send: (id: ConversationId, text: string) => call<{ message: ChatMessage }>(`${conv(id)}/messages`, { method: "POST", json: { text } }),
  approve: (id: ConversationId, botId: string, toolCallId: string, approve: boolean) =>
    call(`${conv(id)}/approval`, { method: "POST", json: { botId, toolCallId, approve } }),
  answer: (id: ConversationId, botId: string, toolCallId: string, answer: string) =>
    call(`${conv(id)}/answer`, { method: "POST", json: { botId, toolCallId, answer } }),
  stop: (id: ConversationId) => call(`${conv(id)}/stop`, { method: "POST" }),
  clear: (id: ConversationId) => call(`${conv(id)}/clear`, { method: "POST" }),
  read: (id: ConversationId) => call(`${conv(id)}/read`, { method: "POST" }),

  connections: () => call<ConnectionsState>("/api/connections"),
  searchApps: (q: string) => call<{ apps: ComposioApp[] }>(`/api/connections/composio/search?q=${encodeURIComponent(q)}`),
  connectApp: (slug: string) => call<{ redirectUrl: string }>("/api/connections/composio/connect", { method: "POST", json: { slug } }),
  disconnectApp: (slug: string) => call("/api/connections/composio/disconnect", { method: "POST", json: { slug } }),
  connectionsChanged: () => call("/api/connections/changed", { method: "POST" }),
  addMcpServer: (input: {
    name: string;
    url?: string;
    transport?: "http" | "stdio";
    command?: string;
    args?: string[];
    token?: string;
    headers?: Record<string, string>;
    authorizeStdio?: boolean;
  }) => call<{ server: McpServer }>("/api/connections/mcp", { method: "POST", json: input }),
  removeMcpServer: (id: string) => call(`/api/connections/mcp/${id}`, { method: "DELETE" }),
  testMcpServer: (id: string) => call<{ tools: number; toolNames?: string[] }>(`/api/connections/mcp/${id}/test`, { method: "POST" }),

  // ── Agents & YAML Factory ──
  agents: () =>
    call<{ bots: Array<{ id: string; name: string; handle: string; title: string; approval: string; capabilities: string[]; agentSpecPath?: string }> }>(
      "/api/agents",
    ),
  previewAgent: (description: string) =>
    call<{ preview: AgentPreviewResult }>("/api/agents", { method: "POST", json: { description, preview: true } }),
  saveNewAgentYaml: (fileName: string, yaml: string) =>
    call<{ bot: Bot }>("/api/agents", { method: "POST", json: { fileName, yaml } }),
  createAgentFromDescription: (description: string) =>
    call<{ bot: Bot }>("/api/agents", { method: "POST", json: { description } }),
  reloadAgents: () => call<{ loaded: string[]; updated: string[]; skipped?: string[] }>("/api/agents", { method: "PUT" }),
  agentSpec: (fileName: string) => call<{ fileName: string; content: string }>(`/api/agents/${encodeURIComponent(fileName)}`),
  saveAgentSpec: (fileName: string, content: string) =>
    call<{ fileName: string; content: string }>(`/api/agents/${encodeURIComponent(fileName)}`, { method: "PUT", json: { content } }),

  // ── Orchestration Runs & DAG Tasks ──
  runs: () => call<{ runs: RunRecord[] }>("/api/runs"),
  run: (id: string) => call<{ run: RunRecord; tasks: TaskRecord[] }>(`/api/runs/${id}`),
  startRun: (instruction: string, conversationId?: string, budget?: RunBudget) =>
    call<{ run: RunRecord; tasks: TaskRecord[] }>("/api/runs", { method: "POST", json: { instruction, conversationId, budget } }),
  interruptRun: (runId: string, instruction: string) =>
    call<{ run: RunRecord; added: TaskRecord[]; preservedTaskIds: string[]; supersededTaskIds: string[] }>("/api/runs", {
      method: "PATCH",
      json: { runId, instruction },
    }),
  cancelRun: (runId: string) => call(`/api/runs/${runId}`, { method: "DELETE" }),
  exportRunUrl: (runId: string, format: "md" | "json" | "csv" | "slides") =>
    `/api/runs/${encodeURIComponent(runId)}/export?format=${format}`,
  allTasks: () => call<{ tasks: TaskRecord[] }>("/api/tasks"),
  decideTask: (taskId: string, approved: boolean, reason?: string) =>
    call("/api/tasks", { method: "POST", json: { taskId, approved, decidedBy: "the person", reason } }),
  cancelTask: (taskId: string, reason?: string) =>
    call("/api/tasks", { method: "POST", json: { taskId, cancel: true, reason } }),
  reconcileTask: (taskId: string, idempotencyKey: string, resolution: "confirmed_succeeded" | "confirmed_not_applied", note?: string) =>
    call<{ task: TaskRecord }>("/api/tasks", { method: "POST", json: { taskId, reconcile: { idempotencyKey, resolution, note } } }),

  // ── Approvals & Audit ──
  approvals: (status?: string, includeTools = false) => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (includeTools) q.set("includeTools", "1");
    const qs = q.toString();
    return call<{ approvals: PendingApproval[]; toolPolicies?: ToolMetadata[] }>(`/api/approvals${qs ? `?${qs}` : ""}`);
  },
  resolveApproval: (id: string, approved: boolean, reason?: string) =>
    call<{ approval: PendingApproval }>("/api/approvals", { method: "POST", json: { id, approved, decidedBy: "the person", reason } }),
  audit: (limit = 200) =>
    call<{
      entries: Array<{
        at: string;
        actor: string;
        action: string;
        target?: string;
        argsPreview?: string;
        argsHash?: string;
        approvalId?: string;
        runId?: string;
        taskId?: string;
        decision: string;
        decidedBy: string;
        result: string;
      }>;
    }>(`/api/audit?limit=${limit}`),

  // ── Telemetry & Usage ──
  usage: () => call<UsageSummaryClient>("/api/usage"),

  // ── Memory ──
  sharedMemory: () => call<{ files: MemoryFileRecord[]; roomFiles: RoomMemoryMeta[] }>("/api/memory"),
  saveSharedMemory: (scope: string, content: string, expectedRevision?: string) =>
    call<MemoryFileRecord>("/api/memory", { method: "PUT", json: { scope, content, expectedRevision } }),
  saveRoomMemory: (roomId: string, content: string, expectedRevision?: string) =>
    call<{ roomId: string; content: string; revision: string; bytes: number; updatedAt: string }>("/api/memory", {
      method: "PUT",
      json: { roomId, content, expectedRevision },
    }),

  // ── Skills & Data Lab ──
  skills: () => call<{ skills: SkillInfo[] }>("/api/skills"),
  uploads: () => call<{ files: string[] }>("/api/uploads"),
  uploadFile: (name: string, content: string, encoding: "utf8" | "base64" = "utf8") =>
    call<{ file: string; files: string[] }>("/api/uploads", { method: "POST", json: { name, content, encoding } }),
  analyzeFile: (file: string, opts: { metric?: string; column?: string; groupBy?: string; chart?: string } = {}) =>
    call<AnalyzeApiResult>("/api/uploads", { method: "PUT", json: { file, ...opts } }),

  // ── Schedules ──
  schedules: () =>
    call<{
      schedules: ScheduleRecord[];
      occurrences: ScheduleOccurrenceRecord[];
      templates: Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecord["recurrence"] }>;
    }>("/api/schedules"),
  createSchedule: (input: {
    name: string;
    instruction: string;
    recurrence: ScheduleRecord["recurrence"];
    timezone?: string;
    missedRunPolicy?: "catch_up_once" | "skip";
    preventOverlap?: boolean;
    budget?: RunBudget;
  }) => call<{ schedule: ScheduleRecord }>("/api/schedules", { method: "POST", json: input }),
  updateSchedule: (id: string, patch: Partial<ScheduleRecord>) =>
    call<{ schedule: ScheduleRecord }>("/api/schedules", { method: "PUT", json: { id, ...patch } }),
  runScheduleNow: (id: string) =>
    call<{ schedule: ScheduleRecord; runId: string; skippedOverlap?: boolean }>("/api/schedules", { method: "PATCH", json: { id } }),
  deleteSchedule: (id: string) => call("/api/schedules", { method: "DELETE", json: { id } }),

  // ── Integrations ──
  integrations: () =>
    call<{
      integrations: IntegrationStatus[];
      mcpServers: McpServer[];
      permittedMcpRoots: string[];
      keys: Record<string, boolean>;
    }>("/api/integrations"),
  verifyIntegration: (integration: string) =>
    call<{ action: "verify"; status: IntegrationStatus; integrations: IntegrationStatus[] }>("/api/integrations", {
      method: "POST",
      json: { integration, action: "verify" },
    }),
  githubInspect: (owner: string, repo: string, path = "") =>
    call<{ action: "inspect"; blocked: boolean; reason?: string; data?: Record<string, unknown> }>("/api/integrations", {
      method: "POST",
      json: { integration: "github", action: "inspect", owner, repo, path },
    }),
  notionRead: (pageId: string) =>
    call<{ action: "read"; blocked?: boolean; reason?: string; snapshot?: Record<string, unknown> }>("/api/integrations", {
      method: "POST",
      json: { integration: "notion", action: "read", pageId },
    }),
  notionAppend: (pageId: string, text: string, timeoutMs = 15000) =>
    call<{ action: "append"; blocked: boolean; reason?: string; approvalId?: string; blockId?: string }>("/api/integrations", {
      method: "POST",
      json: { integration: "notion", action: "append", pageId, text, timeoutMs },
    }),
};
