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
  ModelOption,
  ProviderStatus,
  PendingApproval,
  Room,
  RoomInput,
  RunRecord,
  ScheduleRecord,
  TaskRecord,
} from "@/lib/shared/types";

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
  /** botId → Browserbase live view URL for bots with an open browser. */
  liveViews: Record<string, string>;
}

export const api = {
  bootstrap: () => call<Bootstrap>("/api/bootstrap"),
  models: (refresh = false) => call<{ models: ModelOption[]; providers: ProviderStatus[] }>(`/api/models${refresh ? "?refresh=1" : ""}`),
  createBot: (input: BotInput) => call<{ bot: Bot }>("/api/bots", { method: "POST", json: input }),
  updateBot: (id: string, patch: Partial<BotInput>) => call<{ bot: Bot }>(`/api/bots/${id}`, { method: "PATCH", json: patch }),
  deleteBot: (id: string) => call(`/api/bots/${id}`, { method: "DELETE" }),
  getMemory: (id: string) => call<{ content: string; path: string; limit: { lines: number; bytes: number } }>(`/api/bots/${id}/memory`),
  saveMemory: (id: string, content: string) => call<{ content: string }>(`/api/bots/${id}/memory`, { method: "PUT", json: { content } }),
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
  addMcpServer: (input: { name: string; url: string; token?: string; headers?: Record<string, string> }) =>
    call<{ server: McpServer }>("/api/connections/mcp", { method: "POST", json: input }),
  removeMcpServer: (id: string) => call(`/api/connections/mcp/${id}`, { method: "DELETE" }),
  testMcpServer: (id: string) => call<{ tools: number }>(`/api/connections/mcp/${id}/test`, { method: "POST" }),
  // ── work pages (runs, tasks, approvals, memory, skills, schedules, integrations) ──
  agents: () => call<{ bots: Array<{ id: string; name: string; handle: string; title: string; agentSpecPath?: string }> }>("/api/agents"),
  runs: () => call<{ runs: RunRecord[] }>("/api/runs"),
  run: (id: string) => call<{ run: RunRecord; tasks: TaskRecord[] }>(`/api/runs/${id}`),
  startRun: (instruction: string, conversationId?: string) =>
    call<{ run: RunRecord; tasks: TaskRecord[] }>("/api/runs", { method: "POST", json: { instruction, conversationId } }),
  interruptRun: (runId: string, instruction: string) =>
    call<{ run: RunRecord }>("/api/runs", { method: "PATCH", json: { runId, instruction } }),
  cancelRun: (runId: string) => call(`/api/runs/${runId}`, { method: "DELETE" }),
  allTasks: () => call<{ tasks: TaskRecord[] }>("/api/tasks"),
  decideTask: (taskId: string, approved: boolean, reason?: string) =>
    call("/api/tasks", { method: "POST", json: { taskId, approved, decidedBy: "the person", reason } }),
  approvals: (status?: string) => call<{ approvals: PendingApproval[] }>(`/api/approvals${status ? `?status=${status}` : ""}`),
  resolveApproval: (id: string, approved: boolean, reason?: string) =>
    call("/api/approvals", { method: "POST", json: { id, approved, decidedBy: "the person", reason } }),
  audit: (limit = 200) => call<{ entries: Array<{ at: string; actor: string; action: string; target?: string; argsPreview?: string; decision: string; decidedBy: string; result: string }> }>(`/api/audit?limit=${limit}`),
  usage: () => call<{ inputTokens: number; outputTokens: number; costUsd: number; byProvider: Array<{ provider: string; inputTokens: number; outputTokens: number; costUsd: number }>; byBot: Array<{ botId: string; inputTokens: number; outputTokens: number; costUsd: number }> }>("/api/usage"),
  sharedMemory: () => call<{ files: Array<{ scope: string; path: string; content: string }> }>("/api/memory"),
  saveSharedMemory: (scope: string, content: string) => call<{ content: string }>("/api/memory", { method: "PUT", json: { scope, content } }),
  createAgentFromDescription: (description: string) => call<{ bot: Bot }>("/api/agents", { method: "POST", json: { description } }),
  reloadAgents: () => call<{ loaded: string[]; updated: string[] }>("/api/agents", { method: "PUT" }),
  agentSpec: (fileName: string) => call<{ fileName: string; content: string }>(`/api/agents/${encodeURIComponent(fileName)}`),
  saveAgentSpec: (fileName: string, content: string) =>
    call<{ fileName: string; content: string }>(`/api/agents/${encodeURIComponent(fileName)}`, { method: "PUT", json: { content } }),
  skills: () => call<{ skills: SkillInfo[] }>("/api/skills"),
  uploads: () => call<{ files: string[] }>("/api/uploads"),
  schedules: () => call<{ schedules: ScheduleRecord[]; templates: Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecord["recurrence"] }> }>("/api/schedules"),
  createSchedule: (input: { name: string; instruction: string; recurrence: ScheduleRecord["recurrence"] }) =>
    call<{ schedule: ScheduleRecord }>("/api/schedules", { method: "POST", json: input }),
  updateSchedule: (id: string, patch: Partial<ScheduleRecord>) => call<{ schedule: ScheduleRecord }>("/api/schedules", { method: "PUT", json: { id, ...patch } }),
  runScheduleNow: (id: string) => call<{ schedule: ScheduleRecord; runId: string }>("/api/schedules", { method: "PATCH", json: { id } }),
  deleteSchedule: (id: string) => call("/api/schedules", { method: "DELETE", json: { id } }),
  integrations: () =>
    call<{ integrations: IntegrationStatus[]; mcpServers: McpServer[]; keys: Record<string, boolean> }>("/api/integrations"),
};

export interface SkillInfo {
  name: string;
  description: string;
  whenToUse: string;
  requiredTools: string[];
  outputFormat: string;
  body: string;
  keywords: string[];
}
