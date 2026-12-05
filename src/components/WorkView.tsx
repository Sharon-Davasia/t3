"use client";

import clsx from "clsx";
import {
  ArrowRight,
  Bot as BotIcon,
  CalendarClock,
  Check,
  Code2,
  GitBranch,
  Loader2,
  MessageSquare,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type AgentPreviewResult } from "@/lib/client/api";
import type {
  IntegrationStatus,
  PendingApproval,
  RunBudget,
  RunRecord,
  ScheduleOccurrenceRecord,
  ScheduleRecord,
  ScheduleRecurrence,
  TaskRecord,
} from "@/lib/shared/types";
import { useApp, type WorkTab } from "./OpenCrewBotApp";
import { ExecutionCanvas } from "./ExecutionCanvas";
import { AuditLogTab, IntegrationsMcpTab, MemoryWorkspaceTab, ModelsUsageTab, SkillsDataLabTab } from "./WorkPanels";
import { BotAvatar, Button, IconButton, NexoraLogo, StatusBadge, inputClass, type BadgeTone } from "./ui";

const TAB_META: Record<WorkTab, { title: string; subtitle: string }> = {
  home: {
    title: "Command Home",
    subtitle: "One instruction. Collective intelligence. Governed multi-agent execution.",
  },
  canvas: {
    title: "Execution Canvas",
    subtitle: "Interactive DAG visualization, parallel wave proof, mid-run steering & deliverable exports.",
  },
  approvals: {
    title: "Approval Centre",
    subtitle: "Unified fail-closed queue bound to exact argsHash and single-use consumption across chat, tasks & APIs.",
  },
  agents: {
    title: "Specialist Agents & YAML Factory",
    subtitle: "Hot-loaded YAML roster, natural-language preview-before-save builder, and permission ceilings.",
  },
  schedules: {
    title: "Scheduled Autonomous Workflows",
    subtitle: "Recurring runs with atomic duplicate prevention, overlap guards & true terminal lifecycle states.",
  },
  integrations: {
    title: "Integrations & MCP Manager",
    subtitle: "Honest 7-state verification for GitHub, Notion, bounded local stdio & HTTPS MCP servers.",
  },
  skills: {
    title: "Skills & Deterministic Data Lab",
    subtitle: "Reusable SKILL.md definitions with live tool readiness plus deterministic CSV/TSV/XLSX analysis.",
  },
  memory: {
    title: "Memory Workspace",
    subtitle: "Editable local Markdown files across shared, room & individual scopes with OCC revisions.",
  },
  models: {
    title: "Models & Usage Telemetry",
    subtitle: "Provider-agnostic routing, preflight probes, latency tracking & honest pricing.",
  },
  audit: {
    title: "Audit & Governance Log",
    subtitle: "Post-execution authorization audit trail and explicit fail-closed tool policy registry.",
  },
};

function runTone(status?: string): BadgeTone {
  switch (status) {
    case "done":
    case "completed":
    case "approved":
      return "ok";
    case "running":
    case "planning":
    case "triggered":
      return "accent";
    case "waiting_approval":
    case "partial":
    case "interrupted":
    case "pending":
    case "skipped_overlap":
      return "warn";
    case "failed":
    case "rejected":
      return "danger";
    default:
      return "neutral";
  }
}

const SAMPLE_PROMPTS = [
  {
    label: "Market & Competitor Intel",
    tag: "Parallel Research",
    prompt:
      "Research publicly available positioning, offerings, and published pricing (marking unpublished pricing as unknown) for three competitors in our target segment, challenge unsupported claims, and consolidate an executive brief with dated URLs.",
  },
  {
    label: "Campaign + 30-Day Calendar",
    tag: "Strategy + Content",
    prompt:
      "Design a focused customer acquisition campaign and a 30-day multi-channel content calendar with messaging pillars, lead magnet concepts, and verification notes. Draft only — do not publish externally without approval.",
  },
  {
    label: "Cross-Domain Unseen Business",
    tag: "Zero Hard-Coding",
    prompt:
      "Evaluate launching a solar cold-storage pilot for rural dairy cooperatives: compare technical architectures, outline unit-economics variables, identify regulatory risks, and produce a concise stakeholder brief.",
  },
  {
    label: "Repository Audit Proposal",
    tag: "Engineering",
    prompt:
      "Inspect the target GitHub repository's structure and open issues, summarize architectural risks, and prepare a prioritized engineering roadmap. Require explicit approval before opening any GitHub issue.",
  },
];

// ── Command Home / Launchpad ────────────────────────────────────────────

function CommandHomeTab() {
  const { state, openWork, open, toast } = useApp();
  const [instruction, setInstruction] = useState("");
  const [showBudget, setShowBudget] = useState(false);
  const [maxTokens, setMaxTokens] = useState("");
  const [maxCostUsd, setMaxCostUsd] = useState("");
  const [launching, setLaunching] = useState(false);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);

  const load = useCallback(async () => {
    const [r, a, i] = await Promise.all([api.runs(), api.approvals("pending"), api.integrations()]);
    setRuns(r.runs);
    setPending(a.approvals);
    setIntegrations(i.integrations);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.runsVersion, state.approvalsVersion, state.integrationsVersion]);

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instruction.trim()) return;
    setLaunching(true);
    try {
      const budget: RunBudget | undefined =
        maxTokens || maxCostUsd
          ? {
              ...(maxTokens ? { maxTokens: Number(maxTokens) } : {}),
              ...(maxCostUsd ? { maxCostUsd: Number(maxCostUsd) } : {}),
            }
          : undefined;
      const res = await api.startRun(instruction.trim(), undefined, budget);
      setInstruction("");
      toast(`Run #${res.run.id} planned (${res.tasks.length} task${res.tasks.length === 1 ? "" : "s"}).`);
      openWork("canvas", res.run.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not launch run.");
    } finally {
      setLaunching(false);
    }
  };

  const verifiedCount = integrations.filter((i) => i.verificationState === "connected_verified").length;
  const configuredCount = integrations.filter(
    (i) => i.verificationState === "configured_unverified" || i.verificationState === "connected_verified",
  ).length;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Hero Executive Command Card */}
      <section className="relative overflow-hidden rounded-3xl bg-side p-6 text-white shadow-pop ring-1 ring-side-line md:p-8">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-accent/25 blur-3xl"
        />
        <div className="relative">
          <div className="flex flex-wrap items-center gap-2">
            <NexoraLogo size={26} light />
            <span className="text-[11px] font-semibold tracking-[0.1em] text-accent-tint uppercase">
              Governed Autonomous Workforce Engine
            </span>
            {state.status && (
              <span
                className={clsx(
                  "rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold",
                  state.status.mock
                    ? "bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/30"
                    : "bg-emerald-400/15 text-emerald-200 ring-1 ring-emerald-400/30",
                )}
              >
                {state.status.mock ? "Explicit [MOCK] Mode — configure an LLM key in .env for live inference" : "Live Multi-Provider Mode"}
              </span>
            )}
          </div>
          <h2 className="mt-3 text-[24px] font-semibold tracking-[-0.025em] text-white md:text-[28px]">
            One instruction. Collective intelligence.
          </h2>
          <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-side-mute">
            Orchestrate {state.bots.length} specialist agents across parallel DAG pipelines, structured collaboration rooms, persistent Markdown memory,
            and fail-closed human approvals.
          </p>

          <form onSubmit={handleLaunch} className="mt-5 space-y-2.5">
            <div className="rounded-2xl bg-white p-2 shadow-card">
              <textarea
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                rows={3}
                placeholder="Give the Chief of Staff a complex business, research, analytics, or engineering objective…"
                className="w-full resize-none rounded-xl bg-transparent px-3 py-2 text-[14px] text-ink placeholder:text-faint focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowBudget((v) => !v)}
                  className="text-[12px] font-medium text-mute hover:text-accent cursor-pointer"
                >
                  {showBudget ? "Hide budget limits" : "+ Optional token / cost budget"}
                </button>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => openWork("canvas")}>
                    Open Canvas
                  </Button>
                  <Button type="submit" size="sm" variant="primary" disabled={launching || !instruction.trim()}>
                    {launching ? <Loader2 size={13} className="animate-spin" /> : <Rocket size={13} />}
                    Plan &amp; Execute
                  </Button>
                </div>
              </div>
            </div>

            {showBudget && (
              <div className="grid grid-cols-1 gap-2 rounded-xl bg-side-surface p-3 ring-1 ring-side-line sm:grid-cols-2">
                <label className="text-[11.5px] text-side-mute">
                  Max tokens per run
                  <input
                    type="number"
                    min={1000}
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(e.target.value)}
                    placeholder="e.g. 50000"
                    className="mt-1 w-full rounded-lg bg-side px-2.5 py-1.5 text-[12.5px] text-white ring-1 ring-side-line focus:ring-accent-tint focus:outline-none"
                  />
                </label>
                <label className="text-[11.5px] text-side-mute">
                  Max estimated spend (USD)
                  <input
                    type="number"
                    step="0.05"
                    min={0.01}
                    value={maxCostUsd}
                    onChange={(e) => setMaxCostUsd(e.target.value)}
                    placeholder="e.g. 0.50"
                    className="mt-1 w-full rounded-lg bg-side px-2.5 py-1.5 text-[12.5px] text-white ring-1 ring-side-line focus:ring-accent-tint focus:outline-none"
                  />
                </label>
              </div>
            )}
          </form>

          {/* Reusable starter templates (generic, never hard-coded to one demo) */}
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {SAMPLE_PROMPTS.map((sp) => (
              <button
                key={sp.label}
                type="button"
                onClick={() => setInstruction(sp.prompt)}
                className="rounded-xl bg-side-surface/90 p-3 text-left ring-1 ring-side-line transition hover:bg-side-hover hover:ring-accent-tint/50 cursor-pointer"
              >
                <span className="text-[10px] font-semibold tracking-wider text-accent-tint uppercase">{sp.tag}</span>
                <span className="mt-0.5 block text-[12.5px] font-medium text-white">{sp.label}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* KPI Strip */}
      <div className="tnum grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <button
          onClick={() => openWork("agents")}
          className="rounded-2xl bg-raised p-4 text-left shadow-card ring-1 ring-line transition hover:ring-accent/50 cursor-pointer"
        >
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Specialist Agents</p>
          <p className="mt-1.5 text-[26px] font-semibold tracking-[-0.02em] text-ink">{state.bots.length}</p>
          <p className="mt-0.5 text-[11.5px] text-faint">{state.rooms.length} collaboration rooms</p>
        </button>
        <button
          onClick={() => openWork("canvas")}
          className="rounded-2xl bg-raised p-4 text-left shadow-card ring-1 ring-line transition hover:ring-accent/50 cursor-pointer"
        >
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Orchestrated Runs</p>
          <p className="mt-1.5 text-[26px] font-semibold tracking-[-0.02em] text-ink">{runs.length}</p>
          <p className="mt-0.5 text-[11.5px] text-faint">
            {runs.filter((r) => r.status === "done").length} complete · {runs.filter((r) => r.status === "running").length} active
          </p>
        </button>
        <button
          onClick={() => openWork("approvals")}
          className="rounded-2xl bg-raised p-4 text-left shadow-card ring-1 ring-line transition hover:ring-accent/50 cursor-pointer"
        >
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Pending Approvals</p>
          <p className={clsx("mt-1.5 text-[26px] font-semibold tracking-[-0.02em]", pending.length > 0 ? "text-warn" : "text-ink")}>
            {pending.length}
          </p>
          <p className="mt-0.5 text-[11.5px] text-faint">Fail-closed governance queue</p>
        </button>
        <button
          onClick={() => openWork("integrations")}
          className="rounded-2xl bg-raised p-4 text-left shadow-card ring-1 ring-line transition hover:ring-accent/50 cursor-pointer"
        >
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Verified Integrations</p>
          <p className="mt-1.5 text-[26px] font-semibold tracking-[-0.02em] text-ink">{verifiedCount}</p>
          <p className="mt-0.5 text-[11.5px] text-faint">{configuredCount} configured total</p>
        </button>
      </div>

      {/* Bottom 2-column summary: Recent Runs + Rooms & Approvals */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[14.5px] font-semibold text-ink">Recent Orchestration Runs</h3>
            <button onClick={() => openWork("canvas")} className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline cursor-pointer">
              Execution Canvas <ArrowRight size={12} />
            </button>
          </div>
          {runs.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-mute">
              No runs yet. Submit an objective above to see Nexora&apos;s parallel DAG Execution Canvas in action.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {runs.slice(0, 6).map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => openWork("canvas", r.id)}
                    className="flex w-full items-center justify-between gap-3 py-2.5 text-left transition hover:bg-hover/60 rounded-lg px-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-ink">{r.title}</p>
                      <p className="mt-0.5 text-[11px] text-faint">
                        #{r.id} · {new Date(r.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <StatusBadge tone={runTone(r.status)} dot>{r.status.replace("_", " ")}</StatusBadge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-4">
          <div className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold text-ink">Collaboration Rooms</h3>
              <span className="text-[11.5px] text-faint">6 typed collab intents</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {state.rooms.slice(0, 4).map((room) => (
                <button
                  key={room.id}
                  onClick={() => open(`room:${room.id}`)}
                  className="flex flex-col rounded-xl bg-app p-3 text-left ring-1 ring-line transition hover:bg-hover hover:ring-accent/40 cursor-pointer"
                >
                  <span className="flex items-center justify-between text-[13px] font-semibold text-ink">
                    <span className="truncate">{room.name}</span>
                    <MessageSquare size={12} className="shrink-0 text-accent" />
                  </span>
                  <span className="mt-1 line-clamp-2 text-[11px] leading-snug text-mute">{room.topic}</span>
                  <span className="mt-2 text-[10.5px] font-medium text-faint">
                    {room.memberIds.length} specialists · {room.mode}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {pending.length > 0 && (
            <div className="rounded-2xl bg-warn-soft p-4 ring-1 ring-[#FDE68A]">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-warn">
                  <ShieldAlert size={15} /> {pending.length} action{pending.length === 1 ? "" : "s"} awaiting approval
                </p>
                <Button size="sm" variant="primary" onClick={() => openWork("approvals")}>
                  Review queue
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ── Execution Canvas Workspace ──────────────────────────────────────────

function CanvasWorkspaceTab() {
  const { state, selectedRunId, setSelectedRunId, toast } = useApp();
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [detail, setDetail] = useState<{ run: RunRecord; tasks: TaskRecord[] } | null>(null);
  const [quickPrompt, setQuickPrompt] = useState("");
  const [starting, setStarting] = useState(false);

  const loadRuns = useCallback(async () => {
    const { runs: list } = await api.runs();
    setRuns(list);
    const id = selectedRunId && list.some((r) => r.id === selectedRunId) ? selectedRunId : list[0]?.id ?? null;
    if (id !== selectedRunId) setSelectedRunId(id);
    if (id) {
      const d = await api.run(id);
      setDetail(d);
    } else {
      setDetail(null);
    }
  }, [selectedRunId, setSelectedRunId]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadRuns().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [loadRuns, state.runsVersion]);

  const startQuick = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickPrompt.trim()) return;
    setStarting(true);
    try {
      const res = await api.startRun(quickPrompt.trim());
      setQuickPrompt("");
      setSelectedRunId(res.run.id);
      setDetail({ run: res.run, tasks: res.tasks });
      toast(`Started run #${res.run.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not start run.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="grid h-full min-h-[540px] grid-cols-1 gap-4 xl:grid-cols-[260px_1fr]">
      {/* Run selector sidebar */}
      <aside className="flex min-h-0 flex-col rounded-2xl bg-raised p-3 shadow-card ring-1 ring-line">
        <form onSubmit={startQuick} className="mb-3 flex gap-1.5">
          <input
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            placeholder="New run instruction…"
            className={clsx(inputClass, "px-2.5 py-1.5 text-[12px]")}
          />
          <Button size="sm" variant="primary" type="submit" disabled={starting || !quickPrompt.trim()} aria-label="Start run">
            {starting ? <Loader2 size={12} className="animate-spin" /> : <Plus size={14} />}
          </Button>
        </form>
        <p className="mb-1.5 px-1.5 text-[10.5px] font-semibold tracking-wider text-mute uppercase">Runs ({runs.length})</p>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {runs.map((r) => {
            const active = detail?.run.id === r.id;
            return (
              <li key={r.id}>
                <button
                  onClick={() => setSelectedRunId(r.id)}
                  className={clsx(
                    "flex w-full flex-col rounded-xl p-2.5 text-left transition cursor-pointer",
                    active ? "bg-active ring-1 ring-accent/50" : "hover:bg-hover",
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <StatusBadge tone={runTone(r.status)} dot>{r.status.replace("_", " ")}</StatusBadge>
                    <span className="font-mono text-[10px] text-faint">#{r.id}</span>
                  </div>
                  <span className="mt-1 line-clamp-2 text-[12.5px] font-medium text-ink">{r.title}</span>
                  <span className="mt-0.5 text-[10.5px] text-faint">{new Date(r.createdAt).toLocaleTimeString()}</span>
                </button>
              </li>
            );
          })}
          {runs.length === 0 && (
            <li className="px-2 py-8 text-center text-[12px] text-mute">
              <GitBranch size={20} className="mx-auto mb-1.5 text-faint" />
              Enter a prompt above to visualize your first DAG.
            </li>
          )}
        </ul>
      </aside>

      <div className="min-h-0">
        {detail ? (
          <ExecutionCanvas run={detail.run} tasks={detail.tasks} bots={state.bots} onReload={loadRuns} toast={toast} />
        ) : (
          <div className="canvas-grid flex h-full min-h-[420px] flex-col items-center justify-center rounded-2xl p-8 text-center ring-1 ring-line">
            <GitBranch size={34} className="text-accent" />
            <h3 className="mt-3 text-[16px] font-semibold text-ink">Execution Canvas Ready</h3>
            <p className="mt-1 max-w-md text-[13px] text-mute">
              Launch an orchestration run to inspect parallel specialist branches, real-time checkpoints, mid-run interruptions, and downloadable exports.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Approval Centre ─────────────────────────────────────────────────────

function ApprovalCentreTab() {
  const { state, toast } = useApp();
  const [filter, setFilter] = useState<string>("pending");
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.approvals(filter === "all" ? undefined : filter);
    setItems(res.approvals);
  }, [filter]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.approvalsVersion]);

  const decide = async (id: string, approved: boolean) => {
    const reason = approved ? undefined : (window.prompt("Reason for rejection (logged in audit trail):") ?? "Rejected by reviewer");
    setBusyId(id);
    try {
      await api.resolveApproval(id, approved, reason || undefined);
      toast(approved ? "Approved (single-use token ready)." : "Rejected — external action executed 0 times.");
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not resolve request.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" className="inline-flex flex-wrap gap-1 rounded-xl bg-raised-2 p-1 text-[12.5px]">
          {["pending", "approved", "rejected", "expired", "cancelled", "all"].map((st) => (
            <button
              key={st}
              role="tab"
              aria-selected={filter === st}
              onClick={() => setFilter(st)}
              className={clsx(
                "rounded-lg px-3 py-1 font-medium capitalize transition cursor-pointer",
                filter === st ? "bg-raised text-ink shadow-xs" : "text-mute hover:text-ink",
              )}
            >
              {st}
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" onClick={load}>
          <RefreshCw size={12.5} /> Refresh
        </Button>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl bg-raised p-12 text-center shadow-card ring-1 ring-line">
          <ShieldCheck size={32} className="mx-auto text-ok" />
          <p className="mt-2.5 text-[14.5px] font-semibold text-ink">No {filter === "all" ? "" : filter} approval requests</p>
          <p className="mt-1 text-[12.5px] text-mute">
            Any external write, destructive action, or unclassified tool automatically parks here bound to its exact SHA-256 argument hash.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((a) => (
            <li key={a.id} className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={runTone(a.status)} dot>{a.status}</StatusBadge>
                    <code className="rounded-md bg-raised-2 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-ink">{a.tool}</code>
                    <span className="text-[12px] text-mute">by <strong className="text-ink">{a.botName}</strong></span>
                    {a.consumedAt && <StatusBadge tone="neutral">consumed once</StatusBadge>}
                    {a.runId && <span className="font-mono text-[11px] text-faint">run:{a.runId}</span>}
                  </div>
                  <p className="mt-2 text-[13px] font-medium text-ink">{a.preview}</p>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-faint">
                    <span>id: {a.id}</span>
                    {a.destination && <span>dest: {a.destination}</span>}
                    {a.argsHash && <span>argsHash: sha256:{a.argsHash.slice(0, 16)}…</span>}
                    <span>requested: {new Date(a.requestedAt).toLocaleString()}</span>
                  </div>
                  {a.reason && <p className="mt-1.5 text-[12px] text-danger">Reason: {a.reason}</p>}
                </div>
                {a.status === "pending" && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="danger" disabled={busyId === a.id} onClick={() => decide(a.id, false)}>
                      <X size={13} /> Reject
                    </Button>
                    <Button size="sm" variant="primary" disabled={busyId === a.id} onClick={() => decide(a.id, true)}>
                      <Check size={13} /> Approve once
                    </Button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Specialist Agents & YAML Factory (Preview Before Save!) ─────────────

function SpecialistAgentsTab() {
  const { state, open, refresh, toast } = useApp();
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<AgentPreviewResult | null>(null);
  const [previewYaml, setPreviewYaml] = useState("");
  const [previewFile, setPreviewFile] = useState("");
  const [busy, setBusy] = useState(false);

  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [editingYaml, setEditingYaml] = useState("");

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return;
    setBusy(true);
    try {
      const res = await api.previewAgent(description.trim());
      setPreview(res.preview);
      setPreviewYaml(res.preview.yaml);
      setPreviewFile(res.preview.fileName);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not generate preview.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNew = async () => {
    if (!previewFile || !previewYaml.trim()) return;
    setBusy(true);
    try {
      const { bot } = await api.saveNewAgentYaml(previewFile, previewYaml);
      setPreview(null);
      setDescription("");
      await refresh();
      toast(`Created specialist ${bot.name} (@${bot.handle}) — immediately available in chat, rooms & orchestrator.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Validation failed.");
    } finally {
      setBusy(false);
    }
  };

  const openSpec = async (fileName: string) => {
    try {
      const res = await api.agentSpec(fileName);
      setEditingFile(res.fileName);
      setEditingYaml(res.content);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not open YAML spec.");
    }
  };

  const saveSpec = async () => {
    if (!editingFile) return;
    setBusy(true);
    try {
      await api.saveAgentSpec(editingFile, editingYaml);
      setEditingFile(null);
      await refresh();
      toast(`Saved & hot-loaded ${editingFile}.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "YAML validation failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* NL Agent Factory with Preview Before Save */}
      <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <Sparkles size={16} className="text-accent" /> Natural-Language Specialist Factory (Preview Before Save)
            </h3>
            <p className="mt-0.5 text-[12px] text-mute">
              Describe a new role in plain language. Nexora validates unique handle, safe filename, allowed tools, and caps NL agents at{" "}
              <code>controlled</code> (no self-granted <code>full</code> access).
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              const r = await api.reloadAgents();
              await refresh();
              toast(`Reloaded /agents: ${r.loaded.length} loaded, ${r.updated.length} updated.`);
            }}
          >
            <RefreshCw size={12.5} /> Hot-reload /agents
          </Button>
        </div>

        <form onSubmit={handlePreview} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Financial Risk Reviewer who audits pricing sheets and flags unit-economics gaps with conservative assumptions"
            className={inputClass}
          />
          <Button type="submit" variant="primary" disabled={busy || !description.trim()} className="shrink-0">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <BotIcon size={13} />} Preview YAML
          </Button>
        </form>

        {preview && (
          <div className="mt-4 space-y-3 rounded-xl bg-app p-4 ring-1 ring-accent/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusBadge tone="accent">Draft Preview</StatusBadge>
                <input
                  value={previewFile}
                  onChange={(e) => setPreviewFile(e.target.value)}
                  className="rounded-lg bg-raised px-2.5 py-1 font-mono text-[12px] ring-1 ring-line"
                  aria-label="YAML filename"
                />
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Discard</Button>
                <Button size="sm" variant="primary" disabled={busy} onClick={handleSaveNew}>
                  <Check size={13} /> Validate &amp; Save Agent
                </Button>
              </div>
            </div>
            {preview.warnings.length > 0 && (
              <ul className="space-y-1 rounded-lg bg-warn-soft p-2.5 text-[11.5px] text-warn ring-1 ring-[#FDE68A]">
                {preview.warnings.map((w, i) => <li key={i}>• {w}</li>)}
              </ul>
            )}
            <textarea
              value={previewYaml}
              onChange={(e) => setPreviewYaml(e.target.value)}
              rows={14}
              spellCheck={false}
              className={clsx(inputClass, "font-mono text-[12px]")}
            />
          </div>
        )}
      </section>

      {/* Inline YAML Spec Editor */}
      {editingFile && (
        <section className="rounded-2xl bg-raised p-5 shadow-pop ring-2 ring-accent">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="font-mono text-[13.5px] font-semibold text-ink">Editing agents/{editingFile}</h4>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditingFile(null)}>Cancel</Button>
              <Button size="sm" variant="primary" disabled={busy} onClick={saveSpec}>Save &amp; Hot-Load</Button>
            </div>
          </div>
          <textarea
            value={editingYaml}
            onChange={(e) => setEditingYaml(e.target.value)}
            rows={15}
            spellCheck={false}
            className={clsx(inputClass, "font-mono text-[12px]")}
          />
        </section>
      )}

      {/* Specialist grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {state.bots.map((bot) => (
          <article key={bot.id} className="flex flex-col rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
            <div className="flex items-start gap-3">
              <BotAvatar bot={bot} size={38} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="truncate text-[14.5px] font-semibold text-ink">{bot.name}</h4>
                  <StatusBadge tone={bot.approval === "full" ? "danger" : bot.approval === "controlled" ? "accent" : "warn"}>
                    {bot.approval.replace("_", " ")}
                  </StatusBadge>
                </div>
                <p className="font-mono text-[11px] text-faint">@{bot.handle}</p>
                <p className="mt-1 text-[12px] font-medium text-mute">{bot.title}</p>
              </div>
            </div>
            {bot.description && <p className="mt-2.5 text-[12px] leading-relaxed text-mute">{bot.description}</p>}
            <div className="mt-3 flex flex-wrap gap-1">
              {(bot.skills ?? []).map((s) => (
                <span key={s} className="rounded-md bg-raised-2 px-1.5 py-0.5 font-mono text-[10.5px] text-ink">{s}</span>
              ))}
            </div>
            <p className="mt-2.5 truncate font-mono text-[10.5px] text-faint" title={bot.model}>
              model: {bot.model}
            </p>
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-3 mt-3">
              <Button size="sm" variant="primary" onClick={() => open(`dm:${bot.id}`)}>
                <MessageSquare size={12} /> Chat
              </Button>
              {bot.agentSpecPath && (
                <Button size="sm" variant="secondary" onClick={() => openSpec(bot.agentSpecPath!)}>
                  <Code2 size={12} /> YAML
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

// ── Scheduled Autonomous Workflows ──────────────────────────────────────

function SchedulesTab() {
  const { state, openWork, toast } = useApp();
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrenceRecord[]>([]);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecurrence }>>([]);

  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [kind, setKind] = useState<"interval" | "daily" | "weekly">("interval");
  const [everyMinutes, setEveryMinutes] = useState("60");
  const [atTime, setAtTime] = useState("09:00");
  const [weekday, setWeekday] = useState("1");
  const [missedRunPolicy, setMissedRunPolicy] = useState<"catch_up_once" | "skip">("catch_up_once");
  const [preventOverlap, setPreventOverlap] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await api.schedules();
    setSchedules(res.schedules);
    setOccurrences(res.occurrences ?? []);
    setTemplates(res.templates);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.schedulesVersion]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instruction.trim()) return;
    setBusy(true);
    try {
      const recurrence: ScheduleRecurrence =
        kind === "interval"
          ? { kind: "interval", everyMinutes: Math.max(0.05, Number(everyMinutes) || 15) }
          : kind === "daily"
            ? { kind: "daily", atTime }
            : { kind: "weekly", weekday: Number(weekday), atTime };
      await api.createSchedule({
        name: name.trim() || "Scheduled workflow",
        instruction: instruction.trim(),
        recurrence,
        missedRunPolicy,
        preventOverlap,
      });
      setName("");
      setInstruction("");
      toast("Schedule created.");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create schedule.");
    } finally {
      setBusy(false);
    }
  };

  const recurrenceLabel = (r: ScheduleRecurrence) => {
    if (r.kind === "interval") return r.everyMinutes < 1 ? `Every ${Math.round(r.everyMinutes * 60)}s` : `Every ${r.everyMinutes} min`;
    if (r.kind === "daily") return `Daily at ${r.atTime}`;
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `Weekly ${days[r.weekday] ?? "Mon"} at ${r.atTime}`;
  };

  return (
    <div className="space-y-6">
      {/* Builder */}
      <form onSubmit={handleCreate} className="space-y-3 rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
            <CalendarClock size={16} className="text-accent" /> Create Recurring Workflow
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {templates.slice(0, 4).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setName(t.name);
                  setInstruction(t.instruction);
                  setKind(t.recurrence.kind);
                  if (t.recurrence.kind === "interval") setEveryMinutes(String(t.recurrence.everyMinutes));
                  else setAtTime(t.recurrence.atTime);
                }}
                className="rounded-lg bg-app px-2 py-1 text-[11px] font-medium text-mute ring-1 ring-line hover:text-accent cursor-pointer"
              >
                + {t.name}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Schedule name" className={inputClass} />
          <select value={kind} onChange={(e) => setKind(e.target.value as "interval" | "daily" | "weekly")} className={inputClass} aria-label="Recurrence type">
            <option value="interval">Interval (minutes)</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </select>
          {kind === "interval" ? (
            <input value={everyMinutes} onChange={(e) => setEveryMinutes(e.target.value)} type="number" step="0.05" min="0.05" placeholder="Minutes (0.5 = 30s)" className={inputClass} />
          ) : kind === "daily" ? (
            <input value={atTime} onChange={(e) => setAtTime(e.target.value)} type="time" className={inputClass} />
          ) : (
            <div className="flex gap-2">
              <select value={weekday} onChange={(e) => setWeekday(e.target.value)} className={inputClass} aria-label="Weekday">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
              <input value={atTime} onChange={(e) => setAtTime(e.target.value)} type="time" className={inputClass} />
            </div>
          )}
        </div>
        <textarea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          rows={2}
          placeholder="Instruction executed by the Chief of Staff on each occurrence (inherits exact same approval gates & permissions)…"
          className={inputClass}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-[12px] text-mute">
            <label className="inline-flex items-center gap-1.5">
              Missed-run policy:
              <select
                value={missedRunPolicy}
                onChange={(e) => setMissedRunPolicy(e.target.value as "catch_up_once" | "skip")}
                className="rounded-lg bg-app px-2 py-1 text-[12px] ring-1 ring-line"
              >
                <option value="catch_up_once">Catch up once</option>
                <option value="skip">Skip missed</option>
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={preventOverlap} onChange={(e) => setPreventOverlap(e.target.checked)} />
              Prevent overlap if prior run active
            </label>
          </div>
          <Button size="sm" variant="primary" type="submit" disabled={busy || !instruction.trim()}>
            <Plus size={13} /> Save schedule
          </Button>
        </div>
      </form>

      {/* Active schedules */}
      <ul className="space-y-3">
        {schedules.map((s) => (
          <li key={s.id} className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14.5px] font-semibold text-ink">{s.name}</span>
                  <StatusBadge tone={s.enabled ? "ok" : "neutral"} dot>{s.enabled ? "active" : "paused"}</StatusBadge>
                  <StatusBadge tone="accent">{recurrenceLabel(s.recurrence)}</StatusBadge>
                  {s.lastStatus && <StatusBadge tone={runTone(s.lastStatus)}>last: {s.lastStatus.replace("_", " ")}</StatusBadge>}
                </div>
                <p className="mt-1.5 text-[12.5px] text-mute">{s.instruction}</p>
                <div className="tnum mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-faint">
                  <span>next: {new Date(s.nextRunAt).toLocaleString()}</span>
                  {s.lastRunAt && <span>last fired: {new Date(s.lastRunAt).toLocaleString()}</span>}
                  {s.lastCompletedAt && <span>settled: {new Date(s.lastCompletedAt).toLocaleString()}</span>}
                  <span>tz: {s.timezone ?? "local"} · missed: {s.missedRunPolicy ?? "catch_up_once"}</span>
                  {s.lastRunId && (
                    <button onClick={() => openWork("canvas", s.lastRunId)} className="font-mono text-accent hover:underline cursor-pointer">
                      view run #{s.lastRunId}
                    </button>
                  )}
                </div>
                {s.lastError && <p className="mt-1.5 text-[11.5px] text-danger">{s.lastError}</p>}
              </div>
              <div className="flex shrink-0 gap-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    const r = await api.runScheduleNow(s.id);
                    toast(r.skippedOverlap ? "Skipped: prior run is still active." : `Triggered run #${r.runId}.`);
                    await load();
                  }}
                >
                  <Play size={12} /> Run now
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await api.updateSchedule(s.id, { enabled: !s.enabled });
                    await load();
                  }}
                >
                  {s.enabled ? <Pause size={12} /> : <Play size={12} />}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    if (!window.confirm(`Delete schedule "${s.name}"?`)) return;
                    await api.deleteSchedule(s.id);
                    await load();
                  }}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      {/* Occurrence ledger */}
      {occurrences.length > 0 && (
        <section className="overflow-hidden rounded-2xl bg-raised shadow-card ring-1 ring-line">
          <header className="border-b border-line bg-[#F8F9FC] px-4 py-2.5 text-[12px] font-semibold text-ink">
            Durable Occurrence Ledger (prevents duplicate firing &amp; tracks true terminal status)
          </header>
          <div className="overflow-x-auto">
            <table className="tnum w-full border-collapse text-left text-[11.5px]">
              <thead className="border-b border-line text-[10.5px] text-mute uppercase">
                <tr>
                  <th className="px-4 py-2">Occurrence Key</th>
                  <th className="px-3 py-2">Scheduled For</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-4 py-2">Run</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {occurrences.slice(0, 20).map((o) => (
                  <tr key={o.occurrenceKey}>
                    <td className="px-4 py-1.5 font-mono text-[10.5px] text-ink">{o.occurrenceKey}</td>
                    <td className="px-3 py-1.5 text-mute">{new Date(o.scheduledFor).toLocaleString()}</td>
                    <td className="px-3 py-1.5">
                      <StatusBadge tone={runTone(o.status)}>{o.status.replace("_", " ")}</StatusBadge>
                    </td>
                    <td className="px-4 py-1.5">
                      {o.runId ? (
                        <button onClick={() => openWork("canvas", o.runId)} className="font-mono text-accent hover:underline cursor-pointer">
                          #{o.runId}
                        </button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

// ── Main WorkView Shell ─────────────────────────────────────────────────

export function WorkView() {
  const { workTab, openWork, sidebarOpen, setSidebarOpen, state, pendingApprovalCount } = useApp();
  const meta = TAB_META[workTab] ?? TAB_META.home;

  const quickTabs: Array<{ id: WorkTab; label: string }> = useMemo(
    () => [
      { id: "home", label: "Home" },
      { id: "canvas", label: "Canvas" },
      { id: "approvals", label: pendingApprovalCount > 0 ? `Approvals (${pendingApprovalCount})` : "Approvals" },
      { id: "agents", label: "Agents" },
      { id: "schedules", label: "Schedules" },
      { id: "integrations", label: "Integrations" },
      { id: "skills", label: "Data & Skills" },
      { id: "memory", label: "Memory" },
      { id: "models", label: "Models" },
      { id: "audit", label: "Audit" },
    ],
    [pendingApprovalCount],
  );

  return (
    <div className="flex h-full w-full flex-col bg-app">
      {/* Crisp white top bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line bg-raised px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          {!sidebarOpen && (
            <IconButton label="Show navigation sidebar" onClick={() => setSidebarOpen(true)}>
              <PanelLeft size={18} />
            </IconButton>
          )}
          <div className="min-w-0">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">{meta.title}</h1>
            <p className="truncate text-[12px] text-mute">{meta.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {state.status && (
            <StatusBadge tone={state.status.mock ? "warn" : "ok"} dot>
              {state.status.mock ? "MOCK mode" : "LIVE mode"}
            </StatusBadge>
          )}
          <div className="hidden 2xl:inline-flex items-center gap-0.5 rounded-xl bg-raised-2 p-1 text-[11.5px]">
            {quickTabs.map((t) => (
              <button
                key={t.id}
                onClick={() => openWork(t.id)}
                className={clsx(
                  "rounded-lg px-2 py-1 font-medium transition cursor-pointer",
                  workTab === t.id ? "bg-raised text-ink shadow-xs" : "text-mute hover:text-ink",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Scrollable workspace surface */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {workTab === "home" && <CommandHomeTab />}
        {workTab === "canvas" && <CanvasWorkspaceTab />}
        {workTab === "approvals" && <ApprovalCentreTab />}
        {workTab === "agents" && <SpecialistAgentsTab />}
        {workTab === "schedules" && <SchedulesTab />}
        {workTab === "integrations" && <IntegrationsMcpTab />}
        {workTab === "skills" && <SkillsDataLabTab />}
        {workTab === "memory" && <MemoryWorkspaceTab />}
        {workTab === "models" && <ModelsUsageTab />}
        {workTab === "audit" && <AuditLogTab />}
      </div>
    </div>
  );
}
