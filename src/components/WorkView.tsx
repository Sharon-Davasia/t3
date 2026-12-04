"use client";

// The work dashboard (PRD §7): everything the person oversees, in plain
// language — Tasks (runs and their plans), Approvals, Memory, Team (agent
// factory), Skills, Schedules, Integrations and the Audit log.
import clsx from "clsx";
import { useCallback, useEffect, useState } from "react";
import { api, type SkillInfo } from "@/lib/client/api";
import type { IntegrationStatus, PendingApproval, ProviderStatus, RunRecord, ScheduleRecord, TaskRecord } from "@/lib/shared/types";
import { Button, Field, inputClass, Tabs } from "./ui";
import { useApp } from "./OpenCrewBotApp";

type WorkTab = "tasks" | "approvals" | "memory" | "team" | "skills" | "schedules" | "integrations" | "models" | "audit";

const TABS: { value: WorkTab; label: string }[] = [
  { value: "tasks", label: "Tasks" },
  { value: "approvals", label: "Approvals" },
  { value: "memory", label: "Memory" },
  { value: "team", label: "Team" },
  { value: "skills", label: "Skills" },
  { value: "schedules", label: "Schedules" },
  { value: "integrations", label: "Integrations" },
  { value: "models", label: "Models & cost" },
  { value: "audit", label: "Audit log" },
];

function when(iso?: string): string {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
}

const STATUS_COLOR: Record<string, string> = {
  done: "text-ok",
  succeeded: "text-ok",
  running: "text-[#8db4ff]",
  planning: "text-[#8db4ff]",
  pending: "text-mute",
  waiting_approval: "text-warn",
  failed: "text-danger",
  timed_out: "text-danger",
  cancelled: "text-faint",
};

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={clsx("rounded-2xl bg-raised p-4 ring-1 ring-line", className)}>{children}</div>;
}

function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <h3 className="text-[13px] font-medium uppercase tracking-wide text-mute">{children}</h3>
      {right}
    </div>
  );
}

// ── Tasks: runs, their plans and their tasks ────────────────────────────

function TasksPage() {
  const { toast } = useApp();
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [detail, setDetail] = useState<{ run: RunRecord; tasks: TaskRecord[] } | null>(null);
  const [instruction, setInstruction] = useState("");
  const [interrupt, setInterrupt] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRuns((await api.runs()).runs);
      setDetail(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load runs.");
    }
  }, [toast]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      setDetail(await api.run(id));
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load the run.");
    }
  }, [toast]);

  // Initial fetch once; the poll then refreshes the list or the open detail.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (detail) void loadDetail(detail.run.id);
      else void load();
    }, 3000);
    return () => clearInterval(timer);
  }, [load, loadDetail, detail]);

  const start = async () => {
    if (!instruction.trim()) return;
    setBusy(true);
    try {
      const { run } = await api.startRun(instruction);
      setInstruction("");
      toast("The team is on it — the plan is on its way.");
      void loadDetail(run.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't start the run.");
    } finally {
      setBusy(false);
    }
  };

  const sendInterrupt = async () => {
    if (!detail || !interrupt.trim()) return;
    try {
      await api.interruptRun(detail.run.id, interrupt);
      setInterrupt("");
      toast("New instruction received — the plan will adjust.");
      void loadDetail(detail.run.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't interrupt the run.");
    }
  };

  const cancel = async (runId: string) => {
    try {
      await api.cancelRun(runId);
      toast("Stopped.");
      void loadDetail(runId);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't stop the run.");
    }
  };

  return (
    <div className="space-y-5">
      <Card>
        <Field label="Give the team one instruction">
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={2}
            placeholder="e.g. Research the test-prep market, analyse our sales sheet, and draft a campaign"
            className={inputClass}
          />
        </Field>
        <div className="mt-3 flex justify-end">
          <Button variant="primary" onClick={start} disabled={busy || !instruction.trim()}>
            {busy ? "Planning…" : "Start a run"}
          </Button>
        </div>
      </Card>

      {!detail && (
        <div className="space-y-2">
          <SectionTitle>Runs</SectionTitle>
          {runs.length === 0 && <p className="px-1 text-[13.5px] text-mute">No runs yet. Give the team an instruction above.</p>}
          {runs.map((run) => (
            <button key={run.id} onClick={() => void loadDetail(run.id)} className="block w-full text-left">
              <Card className="hover:bg-raised-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 flex-1 truncate text-[14.5px] text-ink">{run.title}</span>
                  <span className={clsx("shrink-0 text-[12.5px] font-medium", STATUS_COLOR[run.status])}>{run.status}</span>
                </div>
                <div className="mt-1 text-[12.5px] text-faint">
                  {when(run.createdAt)} {run.scheduleId && `· schedule ${run.scheduleId}`} {run.error && `· ${run.error.slice(0, 80)}`}
                </div>
              </Card>
            </button>
          ))}
        </div>
      )}

      {detail && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <Button size="sm" onClick={() => void load()}>
              ← All runs
            </Button>
            {!["done", "failed", "cancelled"].includes(detail.run.status) && (
              <Button size="sm" variant="danger" onClick={() => void cancel(detail.run.id)}>
                Stop this run
              </Button>
            )}
          </div>
          <Card>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[15px] font-medium text-ink">{detail.run.title}</span>
              <span className={clsx("text-[12.5px] font-medium", STATUS_COLOR[detail.run.status])}>{detail.run.status}</span>
            </div>
            {detail.run.error && <p className="mt-1 text-[12.5px] text-danger">{detail.run.error}</p>}
            {detail.run.deliverable && (
              <div className="mt-3 rounded-xl bg-raised-2 p-3">
                <p className="mb-1 text-[12px] font-medium uppercase tracking-wide text-mute">Deliverable</p>
                <p className="whitespace-pre-wrap text-[13.5px] text-ink">{detail.run.deliverable}</p>
              </div>
            )}
          </Card>

          <SectionTitle>Plan and tasks</SectionTitle>
          <div className="space-y-2">
            {detail.tasks.map((task) => (
              <Card key={task.id}>
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 flex-1 text-[14px] text-ink">
                    {task.title} <span className="text-faint">· {task.capability}</span>
                  </span>
                  <span className={clsx("shrink-0 text-[12.5px] font-medium", STATUS_COLOR[task.status])}>
                    {task.status}
                    {task.retries > 0 && ` (${task.retries} retries)`}
                  </span>
                </div>
                {task.status === "waiting_approval" && (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => void api.decideTask(task.id, true).then(() => loadDetail(detail.run.id))}>
                      Approve
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void api.decideTask(task.id, false).then(() => loadDetail(detail.run.id))}>
                      Reject
                    </Button>
                  </div>
                )}
                {task.output && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-[12.5px] text-mute">{task.output}</p>}
                {task.error && <p className="mt-2 text-[12.5px] text-danger">{task.error}</p>}
              </Card>
            ))}
          </div>

          {!["done", "failed", "cancelled"].includes(detail.run.status) && (
            <Card>
              <Field label="Interrupt with a new instruction" hint="Finished work stays; the remaining plan adjusts.">
                <input value={interrupt} onChange={(e) => setInterrupt(e.target.value)} placeholder="e.g. Focus only on pricing" className={inputClass} />
              </Field>
              <div className="mt-3 flex justify-end">
                <Button variant="primary" onClick={sendInterrupt} disabled={!interrupt.trim()}>
                  Send interruption
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

// ── Approvals ───────────────────────────────────────────────────────────

function ApprovalsPage() {
  const { toast } = useApp();
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems((await api.approvals(showAll ? undefined : "pending")).approvals);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load approvals.");
    }
  }, [toast, showAll]);

  useEffect(() => {
     
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load]);

  const decide = async (id: string, approved: boolean) => {
    try {
      await api.resolveApproval(id, approved, approved ? undefined : "Rejected from the Approval Centre");
      toast(approved ? "Approved — the action may run." : "Rejected — the action will not run.");
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't record the decision.");
    }
  };

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-[13px] text-mute">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        Show decided too
      </label>
      {items.length === 0 && <p className="text-[13.5px] text-mute">Nothing waiting on you.</p>}
      {items.map((a) => (
        <Card key={a.id}>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{a.preview}</span>
            <span className={clsx("shrink-0 text-[12px] font-medium", a.status === "pending" ? "text-warn" : a.status === "approved" ? "text-ok" : "text-danger")}>
              {a.status}
            </span>
          </div>
          <p className="mt-1 text-[12px] text-faint">
            {a.tool} · {a.level.replace("_", " ")} · {when(a.requestedAt)} {a.botName && `· ${a.botName}`}
          </p>
          {a.argsPreview && <p className="mt-1 truncate text-[12px] text-mute">{a.argsPreview}</p>}
          {a.status === "pending" && (
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void decide(a.id, true)}>
                Approve once
              </Button>
              <Button size="sm" variant="danger" onClick={() => void decide(a.id, false)}>
                Reject
              </Button>
            </div>
          )}
          {a.status !== "pending" && <p className="mt-1 text-[12px] text-mute">{a.decidedBy}: {a.reason ?? a.status}</p>}
        </Card>
      ))}
    </div>
  );
}

// ── Memory ──────────────────────────────────────────────────────────────

function MemoryPage() {
  const { toast } = useApp();
  const [files, setFiles] = useState<Array<{ scope: string; path: string; content: string }>>([]);
  const [active, setActive] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api.sharedMemory();
      setFiles(data.files);
      const current = data.files.find((f) => f.scope === active) ?? data.files[0];
      if (current && !dirty) {
        setActive(current.scope);
        setDraft(current.content);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load memory.");
    }
  }, [toast, active, dirty]);

  useEffect(() => {
     
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const save = async () => {
    try {
      await api.saveSharedMemory(active, draft);
      setDirty(false);
      toast("Saved — the next run reads this file fresh.");
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't save.");
    }
  };

  return (
    <div className="space-y-4">
      <Tabs
        value={active}
        onChange={(v) => {
          setActive(v);
          setDraft(files.find((f) => f.scope === v)?.content ?? "");
          setDirty(false);
        }}
        tabs={files.map((f) => ({ value: f.scope, label: f.scope.replace("-", " ") }))}
      />
      <Field label={files.find((f) => f.scope === active)?.path ?? ""} hint="Plain Markdown. Entries carry provenance: what, when, why, source. Edits apply on the next run — files are never cached.">
        <textarea value={draft} onChange={(e) => { setDraft(e.target.value); setDirty(true); }} rows={16} className={clsx(inputClass, "font-mono text-[13px]")} />
      </Field>
      <div className="flex justify-end">
        <Button variant="primary" onClick={save} disabled={!dirty}>
          Save
        </Button>
      </div>
    </div>
  );
}

// ── Team: create agents from natural language ───────────────────────────

function TeamPage() {
  const { toast, refresh } = useApp();
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [bots, setBots] = useState<Array<{ id: string; name: string; handle: string; title: string; agentSpecPath?: string }>>([]);

  const load = useCallback(async () => {
    try {
      setBots((await api.agents()).bots);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load the team.");
    }
  }, [toast]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const { bot } = await api.createAgentFromDescription(description);
      setDescription("");
      toast(`${bot.name} joined the team (spec: agents/${bot.agentSpecPath}).`);
      void refresh();
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't create the agent.");
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => {
    try {
      const result = await api.reloadAgents();
      toast(`Reloaded: ${result.loaded.length} new, ${result.updated.length} updated.`);
      void refresh();
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't reload specs.");
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <Field label="Describe a new teammate in one line" hint="A spec file lands in /agents and the agent joins immediately — no restart.">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder="e.g. A social media analyst who tracks engagement metrics and reports weekly summaries"
            className={inputClass}
          />
        </Field>
        <div className="mt-3 flex items-center justify-between">
          <Button size="sm" onClick={reload}>
            Reload spec files
          </Button>
          <Button variant="primary" onClick={create} disabled={busy || !description.trim()}>
            {busy ? "Creating…" : "Create agent"}
          </Button>
        </div>
      </Card>
      <SectionTitle>The team ({bots.length})</SectionTitle>
      <div className="space-y-2">
        {bots.map((b) => (
          <Card key={b.id}>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 flex-1 text-[14px] text-ink">
                {b.name} <span className="text-faint">· @{b.handle}</span>
              </span>
              {b.agentSpecPath && <span className="shrink-0 text-[11.5px] text-faint">agents/{b.agentSpecPath}</span>}
            </div>
            {b.title && <p className="mt-1 text-[12.5px] text-mute">{b.title}</p>}
          </Card>
        ))}
      </div>
    </div>
  );
}

// ── Skills ──────────────────────────────────────────────────────────────

function SkillsPage() {
  const { toast } = useApp();
  const [skills, setSkills] = useState<SkillInfo[]>([]);

  useEffect(() => {
    api
      .skills()
      .then((d) => setSkills(d.skills))
      .catch((error) => toast(error instanceof Error ? error.message : "Couldn't load skills."));
  }, [toast]);

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-mute">
        {skills.length} skills in <code>/skills/&lt;name&gt;/SKILL.md</code>. Agents pick the ones a task needs — each folder is one skill, no code required.
      </p>
      {skills.map((s) => (
        <Card key={s.name}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[14px] font-medium text-ink">{s.name}</span>
            {s.requiredTools.length > 0 && <span className="shrink-0 text-[11.5px] text-faint">tools: {s.requiredTools.join(", ")}</span>}
          </div>
          <p className="mt-1 text-[13px] text-mute">{s.description}</p>
          <p className="mt-1 text-[12px] text-faint">When to use: {s.whenToUse}</p>
        </Card>
      ))}
    </div>
  );
}

// ── Schedules ───────────────────────────────────────────────────────────

function describeRecurrence(r: ScheduleRecord["recurrence"]): string {
  if (r.kind === "interval") return `every ${r.everyMinutes} min`;
  if (r.kind === "daily") return `daily at ${r.atTime}`;
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return `weekly on ${days[r.weekday]} at ${r.atTime}`;
}

function SchedulesPage() {
  const { toast } = useApp();
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; instruction: string; recurrence: ScheduleRecord["recurrence"] }>>([]);

  const load = useCallback(async () => {
    try {
      const data = await api.schedules();
      setSchedules(data.schedules);
      setTemplates(data.templates);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load schedules.");
    }
  }, [toast]);

  useEffect(() => {
     
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const toggle = async (s: ScheduleRecord) => {
    try {
      await api.updateSchedule(s.id, { enabled: !s.enabled });
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't update the schedule.");
    }
  };

  const runNow = async (s: ScheduleRecord) => {
    try {
      const { runId } = await api.runScheduleNow(s.id);
      toast(`Started run ${runId}.`);
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't start the run.");
    }
  };

  const remove = async (s: ScheduleRecord) => {
    try {
      await api.deleteSchedule(s.id);
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't delete.");
    }
  };

  const addTemplate = async (t: (typeof templates)[number]) => {
    try {
      await api.createSchedule({ name: t.name, instruction: t.instruction, recurrence: t.recurrence });
      toast(`${t.name} added (paused — switch it on when ready).`);
      void load();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't add the template.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <SectionTitle>Your schedules</SectionTitle>
        {schedules.length === 0 && <p className="text-[13.5px] text-mute">Nothing scheduled yet.</p>}
        {schedules.map((s) => (
          <Card key={s.id}>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 flex-1 text-[14px] text-ink">{s.name}</span>
              <span className={clsx("shrink-0 text-[12px] font-medium", s.enabled ? "text-ok" : "text-faint")}>{s.enabled ? "on" : "paused"}</span>
            </div>
            <p className="mt-1 text-[12.5px] text-mute">
              {describeRecurrence(s.recurrence)} · next: {when(s.nextRunAt)}
              {s.lastRunAt && ` · last: ${when(s.lastRunAt)}`}
            </p>
            {s.lastStatus && (
              <p className={clsx("mt-1 text-[12px]", s.lastStatus === "failed" ? "text-danger" : "text-ok")}>
                last run: {s.lastStatus}
                {s.lastError && ` — ${s.lastError.slice(0, 120)}`}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <Button size="sm" onClick={() => void toggle(s)}>{s.enabled ? "Pause" : "Resume"}</Button>
              <Button size="sm" variant="primary" onClick={() => void runNow(s)}>
                Run now
              </Button>
              <Button size="sm" variant="danger" onClick={() => void remove(s)}>
                Delete
              </Button>
            </div>
          </Card>
        ))}
      </div>
      <div className="space-y-2">
        <SectionTitle>Templates</SectionTitle>
        {templates.map((t) => (
          <Card key={t.id}>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <span className="text-[14px] text-ink">{t.name}</span>
                <p className="mt-0.5 text-[12px] text-faint">{describeRecurrence(t.recurrence)}</p>
              </div>
              <Button size="sm" onClick={() => void addTemplate(t)}>
                Add
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

// ── Integrations ────────────────────────────────────────────────────────

const STATUS_BADGE: Record<string, string> = {
  LIVE: "bg-[rgb(31_157_107/0.15)] text-ok",
  NOT_CONFIGURED: "bg-raised-2 text-mute",
  MOCK: "bg-[rgb(245_158_11/0.15)] text-warn",
};

function IntegrationsPage() {
  const { toast } = useApp();
  const [items, setItems] = useState<IntegrationStatus[]>([]);
  const [mcpServers, setMcpServers] = useState<Array<{ id: string; name: string; url: string; hasToken: boolean }>>([]);

  useEffect(() => {
    api
      .integrations()
      .then((d) => {
        setItems(d.integrations);
        setMcpServers(d.mcpServers);
      })
      .catch((error) => toast(error instanceof Error ? error.message : "Couldn't load integrations."));
  }, [toast]);

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-mute">
        Every integration is labelled honestly: <strong>LIVE</strong> means real API calls with a configured token, NOT_CONFIGURED means the code is real but
        no token is set, MOCK means scripted output.
      </p>
      {items.map((i) => (
        <Card key={i.id}>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 text-[14px] font-medium text-ink">{i.label}</span>
            <span className={clsx("shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-semibold", STATUS_BADGE[i.status])}>{i.status}</span>
          </div>
          <p className="mt-1 text-[12.5px] text-mute">{i.abilities.join(" · ")}</p>
          {i.envKeys.length > 0 && <p className="mt-1 text-[12px] text-faint">needs: {i.envKeys.join(", ")}</p>}
        </Card>
      ))}
      {mcpServers.length > 0 && (
        <div className="space-y-2">
          <SectionTitle>Connected MCP servers</SectionTitle>
          {mcpServers.map((s) => (
            <Card key={s.id}>
              <span className="text-[14px] text-ink">{s.name}</span>
              <p className="mt-1 text-[12px] text-faint">{s.url}</p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Audit log ───────────────────────────────────────────────────────────

function AuditPage() {
  const { toast } = useApp();
  const [entries, setEntries] = useState<Array<{ at: string; actor: string; action: string; target?: string; decision: string; decidedBy: string; result: string }>>([]);

  const load = useCallback(async () => {
    try {
      setEntries((await api.audit(150)).entries);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't load the audit log.");
    }
  }, [toast]);

  useEffect(() => {
     
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch resolves after await
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div className="space-y-2">
      <p className="text-[13px] text-mute">Append-only record of every sensitive action and decision. Newest first.</p>
      {entries.length === 0 && <p className="text-[13.5px] text-mute">Nothing logged yet.</p>}
      {entries.map((e, i) => (
        <Card key={i} className="py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink">
              {e.action} {e.target && <span className="text-faint">— {e.target.slice(0, 80)}</span>}
            </span>
            <span className={clsx("shrink-0 text-[12px] font-medium", e.decision === "rejected" ? "text-danger" : e.decision === "approved" ? "text-ok" : "text-mute")}>
              {e.decision}
            </span>
          </div>
          <p className="mt-1 text-[12px] text-faint">
            {when(e.at)} · {e.actor} · decided by {e.decidedBy} · {e.result}
          </p>
        </Card>
      ))}
    </div>
  );
}


// ── Models & cost ───────────────────────────────────────────────────────

function ModelsPage() {
  const { toast, state } = useApp();
  const [usage, setUsage] = useState<{ inputTokens: number; outputTokens: number; costUsd: number; byProvider: Array<{ provider: string; inputTokens: number; outputTokens: number; costUsd: number }>; byBot: Array<{ botId: string; inputTokens: number; outputTokens: number; costUsd: number }> } | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);

  useEffect(() => {
    api.usage().then(setUsage).catch((e) => toast(e instanceof Error ? e.message : "Couldn't load usage."));
    api.models().then((d) => setProviders(d.providers ?? [])).catch(() => {});
  }, [toast]);

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-mute">
        {state.status?.mock ? "Mock mode: replies use the scripted model, so no real cost accrues. Add a model key in .env for live models." : "Live models configured. Cost is tracked per message, bot, provider and run."}
      </p>
      {usage && (
        <Card>
          <SectionTitle>Tokens and cost so far</SectionTitle>
          <p className="mt-2 text-[14px] text-ink">
            {usage.inputTokens.toLocaleString()} in · {usage.outputTokens.toLocaleString()} out · ${usage.costUsd.toFixed(4)}
          </p>
          {usage.byProvider.length > 0 && (
            <ul className="mt-2 space-y-1 text-[12.5px] text-mute">
              {usage.byProvider.map((p) => (
                <li key={p.provider}>
                  {p.provider}: {p.inputTokens.toLocaleString()} in / {p.outputTokens.toLocaleString()} out — ${p.costUsd.toFixed(4)}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <SectionTitle>Model providers</SectionTitle>
      {providers.map((p) => (
        <Card key={p.id} className="py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 text-[14px] text-ink">{p.label}</span>
            <span className={clsx("shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-semibold", p.configured ? "bg-[rgb(31_157_107/0.15)] text-ok" : "bg-raised-2 text-mute")}>
              {p.kind === "mock" ? "MOCK" : p.configured ? "CONFIGURED" : "NOT SET"}
            </span>
          </div>
          {p.envKeys.length > 0 && <p className="mt-1 text-[12px] text-faint">env: {p.envKeys.join(", ")}</p>}
        </Card>
      ))}
      <p className="text-[13px] text-mute">Every bot model (and fallback chain) is set in its Details panel in chat; per-message token and cost are shown under each reply.</p>
    </div>
  );
}

// ── the page shell ──────────────────────────────────────────────────────

export function WorkView() {
  const [tab, setTab] = useState<WorkTab>("tasks");
  return (
    <div className="flex h-full w-full flex-col">
      <header className="flex h-16 shrink-0 items-center justify-center border-b border-line px-4">
        <Tabs value={tab} onChange={setTab} tabs={TABS} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[720px]">
          {tab === "tasks" && <TasksPage />}
          {tab === "approvals" && <ApprovalsPage />}
          {tab === "memory" && <MemoryPage />}
          {tab === "team" && <TeamPage />}
          {tab === "skills" && <SkillsPage />}
          {tab === "schedules" && <SchedulesPage />}
          {tab === "integrations" && <IntegrationsPage />}
          {tab === "audit" && <AuditPage />}
        </div>
      </div>
    </div>
  );
}
