// Agent harness runtime glue (Mastra AgentController + Nexora governance).
// - Wraps ALL connector AND sensitive built-in tools with `enforceWrapTools`
//   (no external or mutating tool runs without a valid authorization decision
//   and exact single-use argument-bound approval).
// - Unifies Mastra in-chat approval cards with the central persisted Approval
//   Centre so approving/rejecting from EITHER surface settles the same row.
// - Propagates AbortSignal immediately into `session.abort()`.
// - Records actual input/output tokens, wall-clock latency, fallback usage,
//   and errors — never silently substituting mock output when live models fail.
import { Agent } from "@mastra/core/agent";
import { AgentController, type AgentControllerEvent, type Session } from "@mastra/core/agent-controller";
import type { MastraBrowser } from "@mastra/core/browser";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import { randomUUID } from "node:crypto";
import type { Bot, BotModelConfig, ChatMessage, ConversationId, InferenceDiagnostic, Part, RouteNote } from "@/lib/shared/types";
import { MASTRA_DB_URL, OWNER_ID, isMock } from "./config";
import { conversationGeneration, findApprovalByToolCall, getBot, saveMessage, saveUsageEvent } from "./db";
import { publish } from "./bus";
import { costUsd, costUsdFor, findModel } from "./models";
import { defaultMaxOutputTokens, guardedModelChain, parseModelRef } from "./model-router";
import { isTightBudgetModel } from "./inference-budget";
import { createMockModel } from "./mock-model";
import { announceLiveView, createSession, releaseSession } from "./browserbase";
import { buildConnectorTools, connectionsVersion } from "./connectors";
import { systemPrompt } from "./prompt";
import { buildTools, toolCategory, toolLabel, toolPreview, toolSources } from "./tools";
import { enforceWrapTools, ensureChatApproval, resolveApproval } from "./permission-gate";

// ── shared state that must survive Next.js hot reloads ─────────────────

interface ActiveTurnMeta {
  runId?: string;
  taskId?: string;
  attemptId?: string;
  conversationId: string;
  signal?: AbortSignal;
  modelOverride?: BotModelConfig;
  query?: string;
  capability?: string;
  onDiagnostic?: (diag: InferenceDiagnostic) => void;
}

interface BotRuntime {
  signature: string;
  /** The latest saved bot; prompt + model chain + permission policy read it live. */
  holder: { bot: Bot; turn?: ActiveTurnMeta };
  controller: AgentController;
  ready: Promise<void>;
  closeConnectors: () => Promise<void>;
}

interface State {
  storage: LibSQLStore;
  runtimes: Map<string, BotRuntime>;
  sessions: Map<string, Session>;
  chains: Map<string, Promise<unknown>>;
  running: Map<ConversationId, Set<string>>;
  folders: Map<string, TurnFolder>;
  stopEpoch: Map<ConversationId, number>;
}

const g = globalThis as unknown as { __opencrewbotRuntime?: State };
const state: State = (g.__opencrewbotRuntime ??= {
  storage: new LibSQLStore({ id: "opencrewbot-mastra", url: MASTRA_DB_URL }),
  runtimes: new Map(),
  sessions: new Map(),
  chains: new Map(),
  running: new Map(),
  folders: new Map(),
  stopEpoch: new Map(),
});

const key = (conversationId: ConversationId, botId: string) => `${conversationId}|${botId}`;

// ── one controller per bot ──────────────────────────────────────────────

async function signatureOf(bot: Bot): Promise<string> {
  return JSON.stringify({
    tools: bot.tools,
    approval: bot.approval,
    allowList: bot.allowList ?? [],
    connections: bot.connections,
    connectionsVersion: bot.connections.length ? await connectionsVersion() : 0,
    mock: isMock(),
  });
}

async function createBrowser(bot: Bot): Promise<MastraBrowser | undefined> {
  if (!bot.tools.browser) return undefined;
  const { AgentBrowser } = await import("@mastra/agent-browser");
  const model = isMock() ? undefined : await findModel(bot.model);
  return new AgentBrowser({
    cdpUrl: () => createSession(bot.id),
    scope: "shared",
    onLaunch: () => announceLiveView(bot.id),
    onClose: () => releaseSession(bot.id),
    excludeTools: model?.vision ? [] : ["browser_screenshot"],
  }) as unknown as MastraBrowser;
}

async function buildRuntime(bot: Bot): Promise<BotRuntime> {
  const holder: { bot: Bot; turn?: ActiveTurnMeta } = { bot };
  const lastMessages = Math.max(2, Math.min(40, Number(process.env.NEXORA_MEMORY_LAST_MESSAGES || 10)));
  const memory = new Memory({ storage: state.storage, options: { lastMessages } });
  const builtIn = buildTools(bot);
  const connectors = await buildConnectorTools(bot, `bot-${bot.id}-${Date.now()}`);
  const capabilities = [...builtIn.capabilities, ...connectors.capabilities];

  const owner = {
    botId: bot.id,
    botName: bot.name,
    level: bot.approval,
    allowList: bot.allowList,
    getContext: () => ({
      level: holder.bot.approval,
      allowList: holder.bot.allowList,
      runId: holder.turn?.runId,
      taskId: holder.turn?.taskId,
      attemptId: holder.turn?.attemptId,
      conversationId: holder.turn?.conversationId,
      signal: holder.turn?.signal,
    }),
  };

  // Hard server-side authorization boundary across BOTH external connectors AND built-in tools.
  const gatedConnectors = enforceWrapTools(connectors.tools, owner);
  const gatedBuiltIn = enforceWrapTools(builtIn.tools, owner);

  const agent = new Agent({
    id: `bot-${bot.id}`,
    name: bot.name,
    instructions: () => {
      const activeRef = holder.turn?.modelOverride?.primary ?? holder.bot.modelConfig?.primary ?? holder.bot.model;
      const compact = isTightBudgetModel(activeRef);
      const q = holder.turn?.query ?? "";
      const cap = holder.turn?.capability ?? "";
      const needsCodeStubs =
        !compact ||
        cap === "analysis" ||
        cap === "financial-modelling" ||
        cap === "code-review" ||
        /\b(code|typescript|script|calculate|csv|xlsx|formula|execute_typescript)\b/i.test(q);
      return systemPrompt(holder.bot, capabilities, builtIn.instructions, {
        query: q,
        compact,
        includeToolInstructions: needsCodeStubs,
      });
    },
    defaultOptions: () => ({
      modelSettings: {
        maxOutputTokens: defaultMaxOutputTokens(
          holder.turn?.modelOverride ?? holder.bot.modelConfig,
          holder.bot.model,
        ),
        maxRetries: 0,
      },
    }),
    model: isMock()
      ? createMockModel(bot.name)
      : () =>
          guardedModelChain(holder.turn?.modelOverride ?? holder.bot.modelConfig, holder.bot.model, {
            caller: "turn",
            runId: holder.turn?.runId,
            taskId: holder.turn?.taskId,
            conversationId: holder.turn?.conversationId,
            botId: holder.bot.id,
            signal: holder.turn?.signal,
            onDiagnostic: (diag) => holder.turn?.onDiagnostic?.(diag),
          }),
    tools: { ...gatedConnectors, ...gatedBuiltIn },
    memory,
    defaultOptions: {
      modelSettings: {
        maxOutputTokens: 1536,
      },
    },
  });
  const browser = await createBrowser(bot);
  const controller = new AgentController({
    id: `controller-${bot.id}`,
    agent,
    storage: state.storage,
    modes: [{ id: "chat", name: "Chat", metadata: { default: true } }],
    browser,
    toolCategoryResolver: toolCategory,
    disableBuiltinTools: [
      "submit_plan",
      "task_write",
      "task_update",
      "task_complete",
      "task_check",
      "subagent",
      ...(bot.tools.askUser ? [] : (["ask_user"] as const)),
    ],
  });
  return { signature: await signatureOf(bot), holder, controller, ready: controller.init(), closeConnectors: connectors.close };
}

function isBotBusy(botId: string): boolean {
  for (const bots of state.running.values()) if (bots.has(botId)) return true;
  return false;
}

async function dropRuntime(botId: string): Promise<void> {
  const runtime = state.runtimes.get(botId);
  if (!runtime) return;
  state.runtimes.delete(botId);
  for (const k of [...state.sessions.keys()]) if (k.endsWith(`|${botId}`)) state.sessions.delete(k);
  await runtime.controller.destroy().catch(() => {});
  await runtime.closeConnectors().catch(() => {});
  await releaseSession(botId);
}

async function runtimeFor(bot: Bot): Promise<BotRuntime> {
  let runtime = state.runtimes.get(bot.id);
  if (runtime && runtime.signature !== (await signatureOf(bot)) && !isBotBusy(bot.id)) {
    await dropRuntime(bot.id);
    runtime = undefined;
  }
  if (!runtime) {
    runtime = await buildRuntime(bot);
    state.runtimes.set(bot.id, runtime);
  }
  runtime.holder.bot = bot;
  await runtime.ready;
  return runtime;
}

async function sessionFor(bot: Bot, conversationId: ConversationId): Promise<{ session: Session; runtime: BotRuntime }> {
  const runtime = await runtimeFor(bot);
  const generation = await conversationGeneration(conversationId);
  const threadId = `${conversationId}:${bot.id}:${generation}`;
  const k = key(conversationId, bot.id);
  const cached = state.sessions.get(k);
  if (cached && cached.thread.getId() === threadId) return { session: cached, runtime };
  const session = await runtime.controller.createSession({ resourceId: OWNER_ID, scope: conversationId, threadId });
  await session.permissions.setForCategory({ category: "read", policy: "allow" });
  await session.permissions.setForCategory({ category: "edit", policy: "allow" });
  // Unknown / "other" tools fail closed to ask unless full access (enforced again inside enforceWrapTools).
  await session.permissions.setForCategory({ category: "other", policy: bot.approval === "full" ? "allow" : "ask" });
  await session.permissions.setForCategory({ category: "mcp", policy: bot.approval === "full" ? "allow" : "ask" });
  await session.permissions.setForCategory({ category: "execute", policy: bot.approval === "full" ? "allow" : "ask" });
  state.sessions.set(k, session);
  return { session, runtime };
}

// ── running state ──────────────────────────────────────────────────────

function setRunning(conversationId: ConversationId, botId: string, on: boolean) {
  const bots = state.running.get(conversationId) ?? new Set<string>();
  if (on) bots.add(botId);
  else bots.delete(botId);
  if (bots.size) state.running.set(conversationId, bots);
  else state.running.delete(conversationId);
  publish({ type: "running", conversationId, botIds: [...bots] });
}

export function stopEpochOf(conversationId: ConversationId): number {
  return state.stopEpoch.get(conversationId) ?? 0;
}

export function runningBots(conversationId: ConversationId): string[] {
  return [...(state.running.get(conversationId) ?? [])];
}

// ── folding controller events into one chat message per turn ────────────

class TurnFolder {
  readonly message: ChatMessage;
  private textPart = new Map<string, number>();
  private reasoningPart = new Map<string, number>();
  private toolPart = new Map<string, number>();
  private input = 0;
  private output = 0;
  private readonly startedAtMs = Date.now();
  private resolveDone!: (m: ChatMessage) => void;
  readonly done = new Promise<ChatMessage>((r) => (this.resolveDone = r));
  finished = false;
  private readonly bot: Bot;
  private readonly runId?: string;
  private readonly taskId?: string;
  private readonly attemptId?: string;
  private readonly primaryModelRef: string;
  private actualModelRef?: string;
  private fallbackUsed = false;
  private diagnostics: InferenceDiagnostic[] = [];

  constructor(
    conversationId: ConversationId,
    bot: Bot,
    route?: RouteNote,
    runId?: string,
    taskId?: string,
    attemptId?: string,
    primaryModel?: string,
  ) {
    this.bot = bot;
    this.runId = runId;
    this.taskId = taskId;
    this.attemptId = attemptId;
    this.primaryModelRef = primaryModel ?? bot.modelConfig?.primary ?? bot.model;
    this.message = {
      id: randomUUID(),
      conversationId,
      role: "bot",
      botId: bot.id,
      createdAt: new Date().toISOString(),
      status: "streaming",
      parts: [],
      model: isMock() ? "mock" : (primaryModel || bot.modelConfig?.primary || bot.model),
      route,
    };
  }

  private emit(persist = false) {
    publish({ type: "message", message: this.message });
    if (persist) void saveMessage(this.message);
  }

  private streamInto(kind: "text" | "reasoning", sourceId: string, delta: string) {
    const index = kind === "text" ? this.textPart : this.reasoningPart;
    let i = index.get(sourceId);
    const last = this.message.parts.length - 1;
    if (i === undefined || i !== last) {
      this.message.parts.push({ kind, text: "" });
      i = this.message.parts.length - 1;
      index.set(sourceId, i);
      this.emit();
    }
    const part = this.message.parts[i] as { text: string };
    part.text += delta;
    publish({ type: "delta", conversationId: this.message.conversationId, messageId: this.message.id, partIndex: i, kind, delta });
  }

  private tool(toolCallId: string): Extract<Part, { kind: "tool" }> | undefined {
    const i = this.toolPart.get(toolCallId);
    return i === undefined ? undefined : (this.message.parts[i] as Extract<Part, { kind: "tool" }>);
  }

  waitingOnPerson(): boolean {
    return this.message.parts.some(
      (p) => (p.kind === "tool" && p.status === "awaiting-approval") || (p.kind === "question" && p.answer === undefined),
    );
  }

  handle(event: AgentControllerEvent) {
    if (this.finished) return;
    switch (event.type) {
      case "message_update": {
        if (event.event.type === "text-delta") this.streamInto("text", event.id, event.event.delta);
        else if (event.event.type === "reasoning-delta") this.streamInto("reasoning", event.id, event.event.delta);
        break;
      }
      case "tool_start": {
        if (event.toolName === "ask_user" || this.toolPart.has(event.toolCallId)) break;
        const { label, detail } = toolLabel(event.toolName, event.args);
        this.message.parts.push({ kind: "tool", toolCallId: event.toolCallId, name: event.toolName, label, detail, status: "running" });
        this.toolPart.set(event.toolCallId, this.message.parts.length - 1);
        this.emit(true);
        break;
      }
      case "tool_approval_required": {
        let part = this.tool(event.toolCallId);
        if (!part) {
          const { label, detail } = toolLabel(event.toolName, event.args);
          this.message.parts.push({ kind: "tool", toolCallId: event.toolCallId, name: event.toolName, label, detail, status: "awaiting-approval" });
          this.toolPart.set(event.toolCallId, this.message.parts.length - 1);
          part = this.tool(event.toolCallId);
        }
        part!.status = "awaiting-approval";
        // Persist a unified, argument-bound PendingApproval in SQLite so the
        // Approval Centre and the chat approval card control the exact same decision.
        void ensureChatApproval({
          botId: this.bot.id,
          botName: this.bot.name,
          tool: event.toolName,
          args: event.args,
          level: this.bot.approval,
          allowList: this.bot.allowList,
          conversationId: this.message.conversationId,
          toolCallId: event.toolCallId,
          runId: this.runId,
          taskId: this.taskId,
          attemptId: this.attemptId,
        })
          .then((approval) => {
            if (part) {
              part.approvalId = approval.id;
              this.emit(true);
            }
          })
          .catch(() => {});
        this.emit(true);
        break;
      }
      case "tool_suspended": {
        if (event.toolName !== "ask_user") break;
        const payload = (event.suspendPayload ?? {}) as { question?: string; options?: { label: string; description?: string }[] };
        this.message.parts.push({
          kind: "question",
          toolCallId: event.toolCallId,
          question: payload.question ?? String((event.args as { question?: string })?.question ?? "The agent has a question."),
          options: payload.options ?? [],
        });
        this.emit(true);
        break;
      }
      case "tool_end": {
        const part = this.tool(event.toolCallId);
        if (!part) break;
        part.status = event.denied ? "denied" : event.isError ? "error" : "done";
        part.preview = toolPreview(event.result);
        part.sources = toolSources(event.result);
        this.emit(true);
        break;
      }
      case "usage_update": {
        const u = event.usage as { promptTokens?: number; completionTokens?: number; modelId?: string };
        this.input += u.promptTokens ?? 0;
        this.output += u.completionTokens ?? 0;
        break;
      }
      case "error": {
        this.message.error = event.error?.message || "The model returned an error.";
        break;
      }
      case "agent_end": {
        if (event.reason === "suspended") {
          this.emit(true);
          break;
        }
        void this.finish(event.reason === "aborted" ? "stopped" : event.reason === "error" ? "error" : "done");
        break;
      }
    }
  }

  recordDiagnostic(diag: InferenceDiagnostic) {
    this.diagnostics.push(diag);
    if (diag.outcome === "succeeded") {
      this.actualModelRef = diag.selectedModel;
      if (diag.isFallback || diag.selectedModel !== this.primaryModelRef) {
        this.fallbackUsed = true;
      }
      if (this.message.model !== "mock") {
        this.message.model = diag.selectedModel;
      }
    } else if (!this.actualModelRef) {
      this.actualModelRef = diag.selectedModel;
    }
  }

  answer(toolCallId: string, answer: string) {
    const part = this.message.parts.find((p) => p.kind === "question" && p.toolCallId === toolCallId);
    if (part && part.kind === "question") part.answer = answer;
    this.emit(true);
  }

  async finish(status: ChatMessage["status"], error?: string) {
    if (this.finished) return;
    this.finished = true;
    const latencyMs = Math.max(0, Date.now() - this.startedAtMs);
    if (error) this.message.error = error;
    const lastDiag = this.diagnostics[this.diagnostics.length - 1];
    const hasAssistantText = this.message.parts.some((p) => p.kind === "text" && p.text.trim());
    // Never falsely report successful inference when the last provider attempt failed and produced no text.
    if (
      status === "done" &&
      !hasAssistantText &&
      (this.message.error || (lastDiag && lastDiag.outcome !== "succeeded"))
    ) {
      status = lastDiag?.outcome === "aborted" ? "stopped" : "error";
      this.message.error ??= lastDiag?.error ?? "Inference did not succeed.";
    }
    this.message.status = status;
    for (const p of this.message.parts) {
      if (p.kind === "tool" && (p.status === "running" || p.status === "awaiting-approval")) {
        p.status = status === "stopped" ? "denied" : "error";
      }
    }
    if (this.message.model !== "mock") {
      const ref = this.actualModelRef ?? this.message.model ?? this.primaryModelRef;
      this.message.model = ref;
      // Backfill actual token counts from diagnostics if controller missed a finish event.
      if (this.input === 0 && this.output === 0 && this.diagnostics.length) {
        for (const d of this.diagnostics) {
          this.input += d.actualInputTokens ?? 0;
          this.output += d.actualOutputTokens ?? 0;
        }
      }
      const model = await findModel(ref);
      const catalogCost = costUsd(model, this.input, this.output);
      const cost = catalogCost ?? costUsdFor(ref, this.input, this.output);
      this.message.usage = { input: this.input, output: this.output, costUsd: cost, latencyMs };
      await saveUsageEvent({
        id: this.message.id,
        conversationId: this.message.conversationId,
        runId: this.runId,
        taskId: this.taskId,
        botId: this.message.botId,
        model: ref,
        provider: parseModelRef(ref)?.provider ?? "unknown",
        inputTokens: this.input,
        outputTokens: this.output,
        costUsd: cost,
        latencyMs,
        fallbackUsed: this.fallbackUsed,
        fallbackFrom: this.fallbackUsed ? this.primaryModelRef : undefined,
        error: status === "error" ? (this.message.error ?? lastDiag?.error) : status === "stopped" ? "stopped" : undefined,
        diagnostics: this.diagnostics.length ? this.diagnostics : undefined,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
    } else {
      this.message.usage = { input: this.input, output: this.output, costUsd: null, latencyMs };
      await saveUsageEvent({
        id: this.message.id,
        conversationId: this.message.conversationId,
        runId: this.runId,
        taskId: this.taskId,
        botId: this.message.botId,
        model: "mock/mock-model",
        provider: "mock",
        inputTokens: this.input,
        outputTokens: this.output,
        costUsd: null,
        latencyMs,
        error: status === "error" ? this.message.error : undefined,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
    }
    await saveMessage(this.message);
    publish({ type: "message", message: this.message });
    this.resolveDone(this.message);
  }
}

// ── public API ──────────────────────────────────────────────────────────

export interface TurnRequest {
  bot: Bot;
  conversationId: ConversationId;
  content: string;
  route?: RouteNote;
  collab?: ChatMessage["collab"];
  runId?: string;
  taskId?: string;
  attemptId?: string;
  capability?: string;
  signal?: AbortSignal;
  modelOverride?: BotModelConfig;
}

export function runTurn(request: TurnRequest): Promise<ChatMessage | null> {
  if (request.signal?.aborted) return Promise.resolve(null);
  const k = key(request.conversationId, request.bot.id);
  const epoch = state.stopEpoch.get(request.conversationId) ?? 0;
  const previous = state.chains.get(k) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => {
      if (request.signal?.aborted) return null;
      if ((state.stopEpoch.get(request.conversationId) ?? 0) !== epoch) return null;
      return executeTurn(request);
    });
  state.chains.set(k, next);
  void next.finally(() => {
    if (state.chains.get(k) === next) state.chains.delete(k);
  });
  return next;
}

async function executeTurn({
  bot,
  conversationId,
  content,
  route,
  collab,
  runId,
  taskId,
  attemptId,
  capability,
  signal,
  modelOverride,
}: TurnRequest): Promise<ChatMessage> {
  const latest = (await getBot(bot.id)) ?? bot;
  const k = key(conversationId, latest.id);
  const folder = new TurnFolder(conversationId, latest, route, runId, taskId, attemptId, modelOverride?.primary);
  if (collab) folder.message.collab = collab;
  setRunning(conversationId, latest.id, true);
  state.folders.set(k, folder);
  await saveMessage(folder.message);
  publish({ type: "message", message: folder.message });

  let unsubscribe: (() => void) | undefined;
  let onAbort: (() => void) | undefined;
  let runtimeRef: BotRuntime | undefined;
  try {
    const { session, runtime } = await sessionFor(latest, conversationId);
    runtimeRef = runtime;
    runtime.holder.turn = {
      runId,
      taskId,
      attemptId,
      conversationId,
      signal,
      modelOverride,
      query: content.slice(0, 800),
      capability,
      onDiagnostic: (diag) => folder.recordDiagnostic(diag),
    };

    if (signal) {
      onAbort = () => {
        try {
          session.abort();
        } catch {
          // ignore
        }
        if (!folder.finished) void folder.finish("stopped", "Cancelled via AbortSignal.");
      };
      if (signal.aborted) {
        onAbort();
        return await folder.done;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    unsubscribe = session.subscribe((event) => folder.handle(event));
    await session.sendMessage({ content });
    if (!folder.finished && !folder.waitingOnPerson()) await folder.finish("done");
    return await folder.done;
  } catch (error) {
    await folder.finish(signal?.aborted ? "stopped" : "error", error instanceof Error ? error.message : String(error));
    return folder.message;
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    unsubscribe?.();
    if (runtimeRef && runtimeRef.holder.turn?.attemptId === attemptId && runtimeRef.holder.turn?.conversationId === conversationId) {
      runtimeRef.holder.turn = undefined;
    }
    if (state.folders.get(k) === folder) state.folders.delete(k);
    setRunning(conversationId, latest.id, false);
  }
}

/** Resolve an in-chat tool approval card AND synchronize the unified persisted PendingApproval row. */
export async function respondToApproval(
  conversationId: ConversationId,
  botId: string,
  toolCallId: string,
  approve: boolean,
  decidedBy = "the person",
  reason?: string,
  options?: { skipDbResolve?: boolean },
) {
  if (!options?.skipDbResolve) {
    const linked = await findApprovalByToolCall(conversationId, toolCallId);
    if (linked && linked.status === "pending") {
      const resolved = await resolveApproval(linked.id, approve, decidedBy, reason);
      if (!resolved) {
        throw new Error("That approval was already resolved or expired.");
      }
    }
  }
  const session = state.sessions.get(key(conversationId, botId));
  if (!session) {
    if (options?.skipDbResolve) return; // Resolved via Approval Centre after restart — DB decision stands.
    throw new Error("That request is no longer active in memory (the server may have restarted).");
  }
  await session.respondToToolApproval({ toolCallId, decision: approve ? "approve" : "decline" });
}

export async function answerQuestion(conversationId: ConversationId, botId: string, toolCallId: string, answer: string) {
  const k = key(conversationId, botId);
  const session = state.sessions.get(k);
  if (!session) throw new Error("That question is no longer waiting. The agent may have restarted.");
  state.folders.get(k)?.answer(toolCallId, answer);
  await session.respondToToolSuspension({ toolCallId, resumeData: answer });
}

export async function stopConversation(conversationId: ConversationId) {
  state.stopEpoch.set(conversationId, (state.stopEpoch.get(conversationId) ?? 0) + 1);
  for (const [k, session] of state.sessions) {
    if (!k.startsWith(`${conversationId}|`)) continue;
    const folder = state.folders.get(k);
    try {
      session.abort();
    } catch {
      // nothing running
    }
    if (folder && !folder.finished) await folder.finish("stopped");
  }
}

export async function resetBot(botId: string) {
  if (!isBotBusy(botId)) await dropRuntime(botId);
}

export function forgetConversation(conversationId: ConversationId) {
  for (const k of [...state.sessions.keys()]) if (k.startsWith(`${conversationId}|`)) state.sessions.delete(k);
}
