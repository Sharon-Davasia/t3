"use client";

import clsx from "clsx";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Layers,
  Loader2,
  Presentation,
  RefreshCw,
  ShieldAlert,
  Square,
  Table2,
  XCircle,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "@/lib/client/api";
import type { Bot, RunRecord, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { Button, StatusBadge, inputClass, type BadgeTone } from "./ui";

const NODE_W = 224;
const NODE_H = 92;
const COL_GAP = 68;
const ROW_GAP = 26;
const PAD = 32;

function statusTone(status: string): BadgeTone {
  switch (status) {
    case "succeeded":
    case "done":
    case "complete":
      return "ok";
    case "running":
    case "planning":
      return "accent";
    case "waiting_approval":
    case "partial":
    case "interrupted":
      return "warn";
    case "failed":
    case "timed_out":
      return "danger";
    default:
      return "neutral";
  }
}

function nodeColors(status: TaskStatus, superseded?: boolean) {
  if (superseded) return { stroke: "#CBD2DF", fill: "#F8FAFC", bar: "#94A3B8", text: "#64748B" };
  switch (status) {
    case "succeeded":
      return { stroke: "#86EFAC", fill: "#FFFFFF", bar: "#15803D", text: "#101522" };
    case "running":
      return { stroke: "#5269AC", fill: "#FFFFFF", bar: "#5269AC", text: "#101522" };
    case "waiting_approval":
      return { stroke: "#F59E0B", fill: "#FFFDF7", bar: "#D97706", text: "#101522" };
    case "failed":
    case "timed_out":
      return { stroke: "#FDA4AF", fill: "#FFF5F6", bar: "#BE123C", text: "#101522" };
    case "cancelled":
      return { stroke: "#CBD2DF", fill: "#F8FAFC", bar: "#64748B", text: "#64748B" };
    default:
      return { stroke: "#DCE1EC", fill: "#FFFFFF", bar: "#ACBFFF", text: "#101522" };
  }
}

function layoutDag(tasks: TaskRecord[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depthMemo = new Map<string, number>();

  const depthOf = (id: string, stack = new Set<string>()): number => {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (stack.has(id)) return 0;
    stack.add(id);
    const t = byId.get(id);
    if (!t || !t.dependsOn.length) {
      depthMemo.set(id, 0);
      return 0;
    }
    const maxParent = Math.max(
      ...t.dependsOn.map((pid) => (byId.has(pid) ? depthOf(pid, new Set(stack)) + 1 : 0)),
    );
    depthMemo.set(id, maxParent);
    return maxParent;
  };

  const columns = new Map<number, TaskRecord[]>();
  for (const t of tasks) {
    const d = depthOf(t.id);
    columns.set(d, [...(columns.get(d) ?? []), t]);
  }
  const colKeys = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...colKeys.map((k) => columns.get(k)!.length));
  const totalH = PAD * 2 + maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
  const totalW = Math.max(680, PAD * 2 + colKeys.length * NODE_W + Math.max(0, colKeys.length - 1) * COL_GAP);

  const pos = new Map<string, { x: number; y: number; col: number }>();
  colKeys.forEach((col, ci) => {
    const items = columns.get(col)!;
    const colH = items.length * NODE_H + (items.length - 1) * ROW_GAP;
    const startY = Math.max(PAD, (totalH - colH) / 2);
    items.forEach((t, ri) => {
      pos.set(t.id, {
        x: PAD + ci * (NODE_W + COL_GAP),
        y: startY + ri * (NODE_H + ROW_GAP),
        col: ci,
      });
    });
  });

  const edges: Array<{ from: string; to: string; superseded: boolean; active: boolean }> = [];
  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      if (pos.has(dep) && pos.has(t.id)) {
        const parent = byId.get(dep);
        edges.push({
          from: dep,
          to: t.id,
          superseded: Boolean(t.superseded || parent?.superseded),
          active: parent?.status === "succeeded" && (t.status === "running" || t.status === "succeeded"),
        });
      }
    }
  }

  return { pos, edges, width: totalW, height: Math.max(260, totalH), colCount: colKeys.length };
}

function fmtMs(ms?: number): string {
  if (ms === undefined || ms === null) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ExecutionCanvas({
  run,
  tasks,
  bots,
  onReload,
  toast,
}: {
  run: RunRecord;
  tasks: TaskRecord[];
  bots: Bot[];
  onReload: () => Promise<void>;
  toast: (msg: string) => void;
}) {
  const [viewMode, setViewMode] = useState<"dag" | "table" | "deliverable">("dag");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [reviseText, setReviseText] = useState("");
  const [busy, setBusy] = useState(false);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const layout = useMemo(() => layoutDag(tasks), [tasks]);
  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null,
    [tasks, selectedTaskId],
  );

  const isActive = !["done", "partial", "failed", "cancelled"].includes(run.status);
  const stats = useMemo(() => {
    const active = tasks.filter((t) => !t.superseded);
    return {
      total: active.length,
      done: active.filter((t) => t.status === "succeeded").length,
      running: active.filter((t) => t.status === "running").length,
      waiting: active.filter((t) => t.status === "waiting_approval").length,
      failed: active.filter((t) => t.status === "failed" || t.status === "timed_out").length,
      superseded: tasks.filter((t) => t.superseded).length,
    };
  }, [tasks]);

  const handleInterrupt = async () => {
    if (!reviseText.trim()) return;
    setBusy(true);
    try {
      const res = await api.interruptRun(run.id, reviseText.trim());
      setReviseText("");
      toast(`Plan revised: preserved ${res.preservedTaskIds.length}, superseded ${res.supersededTaskIds.length}, added ${res.added.length}.`);
      await onReload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not revise run.");
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async () => {
    setBusy(true);
    try {
      await api.cancelRun(run.id);
      toast("Run cancellation dispatched (AbortSignal sent to active tasks).");
      await onReload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Cancel failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleDecideTask = async (taskId: string, approved: boolean) => {
    const reason = approved ? undefined : (window.prompt("Reason for rejecting this task (optional):") ?? "Rejected by reviewer");
    setBusy(true);
    try {
      await api.decideTask(taskId, approved, reason || undefined);
      toast(approved ? "Task approved — resuming execution." : "Task rejected — external action will not run.");
      await onReload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Decision failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async (taskId: string, key: string, resolution: "confirmed_succeeded" | "confirmed_not_applied") => {
    const note = window.prompt("Optional reconciliation note (e.g. checked remote page/issue):") ?? "";
    setBusy(true);
    try {
      await api.reconcileTask(taskId, key, resolution, note || undefined);
      toast("External action status reconciled.");
      await onReload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Reconciliation failed.");
    } finally {
      setBusy(false);
    }
  };

  const conc = run.concurrencyEvidence;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Run header card */}
      <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={statusTone(run.status)} dot>
                {run.status.replace("_", " ")}
              </StatusBadge>
              {run.deliverableKind && (
                <StatusBadge tone={statusTone(run.deliverableKind)}>
                  deliverable: {run.deliverableKind}
                </StatusBadge>
              )}
              {run.planningMode && (
                <StatusBadge tone={run.planningMode === "live_llm" ? "ok" : "neutral"}>
                  plan: {run.planningMode.replace("_", " ")}
                </StatusBadge>
              )}
              {run.executionMode && (
                <StatusBadge tone={run.executionMode === "live" ? "ok" : "warn"}>
                  exec: {run.executionMode}
                </StatusBadge>
              )}
              {run.revisions && run.revisions.length > 0 ? (
                <StatusBadge tone="accent">rev {run.revisions.length + 1}</StatusBadge>
              ) : null}
              <span className="font-mono text-[11px] text-faint">#{run.id}</span>
            </div>
            <h2 className="mt-2 text-[16px] font-semibold tracking-[-0.015em] text-ink">{run.title}</h2>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-mute">{run.instruction}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isActive && (
              <Button size="sm" variant="danger" disabled={busy} onClick={handleCancelRun}>
                <Square size={12} /> Cancel run
              </Button>
            )}
            <a
              href={api.exportRunUrl(run.id, "md")}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-raised px-2.5 text-[12px] font-medium text-ink ring-1 ring-line hover:bg-hover"
              title="Export Markdown report"
            >
              <FileText size={13} className="text-accent" /> .md
            </a>
            <a
              href={api.exportRunUrl(run.id, "json")}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-raised px-2.5 text-[12px] font-medium text-ink ring-1 ring-line hover:bg-hover"
              title="Export structured JSON bundle"
            >
              <FileJson size={13} className="text-accent" /> .json
            </a>
            <a
              href={api.exportRunUrl(run.id, "csv")}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-raised px-2.5 text-[12px] font-medium text-ink ring-1 ring-line hover:bg-hover"
              title="Export CSV task table"
            >
              <FileSpreadsheet size={13} className="text-accent" /> .csv
            </a>
            <a
              href={api.exportRunUrl(run.id, "slides")}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-raised px-2.5 text-[12px] font-medium text-ink ring-1 ring-line hover:bg-hover"
              title="Export slide deck outline"
            >
              <Presentation size={13} className="text-accent" /> Slides
            </a>
          </div>
        </div>

        {/* Integrity / error / concurrency metadata bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
          <div className="tnum flex flex-wrap items-center gap-3 text-[12px] text-mute">
            <span>
              <strong className="text-ink">{stats.done}</strong>/{stats.total} completed
            </span>
            {stats.running > 0 && <span className="text-accent font-medium">{stats.running} running</span>}
            {stats.waiting > 0 && <span className="text-warn font-medium">{stats.waiting} awaiting approval</span>}
            {stats.failed > 0 && <span className="text-danger font-medium">{stats.failed} failed</span>}
            {stats.superseded > 0 && <span className="text-faint">{stats.superseded} superseded</span>}
            {conc && conc.maxConcurrent > 1 && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[#EDF1FC] px-2 py-0.5 text-[11px] font-medium text-accent">
                <Zap size={11} /> Parallel proof: {conc.maxConcurrent} overlapping ({conc.overlaps.length} pair{conc.overlaps.length === 1 ? "" : "s"})
              </span>
            )}
          </div>

          {/* View switcher: DAG Canvas / Table Fallback / Deliverable */}
          <div role="tablist" aria-label="Execution view mode" className="inline-flex rounded-xl bg-raised-2 p-0.5 text-[12px]">
            {[
              { id: "dag" as const, label: "DAG Canvas", icon: GitBranch },
              { id: "table" as const, label: "Table", icon: Table2 },
              { id: "deliverable" as const, label: "Deliverable", icon: Download },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={viewMode === tab.id}
                  onClick={() => setViewMode(tab.id)}
                  className={clsx(
                    "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition-colors cursor-pointer",
                    viewMode === tab.id ? "bg-raised text-ink shadow-xs" : "text-mute hover:text-ink",
                  )}
                >
                  <Icon size={12.5} /> {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {run.error && (
          <div className="mt-2.5 flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-[12px] text-danger ring-1 ring-[#FECDD3]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{run.error}</span>
          </div>
        )}

        {/* Mid-run revision / interruption input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleInterrupt();
          }}
          className="mt-3 flex gap-2"
        >
          <input
            value={reviseText}
            onChange={(e) => setReviseText(e.target.value)}
            placeholder="Interrupt or steer this run mid-flight (preserves completed tasks, supersedes unfinished ones)…"
            className={clsx(inputClass, "py-1.5 text-[12.5px]")}
          />
          <Button size="sm" variant="secondary" type="submit" disabled={busy || !reviseText.trim()}>
            <RefreshCw size={12.5} /> Revise plan
          </Button>
        </form>
      </div>

      {/* Main canvas area */}
      {viewMode === "dag" && (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[1fr_340px]">
          {/* Interactive SVG DAG */}
          <div className="canvas-grid relative min-h-[340px] overflow-auto rounded-2xl ring-1 ring-line">
            <div className="sticky top-2.5 left-3 z-10 inline-flex items-center gap-2 rounded-full bg-raised/90 px-3 py-1 text-[11px] font-medium text-mute shadow-xs ring-1 ring-line backdrop-blur">
              <Layers size={12} className="text-accent" />
              {layout.colCount} dependency wave{layout.colCount === 1 ? "" : "s"} · click any node to inspect output, checkpoint &amp; approvals
            </div>
            <svg
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label={`Task execution DAG for ${run.title}`}
              className="block"
            >
              <defs>
                <marker id="nxArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#94A3B8" />
                </marker>
                <marker id="nxArrowActive" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#5269AC" />
                </marker>
              </defs>

              {/* Dependency bezier curves */}
              {layout.edges.map((e) => {
                const a = layout.pos.get(e.from)!;
                const b = layout.pos.get(e.to)!;
                const x1 = a.x + NODE_W;
                const y1 = a.y + NODE_H / 2;
                const x2 = b.x - 2;
                const y2 = b.y + NODE_H / 2;
                const mx = (x1 + x2) / 2;
                return (
                  <path
                    key={`${e.from}->${e.to}`}
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke={e.superseded ? "#CBD2DF" : e.active ? "#5269AC" : "#94A3B8"}
                    strokeWidth={e.active ? 2 : 1.5}
                    strokeDasharray={e.superseded ? "4 4" : undefined}
                    markerEnd={e.active ? "url(#nxArrowActive)" : "url(#nxArrow)"}
                    opacity={e.superseded ? 0.55 : 0.9}
                  />
                );
              })}

              {/* Task nodes */}
              {tasks.map((task) => {
                const p = layout.pos.get(task.id);
                if (!p) return null;
                const c = nodeColors(task.status, task.superseded);
                const isSel = selectedTask?.id === task.id;
                const agent = botMap.get(task.agentId);
                const shortTitle = task.title.length > 26 ? `${task.title.slice(0, 25)}…` : task.title;
                const statusLabel = task.superseded ? "superseded" : task.status.replace("_", " ");
                return (
                  <g
                    key={task.id}
                    transform={`translate(${p.x}, ${p.y})`}
                    onClick={() => setSelectedTaskId(task.id)}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") setSelectedTaskId(task.id);
                    }}
                    aria-label={`${task.title} (${statusLabel})`}
                  >
                    {task.status === "running" && (
                      <rect
                        x="-4"
                        y="-4"
                        width={NODE_W + 8}
                        height={NODE_H + 8}
                        rx="16"
                        fill="none"
                        stroke="#ACBFFF"
                        strokeWidth="3"
                        className="dag-pulse"
                      />
                    )}
                    <rect
                      width={NODE_W}
                      height={NODE_H}
                      rx="13"
                      fill={c.fill}
                      stroke={isSel ? "#5269AC" : c.stroke}
                      strokeWidth={isSel ? 2.4 : 1.4}
                      opacity={task.superseded ? 0.72 : 1}
                    />
                    {/* Left status strip */}
                    <rect x="0" y="10" width="4.5" height={NODE_H - 20} rx="2.2" fill={c.bar} />
                    {/* Status label + duration */}
                    <text x="15" y="23" fontSize="10" fontWeight="700" fill={c.bar} letterSpacing="0.04em">
                      {statusLabel.toUpperCase()}
                    </text>
                    <text x={NODE_W - 12} y="23" fontSize="10" fill="#8A94A6" textAnchor="end">
                      {fmtMs(task.durationMs)}
                    </text>
                    {/* Title */}
                    <text
                      x="15"
                      y="46"
                      fontSize="12.5"
                      fontWeight="600"
                      fill={c.text}
                      textDecoration={task.superseded ? "line-through" : undefined}
                    >
                      {shortTitle}
                    </text>
                    {/* Specialist + capability */}
                    <circle cx="20" cy="69" r="5" fill={agent?.color ?? "#5269AC"} />
                    <text x="31" y="73" fontSize="11" fill="#697386">
                      {(agent?.name ?? task.agentId).slice(0, 18)}
                    </text>
                    <text x={NODE_W - 12} y="73" fontSize="10" fill="#8A94A6" textAnchor="end">
                      {task.capability}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Right Task Inspector Drawer */}
          <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl bg-raised shadow-card ring-1 ring-line">
            {selectedTask ? (
              <>
                <header className="border-b border-line px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge tone={statusTone(selectedTask.status)} dot>
                      {selectedTask.superseded ? "superseded" : selectedTask.status.replace("_", " ")}
                    </StatusBadge>
                    <span className="tnum font-mono text-[11px] text-faint">
                      retries {selectedTask.retries}/{selectedTask.maxRetries} · {fmtMs(selectedTask.durationMs)}
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-[14px] font-semibold text-ink">{selectedTask.title}</h3>
                  <p className="mt-0.5 text-[12px] text-mute">
                    {botMap.get(selectedTask.agentId)?.name ?? selectedTask.agentId} · <span className="capitalize">{selectedTask.capability}</span>
                    {selectedTask.checkpoint && ` · ${selectedTask.checkpoint}`}
                  </p>
                </header>

                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[12.5px]">
                  {selectedTask.status === "waiting_approval" && (
                    <div className="rounded-xl bg-warn-soft p-3 ring-1 ring-[#FDE68A]">
                      <p className="flex items-center gap-1.5 font-semibold text-warn">
                        <ShieldAlert size={14} /> Human approval required
                      </p>
                      <p className="mt-1 text-[11.5px] text-warn/90">
                        Synchronized with the Approval Centre ({selectedTask.approvalId ?? "pending"}). Rejecting executes 0 external writes.
                      </p>
                      <div className="mt-2.5 flex gap-2">
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => handleDecideTask(selectedTask.id, true)}>
                          Approve
                        </Button>
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => handleDecideTask(selectedTask.id, false)}>
                          Reject
                        </Button>
                      </div>
                    </div>
                  )}

                  {selectedTask.error && (
                    <div className="rounded-xl bg-danger-soft p-3 text-danger ring-1 ring-[#FECDD3]">
                      <p className="font-semibold">Error ({selectedTask.errorKind ?? "failure"})</p>
                      <p className="mt-0.5 text-[12px]">{selectedTask.error}</p>
                    </div>
                  )}

                  {/* Ambiguous external write reconciliation */}
                  {(selectedTask.externalActions ?? []).length > 0 && (
                    <div className="space-y-2 rounded-xl bg-app p-3 ring-1 ring-line">
                      <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Dispatched External Actions</p>
                      {selectedTask.externalActions!.map((ext) => (
                        <div key={ext.idempotencyKey} className="rounded-lg bg-raised p-2.5 ring-1 ring-line">
                          <div className="flex items-center justify-between gap-2">
                            <code className="font-mono text-[11px] font-semibold text-ink">{ext.tool}</code>
                            <StatusBadge tone={ext.status === "succeeded" ? "ok" : ext.status === "ambiguous" ? "warn" : "danger"}>
                              {ext.status}
                            </StatusBadge>
                          </div>
                          {ext.destination && <p className="mt-0.5 text-[11px] text-mute">{ext.destination}</p>}
                          {ext.note && <p className="mt-1 text-[11px] text-mute">{ext.note}</p>}
                          {ext.status === "ambiguous" && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                onClick={() => handleReconcile(selectedTask.id, ext.idempotencyKey, "confirmed_succeeded")}
                              >
                                Mark applied
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                onClick={() => handleReconcile(selectedTask.id, ext.idempotencyKey, "confirmed_not_applied")}
                              >
                                Mark not applied
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  <div>
                    <p className="mb-1 text-[11px] font-semibold tracking-wider text-mute uppercase">Task Prompt</p>
                    <p className="rounded-xl bg-app p-2.5 text-[12px] leading-relaxed text-ink ring-1 ring-line">{selectedTask.input}</p>
                  </div>

                  {selectedTask.output && (
                    <div>
                      <p className="mb-1 text-[11px] font-semibold tracking-wider text-mute uppercase">Output</p>
                      <div className="prose-chat max-h-72 overflow-y-auto rounded-xl bg-app p-3 text-[12.5px] ring-1 ring-line">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{selectedTask.output}</ReactMarkdown>
                      </div>
                    </div>
                  )}

                  <div>
                    <p className="mb-1 text-[11px] font-semibold tracking-wider text-mute uppercase">Event History</p>
                    <ul className="space-y-1">
                      {selectedTask.history.slice(-10).map((h, i) => (
                        <li key={i} className="flex items-start justify-between gap-2 rounded-lg bg-app px-2.5 py-1.5 text-[11px]">
                          <span className="font-medium text-ink">{h.type.replaceAll("_", " ")}</span>
                          <span className="min-w-0 flex-1 truncate text-right text-mute" title={h.detail}>
                            {h.detail ?? ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </>
            ) : (
              <p className="p-6 text-center text-[13px] text-mute">Select a node on the Execution Canvas to inspect details.</p>
            )}
          </aside>
        </div>
      )}

      {/* Accessible Table Fallback */}
      {viewMode === "table" && (
        <div className="min-h-0 flex-1 overflow-auto rounded-2xl bg-raised shadow-card ring-1 ring-line">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead className="sticky top-0 bg-[#F8F9FC] text-[11px] font-semibold tracking-wider text-mute uppercase">
              <tr className="border-b border-line">
                <th className="px-4 py-2.5">Task</th>
                <th className="px-3 py-2.5">Specialist</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Depends On</th>
                <th className="px-3 py-2.5">Duration</th>
                <th className="px-3 py-2.5">Retries</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tasks.map((t) => (
                <tr key={t.id} className={clsx("hover:bg-hover/60", t.superseded && "opacity-60")}>
                  <td className="px-4 py-2.5 font-medium text-ink">
                    <button
                      className="text-left hover:text-accent cursor-pointer"
                      onClick={() => {
                        setSelectedTaskId(t.id);
                        setViewMode("dag");
                      }}
                    >
                      {t.title}
                    </button>
                    {t.checkpoint && <p className="text-[11px] text-faint">{t.checkpoint}</p>}
                  </td>
                  <td className="px-3 py-2.5 text-mute">{botMap.get(t.agentId)?.name ?? t.agentId}</td>
                  <td className="px-3 py-2.5">
                    <StatusBadge tone={statusTone(t.status)} dot>
                      {t.superseded ? "superseded" : t.status.replace("_", " ")}
                    </StatusBadge>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-faint">
                    {t.dependsOn.length ? t.dependsOn.join(", ") : "root"}
                  </td>
                  <td className="tnum px-3 py-2.5 text-mute">{fmtMs(t.durationMs)}</td>
                  <td className="tnum px-3 py-2.5 text-mute">
                    {t.retries}/{t.maxRetries}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {t.status === "waiting_approval" && (
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="primary" onClick={() => handleDecideTask(t.id, true)}>
                          Approve
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => handleDecideTask(t.id, false)}>
                          Reject
                        </Button>
                      </div>
                    )}
                    {t.status === "running" && (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-accent">
                        <Loader2 size={12} className="animate-spin" /> Running
                      </span>
                    )}
                    {t.status === "succeeded" && <CheckCircle2 size={15} className="ml-auto text-ok" />}
                    {(t.status === "failed" || t.status === "timed_out") && <XCircle size={15} className="ml-auto text-danger" />}
                    {t.status === "pending" && <Clock size={14} className="ml-auto text-faint" />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Final Consolidated Deliverable View */}
      {viewMode === "deliverable" && (
        <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl bg-raised p-6 shadow-card ring-1 ring-line">
          {run.deliverable ? (
            <div className="prose-chat mx-auto max-w-3xl text-[14px]">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{run.deliverable}</ReactMarkdown>
            </div>
          ) : (
            <p className="py-12 text-center text-[13.5px] text-mute">
              {isActive ? "Run is still executing — deliverable will assemble once terminal states settle." : "No deliverable text captured for this run."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
