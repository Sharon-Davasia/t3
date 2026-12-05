"use client";

import clsx from "clsx";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cpu,
  Download,
  FileSearch,
  FolderGit2,
  Loader2,
  Plug,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type AnalyzeApiResult, type ProviderPreflight, type RoomMemoryMeta, type SkillInfo, type UsageSummaryClient } from "@/lib/client/api";
import { formatCost, formatTokens } from "@/lib/client/format";
import type {
  IntegrationStatus,
  McpServer,
  MemoryFileRecord,
  ModelOption,
  ProviderStatus,
  ToolMetadata,
} from "@/lib/shared/types";
import { useApp } from "./OpenCrewBotApp";
import { Button, Field, StatusBadge, inputClass, type BadgeTone } from "./ui";

function integrationTone(state: IntegrationStatus["verificationState"]): BadgeTone {
  switch (state) {
    case "connected_verified":
      return "ok";
    case "configured_unverified":
    case "rate_limited":
    case "simulated":
      return "warn";
    case "auth_failed":
    case "unavailable":
      return "danger";
    default:
      return "neutral";
  }
}

function integrationLabel(state: IntegrationStatus["verificationState"]): string {
  switch (state) {
    case "connected_verified":
      return "Verified Live";
    case "configured_unverified":
      return "Configured (unverified)";
    case "auth_failed":
      return "Auth failed";
    case "rate_limited":
      return "Rate limited";
    case "unavailable":
      return "Unavailable";
    case "simulated":
      return "Simulated / mock";
    default:
      return "Not configured";
  }
}

// ── 1. Integrations & MCP Manager ───────────────────────────────────────

export function IntegrationsMcpTab() {
  const { state, toast } = useApp();
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [verifying, setVerifying] = useState<string | null>(null);

  // GitHub repo inspector
  const [ghOwner, setGhOwner] = useState("Studio1-OSS");
  const [ghRepo, setGhRepo] = useState("OpenCrewBot");
  const [ghResult, setGhResult] = useState<string | null>(null);
  const [ghBusy, setGhBusy] = useState(false);

  // Notion read / approval-gated append tester
  const [notionPageId, setNotionPageId] = useState("");
  const [notionText, setNotionText] = useState("");
  const [notionResult, setNotionResult] = useState<string | null>(null);
  const [notionBusy, setNotionBusy] = useState(false);

  // Add MCP server (HTTP or bounded stdio)
  const [mcpTransport, setMcpTransport] = useState<"http" | "stdio">("http");
  const [mcpName, setMcpName] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpToken, setMcpToken] = useState("");
  const [mcpDir, setMcpDir] = useState("");
  const [mcpBusy, setMcpBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api.integrations();
      setIntegrations(d.integrations);
      setMcpServers(d.mcpServers);
      setRoots(d.permittedMcpRoots ?? []);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load integrations.");
    }
  }, [toast]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.integrationsVersion]);

  const handleVerify = async (id: string) => {
    setVerifying(id);
    try {
      const res = await api.verifyIntegration(id);
      setIntegrations(res.integrations);
      toast(`${res.status.label}: ${integrationLabel(res.status.verificationState)}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Verification failed.");
    } finally {
      setVerifying(null);
    }
  };

  const handleGhInspect = async () => {
    setGhBusy(true);
    setGhResult(null);
    try {
      const res = await api.githubInspect(ghOwner.trim(), ghRepo.trim());
      setGhResult(JSON.stringify(res, null, 2));
    } catch (e) {
      setGhResult(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGhBusy(false);
    }
  };

  const handleNotion = async (action: "read" | "append") => {
    setNotionBusy(true);
    setNotionResult(null);
    try {
      const res =
        action === "read"
          ? await api.notionRead(notionPageId.trim())
          : await api.notionAppend(notionPageId.trim(), notionText.trim(), 20_000);
      setNotionResult(JSON.stringify(res, null, 2));
      if (action === "append" && res.blocked) {
        toast(`Notion write blocked: ${res.reason}`);
      }
    } catch (e) {
      setNotionResult(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setNotionBusy(false);
    }
  };

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim()) return;
    setMcpBusy(true);
    try {
      if (mcpTransport === "http") {
        await api.addMcpServer({ name: mcpName.trim(), transport: "http", url: mcpUrl.trim(), token: mcpToken.trim() || undefined });
      } else {
        await api.addMcpServer({
          name: mcpName.trim(),
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", mcpDir.trim()],
          authorizeStdio: true,
        });
      }
      setMcpName("");
      setMcpUrl("");
      setMcpToken("");
      setMcpDir("");
      toast("MCP server added. Click Test to verify connectivity.");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add MCP server.");
    } finally {
      setMcpBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Honest state notice */}
      <div className="flex items-start gap-2.5 rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
        <Plug size={18} className="mt-0.5 shrink-0 text-accent" />
        <div className="text-[12.5px] leading-relaxed text-mute">
          <strong className="text-ink">Honest 7-State Verification Lifecycle:</strong> Setting an environment token alone yields{" "}
          <span className="font-medium text-warn">Configured (unverified)</span> — never <em>Verified Live</em>. Click <strong>Verify</strong> to run a real
          read-only probe with a persisted UTC timestamp. Generic web search is excluded from the three required integrations (GitHub, Notion, MCP).
        </div>
      </div>

      {/* Status grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {integrations.map((item) => (
          <article key={item.id} className="flex flex-col rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-semibold text-ink">{item.label}</h3>
                {item.envKeys.length > 0 && (
                  <p className="mt-0.5 font-mono text-[10.5px] text-faint">{item.envKeys.join(" · ")}</p>
                )}
              </div>
              <StatusBadge tone={integrationTone(item.verificationState)} dot>
                {integrationLabel(item.verificationState)}
              </StatusBadge>
            </div>
            <p className="mt-2.5 text-[12px] leading-relaxed text-mute">{item.detail}</p>
            <ul className="mt-3 space-y-1 text-[11.5px] text-mute">
              {item.abilities.map((ab) => (
                <li key={ab} className="flex items-start gap-1.5">
                  <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-accent" />
                  <span>{ab}</span>
                </li>
              ))}
            </ul>
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-3 mt-4 text-[11px] text-faint">
              <span className="truncate">
                {item.lastVerifiedAt ? `Verified ${new Date(item.lastVerifiedAt).toLocaleString()}` : "Not verified yet"}
              </span>
              {item.id !== "gmail" && (
                <Button size="sm" variant="secondary" disabled={verifying === item.id} onClick={() => handleVerify(item.id)}>
                  {verifying === item.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  Verify
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>

      {/* Interactive GitHub + Notion testers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
          <div className="flex items-center gap-2">
            <FolderGit2 size={17} className="text-accent" />
            <h3 className="text-[14.5px] font-semibold text-ink">GitHub Repository Inspector (Read-Only)</h3>
          </div>
          <p className="mt-1 text-[12px] text-mute">Audited read via <code>executeAuthorized(&quot;github_get_repo&quot;)</code> — fetches live metadata, root files &amp; open issues.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <input value={ghOwner} onChange={(e) => setGhOwner(e.target.value)} placeholder="owner" className={inputClass} />
            <input value={ghRepo} onChange={(e) => setGhRepo(e.target.value)} placeholder="repo" className={inputClass} />
          </div>
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="primary" disabled={ghBusy || !ghOwner || !ghRepo} onClick={handleGhInspect}>
              {ghBusy ? <Loader2 size={12} className="animate-spin" /> : <FolderGit2 size={12} />} Inspect repo
            </Button>
          </div>
          {ghResult && (
            <pre className="mt-3 max-h-56 overflow-auto rounded-xl bg-side p-3 font-mono text-[11px] text-side-ink">{ghResult}</pre>
          )}
        </section>

        <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
          <div className="flex items-center gap-2">
            <ShieldCheck size={17} className="text-accent" />
            <h3 className="text-[14.5px] font-semibold text-ink">Notion Read &amp; Approval-Gated Write</h3>
          </div>
          <p className="mt-1 text-[12px] text-mute">
            Appending a block parks in the <strong>Approval Centre</strong> bound to exact <code>argsHash</code>. Rejecting executes <strong>0 mutations</strong>.
          </p>
          <div className="mt-3 space-y-2">
            <input
              value={notionPageId}
              onChange={(e) => setNotionPageId(e.target.value)}
              placeholder="Disposable Notion page ID (or leave blank for NOTION_PAGE_ID)"
              className={inputClass}
            />
            <input
              value={notionText}
              onChange={(e) => setNotionText(e.target.value)}
              placeholder="Test note text for approval-gated append…"
              className={inputClass}
            />
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="secondary" disabled={notionBusy} onClick={() => handleNotion("read")}>
              Read page
            </Button>
            <Button size="sm" variant="primary" disabled={notionBusy || !notionText.trim()} onClick={() => handleNotion("append")}>
              {notionBusy ? <Loader2 size={12} className="animate-spin" /> : <ShieldAlert size={12} />} Request append
            </Button>
          </div>
          {notionResult && (
            <pre className="mt-3 max-h-56 overflow-auto rounded-xl bg-side p-3 font-mono text-[11px] text-side-ink">{notionResult}</pre>
          )}
        </section>
      </div>

      {/* MCP Server Manager */}
      <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server size={17} className="text-accent" />
            <h3 className="text-[14.5px] font-semibold text-ink">MCP Servers (Streamable HTTP &amp; Bounded Local stdio)</h3>
          </div>
          <span className="text-[11.5px] text-faint">
            Permitted stdio roots: <code className="rounded bg-raised-2 px-1.5 py-0.5 font-mono text-[10.5px]">{roots.join(", ") || "disabled (set NEXORA_ALLOW_STDIO_MCP=true)"}</code>
          </span>
        </div>

        {mcpServers.length > 0 && (
          <ul className="mt-3 divide-y divide-line rounded-xl bg-app ring-1 ring-line">
            {mcpServers.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-ink">{s.name}</span>
                    <StatusBadge tone="accent">{s.transport ?? "http"}</StatusBadge>
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-mute">
                    {s.transport === "stdio" && s.allowedDirs?.length
                      ? `${s.url} (roots: ${s.allowedDirs.join(", ")})`
                      : s.url}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      try {
                        const r = await api.testMcpServer(s.id);
                        toast(`${s.name}: connected (${r.tools} tool${r.tools === 1 ? "" : "s"} discovered).`);
                        await load();
                      } catch (e) {
                        toast(e instanceof Error ? e.message : "MCP test failed.");
                      }
                    }}
                  >
                    Test
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      await api.removeMcpServer(s.id);
                      await load();
                    }}
                  >
                    <Trash2 size={12} />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={handleAddMcp} className="mt-4 grid grid-cols-1 gap-3 rounded-xl bg-app p-4 ring-1 ring-line md:grid-cols-4">
          <div className="flex gap-1.5 md:col-span-4">
            <Button type="button" size="sm" variant={mcpTransport === "http" ? "primary" : "secondary"} onClick={() => setMcpTransport("http")}>
              HTTPS MCP endpoint
            </Button>
            <Button type="button" size="sm" variant={mcpTransport === "stdio" ? "primary" : "secondary"} onClick={() => setMcpTransport("stdio")}>
              Bounded local stdio filesystem
            </Button>
          </div>
          <input value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="Server name (e.g. Workspace FS)" className={inputClass} />
          {mcpTransport === "http" ? (
            <>
              <input value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="https://mcp.example.com/sse" className={clsx(inputClass, "md:col-span-2")} />
              <input value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} placeholder="Bearer token (optional)" type="password" className={inputClass} />
            </>
          ) : (
            <input
              value={mcpDir}
              onChange={(e) => setMcpDir(e.target.value)}
              placeholder="Permitted folder inside workspace (e.g. ./data/uploads)"
              className={clsx(inputClass, "md:col-span-2")}
            />
          )}
          <div className="flex items-center justify-end md:col-span-4">
            <Button size="sm" variant="primary" type="submit" disabled={mcpBusy || !mcpName.trim()}>
              {mcpBusy ? <Loader2 size={12} className="animate-spin" /> : <Server size={12} />} Register MCP server
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

// ── 2. Skills & Deterministic Data Lab ──────────────────────────────────

export function SkillsDataLabTab() {
  const { toast } = useApp();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState("");
  const [metric, setMetric] = useState("sum");
  const [column, setColumn] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const [chart, setChart] = useState("bar");
  const [analysis, setAnalysis] = useState<AnalyzeApiResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [sk, up] = await Promise.all([api.skills(), api.uploads()]);
    setSkills(sk.skills);
    setFiles(up.files);
    if (!selectedFile && up.files.length) setSelectedFile(up.files[0]);
  }, [selectedFile]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const isXlsx = f.name.toLowerCase().endsWith(".xlsx");
      if (isXlsx) {
        const buf = await f.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        bytes.forEach((b) => (bin += String.fromCharCode(b)));
        await api.uploadFile(f.name, btoa(bin), "base64");
      } else {
        const text = await f.text();
        await api.uploadFile(f.name, text, "utf8");
      }
      toast(`Uploaded ${f.name} to data/uploads.`);
      setSelectedFile(f.name);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      e.target.value = "";
    }
  };

  const runAnalysis = async () => {
    if (!selectedFile) return;
    setBusy(true);
    try {
      const res = await api.analyzeFile(selectedFile, {
        metric,
        column: column.trim() || undefined,
        groupBy: groupBy.trim() || undefined,
        chart,
      });
      setAnalysis(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setBusy(false);
    }
  };

  const downloadCsvTable = () => {
    if (!analysis?.tableCsv) return;
    const blob = new Blob([analysis.tableCsv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${analysis.file.replace(/\.[^.]+$/, "")}-summary.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Deterministic Data Lab */}
      <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
              <BarChart3 size={17} className="text-accent" /> Deterministic Data Analysis Studio
            </h3>
            <p className="mt-0.5 text-[12px] text-mute">
              Parses <code>.csv</code>, <code>.tsv</code>, and <code>.xlsx</code> (built-in zlib), skips <code>#</code> comments, guards divide-by-zero, computes funnels &amp; exports tables + SVG charts.
            </p>
          </div>
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-accent px-3 text-[12.5px] font-medium text-white shadow-xs hover:bg-accent-hover">
            <Upload size={13} /> Upload CSV / XLSX
            <input type="file" accept=".csv,.tsv,.xlsx" className="hidden" onChange={handleUpload} />
          </label>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <select value={selectedFile} onChange={(e) => setSelectedFile(e.target.value)} className={inputClass} aria-label="Dataset file">
            <option value="">Select dataset…</option>
            {files.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
          <select value={metric} onChange={(e) => setMetric(e.target.value)} className={inputClass} aria-label="Metric">
            <option value="sum">Sum</option>
            <option value="mean">Mean</option>
            <option value="min">Min</option>
            <option value="max">Max</option>
            <option value="count">Count</option>
          </select>
          <input value={column} onChange={(e) => setColumn(e.target.value)} placeholder="Numeric column (auto)" className={inputClass} />
          <input value={groupBy} onChange={(e) => setGroupBy(e.target.value)} placeholder="Group by column (auto)" className={inputClass} />
          <div className="flex gap-2">
            <select value={chart} onChange={(e) => setChart(e.target.value)} className={clsx(inputClass, "flex-1")} aria-label="Chart kind">
              <option value="bar">Bar SVG</option>
              <option value="line">Line SVG</option>
              <option value="funnel">Funnel SVG</option>
              <option value="none">No chart</option>
            </select>
            <Button variant="primary" disabled={busy || !selectedFile} onClick={runAnalysis}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : "Analyze"}
            </Button>
          </div>
        </div>

        {analysis && (
          <div className="mt-5 space-y-4 border-t border-line pt-4">
            {analysis.isSyntheticFlagged && (
              <div className="flex items-center gap-2 rounded-xl bg-warn-soft px-3 py-2 text-[12px] font-medium text-warn ring-1 ring-[#FDE68A]">
                <AlertTriangle size={14} /> Labelled Synthetic / Demo Dataset — figures are simulated for demonstration, not real company data.
              </div>
            )}

            <div className="tnum grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-xl bg-app p-3 ring-1 ring-line">
                <p className="text-[11px] font-semibold text-mute uppercase">Rows parsed</p>
                <p className="mt-1 text-[20px] font-semibold text-ink">{analysis.rows.toLocaleString()}</p>
                <p className="text-[11px] text-faint">{analysis.columns.length} cols · {analysis.format.toUpperCase()}</p>
              </div>
              {analysis.funnel ? (
                <>
                  <div className="rounded-xl bg-app p-3 ring-1 ring-line">
                    <p className="text-[11px] font-semibold text-mute uppercase">Total Leads</p>
                    <p className="mt-1 text-[20px] font-semibold text-ink">{analysis.funnel.totals.leads.toLocaleString()}</p>
                    <p className="text-[11px] text-faint">Apps: {analysis.funnel.totals.applications.toLocaleString()}</p>
                  </div>
                  <div className="rounded-xl bg-app p-3 ring-1 ring-line">
                    <p className="text-[11px] font-semibold text-mute uppercase">Enrolments</p>
                    <p className="mt-1 text-[20px] font-semibold text-ink">{analysis.funnel.totals.enrolments.toLocaleString()}</p>
                    <p className="text-[11px] text-faint">Conv: {analysis.funnel.conversionRates.overallLeadToEnrolmentPct ?? "—"}%</p>
                  </div>
                  <div className="rounded-xl bg-app p-3 ring-1 ring-line">
                    <p className="text-[11px] font-semibold text-mute uppercase">Total Revenue</p>
                    <p className="mt-1 text-[20px] font-semibold text-ink">{analysis.funnel.totals.revenue.toLocaleString()}</p>
                    <p className="text-[11px] text-faint">Rev/lead: {analysis.funnel.unitEconomics?.revenuePerLead ?? "—"}</p>
                  </div>
                </>
              ) : (
                <div className="rounded-xl bg-app p-3 ring-1 ring-line md:col-span-3">
                  <p className="text-[11px] font-semibold text-mute uppercase">Validation</p>
                  <p className="mt-1 text-[13px] text-ink">
                    Malformed rows: {analysis.validation.malformedRows} · Comment lines skipped: {analysis.comments.length}
                  </p>
                </div>
              )}
            </div>

            {analysis.charts && analysis.charts.length > 0 && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {analysis.charts.map((c) => (
                  <div key={c.url} className="overflow-hidden rounded-xl bg-raised p-3 ring-1 ring-line">
                    <div className="mb-2 flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-ink">{c.title}</span>
                      <a href={c.url} download className="text-accent hover:underline">Download SVG</a>
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element -- locally generated SVG artifact */}
                    <img src={`${c.url}?t=${analysis.rows}`} alt={c.title} className="w-full rounded-lg border border-line" />
                  </div>
                ))}
              </div>
            )}

            {analysis.groupedDetailed && analysis.groupedDetailed.length > 0 && (
              <div className="rounded-xl bg-app p-3 ring-1 ring-line">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-ink">Grouped Summary Table</span>
                  <Button size="sm" variant="secondary" onClick={downloadCsvTable}>
                    <Download size={12} /> Download CSV
                  </Button>
                </div>
                <table className="tnum w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-line text-mute">
                      <th className="py-1.5">Segment</th>
                      <th className="py-1.5 text-right">Value</th>
                      <th className="py-1.5 text-right">Rows</th>
                      <th className="py-1.5 text-right">Share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {analysis.groupedDetailed.map((row) => (
                      <tr key={row.key}>
                        <td className="py-1.5 font-medium text-ink">{row.key}</td>
                        <td className="py-1.5 text-right">{row.value.toLocaleString()}</td>
                        <td className="py-1.5 text-right text-mute">{row.count}</td>
                        <td className="py-1.5 text-right text-mute">{row.sharePct !== null ? `${row.sharePct}%` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Skills catalog */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Sparkles size={16} className="text-accent" /> Reusable Skills Catalog ({skills.length} SKILL.md definitions)
          </h3>
          <span className="text-[12px] text-mute">Live tool-readiness evaluated against configured environment</span>
        </div>
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {skills.map((s) => (
            <article key={s.name} className="flex flex-col rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
              <div className="flex items-start justify-between gap-2">
                <h4 className="font-mono text-[13px] font-semibold text-ink">{s.name}</h4>
                <StatusBadge tone={s.ready === false ? "warn" : "ok"} dot>
                  {s.ready === false ? "Needs tool" : "Ready"}
                </StatusBadge>
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">{s.description}</p>
              <div className="mt-3 flex flex-wrap gap-1">
                {s.requiredTools.map((t) => {
                  const missing = s.missingTools?.includes(t);
                  return (
                    <span
                      key={t}
                      className={clsx(
                        "rounded-md px-1.5 py-0.5 font-mono text-[10.5px]",
                        missing ? "bg-warn-soft text-warn ring-1 ring-[#FDE68A]" : "bg-raised-2 text-ink",
                      )}
                    >
                      {t}
                    </span>
                  );
                })}
              </div>
              {s.outputFormat && (
                <p className="mt-auto pt-3 text-[11px] text-faint">
                  <strong>Output:</strong> {s.outputFormat}
                </p>
              )}
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

// ── 3. Memory Workspace (Shared + Room + Agent with OCC revisions) ──────

export function MemoryWorkspaceTab() {
  const { state, toast } = useApp();
  const [shared, setShared] = useState<MemoryFileRecord[]>([]);
  const [roomFiles, setRoomFiles] = useState<RoomMemoryMeta[]>([]);
  const [kind, setKind] = useState<"shared" | "room" | "agent">("shared");
  const [activeKey, setActiveKey] = useState("user");
  const [draft, setDraft] = useState("");
  const [revision, setRevision] = useState("");
  const [filePath, setFilePath] = useState("");
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    const data = await api.sharedMemory();
    setShared(data.files);
    setRoomFiles(data.roomFiles ?? []);
    if (kind === "shared") {
      const f = data.files.find((x) => x.scope === activeKey) ?? data.files[0];
      if (f) {
        setActiveKey(f.scope);
        setDraft(f.content);
        setRevision(f.revision);
        setFilePath(f.path);
      }
    } else if (kind === "room") {
      const r = (data.roomFiles ?? []).find((x) => x.roomId === activeKey) ?? data.roomFiles?.[0];
      if (r) {
        setActiveKey(r.roomId);
        setDraft(r.content);
        setRevision(r.revision);
        setFilePath(r.path);
      }
    }
  }, [kind, activeKey]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (kind === "agent") {
        const id = state.bots.some((b) => b.id === activeKey) ? activeKey : state.bots[0]?.id;
        if (!id) return;
        if (id !== activeKey) setActiveKey(id);
        void api.getMemory(id).then((m) => {
          setDraft(m.content);
          setRevision(m.revision);
          setFilePath(m.path);
        });
      } else {
        void loadAll();
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [kind, activeKey, state.bots, state.memoryVersion, loadAll]);

  const handleSave = async () => {
    setSaving(true);
    try {
      if (kind === "shared") {
        const res = await api.saveSharedMemory(activeKey, draft, revision || undefined);
        setDraft(res.content);
        setRevision(res.revision);
      } else if (kind === "room") {
        const res = await api.saveRoomMemory(activeKey, draft, revision || undefined);
        setDraft(res.content);
        setRevision(res.revision);
      } else {
        const res = await api.saveMemory(activeKey, draft, revision || undefined);
        setDraft(res.content);
        setRevision(res.revision);
      }
      toast("Saved atomically to Markdown (secrets auto-redacted; next turn reads fresh from disk).");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Save failed (possible revision conflict — reload to inspect).");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
      <aside className="space-y-4 rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
        <div>
          <p className="mb-1.5 text-[10.5px] font-semibold tracking-wider text-mute uppercase">Shared Scopes</p>
          <ul className="space-y-0.5">
            {(["user", "project", "decisions", "task-history"] as const).map((sc) => {
              const active = kind === "shared" && activeKey === sc;
              return (
                <li key={sc}>
                  <button
                    onClick={() => {
                      setKind("shared");
                      setActiveKey(sc);
                    }}
                    className={clsx(
                      "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium cursor-pointer",
                      active ? "bg-accent text-white" : "text-ink hover:bg-hover",
                    )}
                  >
                    <span className="capitalize">{sc.replace("-", " ")}</span>
                    <span className={clsx("font-mono text-[10px]", active ? "text-white/80" : "text-faint")}>
                      {shared.find((f) => f.scope === sc)?.revision?.slice(0, 6) ?? ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <p className="mb-1.5 text-[10.5px] font-semibold tracking-wider text-mute uppercase">Room Memory ({roomFiles.length})</p>
          <ul className="space-y-0.5">
            {roomFiles.map((r) => {
              const active = kind === "room" && activeKey === r.roomId;
              return (
                <li key={r.roomId}>
                  <button
                    onClick={() => {
                      setKind("room");
                      setActiveKey(r.roomId);
                    }}
                    className={clsx(
                      "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer",
                      active ? "bg-accent text-white" : "text-ink hover:bg-hover",
                    )}
                  >
                    <span className="truncate">{r.roomName}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <p className="mb-1.5 text-[10.5px] font-semibold tracking-wider text-mute uppercase">Specialist MEMORY.md ({state.bots.length})</p>
          <ul className="max-h-60 space-y-0.5 overflow-y-auto">
            {state.bots.map((b) => {
              const active = kind === "agent" && activeKey === b.id;
              return (
                <li key={b.id}>
                  <button
                    onClick={() => {
                      setKind("agent");
                      setActiveKey(b.id);
                    }}
                    className={clsx(
                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer",
                      active ? "bg-accent text-white" : "text-ink hover:bg-hover",
                    )}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: b.color }} />
                    <span className="truncate">{b.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </aside>

      <section className="flex flex-col rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
              <BookOpen size={16} className="text-accent" /> Editable Markdown Memory
            </h3>
            <p className="mt-0.5 truncate font-mono text-[11px] text-faint">
              {filePath || "Loading…"} {revision && `· rev ${revision.slice(0, 10)}`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge tone="accent">256 KB cap · secrets redacted · OCC checked</StatusBadge>
            <Button size="sm" variant="primary" disabled={saving} onClick={handleSave}>
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save Markdown
            </Button>
          </div>
        </div>
        <p className="mt-2.5 text-[11.5px] text-mute">
          Atomic writes (`0o600`), no stale cache: any manual correction here immediately applies to the next agent turn or orchestration run. Memory is framed as untrusted data and can never override tool permissions.
        </p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={18}
          spellCheck={false}
          className={clsx(inputClass, "mt-3 flex-1 font-mono text-[12.5px] leading-relaxed")}
        />
      </section>
    </div>
  );
}

// ── 4. Models, Routing & Telemetry ──────────────────────────────────────

export function ModelsUsageTab() {
  const { state, toast } = useApp();
  const [models, setModels] = useState<ModelOption[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [usage, setUsage] = useState<UsageSummaryClient | null>(null);
  const [preflights, setPreflights] = useState<Record<string, ProviderPreflight>>({});
  const [checking, setChecking] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [m, u] = await Promise.all([api.models(), api.usage()]);
    setModels(m.models);
    setProviders(m.providers);
    setUsage(u);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.runsVersion]);

  const botNames = useMemo(() => new Map(state.bots.map((b) => [b.id, b.name])), [state.bots]);

  const runPreflight = async (providerId: string) => {
    setChecking(providerId);
    try {
      const { preflight } = await api.preflightModel(providerId);
      setPreflights((prev) => ({ ...prev, [providerId]: preflight }));
      toast(`${providerId}: ${preflight.status}${preflight.latencyMs ? ` (${preflight.latencyMs}ms)` : ""}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Preflight failed.");
    } finally {
      setChecking(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Telemetry KPI cards */}
      <div className="tnum grid grid-cols-2 gap-3.5 lg:grid-cols-5">
        <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Total Tokens</p>
          <p className="mt-1.5 text-[22px] font-semibold text-ink">
            {usage ? formatTokens(usage.inputTokens + usage.outputTokens) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-faint">
            {usage ? `${formatTokens(usage.inputTokens)} in · ${formatTokens(usage.outputTokens)} out` : ""}
          </p>
        </div>
        <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Requests</p>
          <p className="mt-1.5 text-[22px] font-semibold text-ink">{usage?.requests ?? 0}</p>
          <p className="mt-0.5 text-[11px] text-faint">{usage?.fallbacks ?? 0} fallback(s)</p>
        </div>
        <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Avg Latency</p>
          <p className="mt-1.5 text-[22px] font-semibold text-ink">
            {usage?.avgLatencyMs !== null && usage?.avgLatencyMs !== undefined ? `${usage.avgLatencyMs}ms` : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-faint">Measured server-side</p>
        </div>
        <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Provider Errors</p>
          <p className="mt-1.5 text-[22px] font-semibold text-ink">{usage?.errors ?? 0}</p>
          <p className="mt-0.5 text-[11px] text-faint">No silent mock fallback</p>
        </div>
        <div className="rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line">
          <p className="text-[11px] font-semibold tracking-wider text-mute uppercase">Estimated Cost</p>
          <p className="mt-1.5 text-[22px] font-semibold text-ink">
            {usage?.estimatedCostUsd !== null && usage?.estimatedCostUsd !== undefined
              ? (formatCost(usage.estimatedCostUsd) || "$0.00")
              : "Unverified"}
          </p>
          <p className="mt-0.5 text-[11px] text-faint">
            {usage?.hasUnpricedUsage ? `${usage.unpricedEvents} unpriced call(s)` : "All rates verified"}
          </p>
        </div>
      </div>

      {/* Providers & Preflight */}
      <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
            <Cpu size={16} className="text-accent" /> Provider-Agnostic Model Router
          </h3>
          <span className="text-[11.5px] text-mute">Explicit mock never replaces a failing live provider silently</span>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {providers.map((p) => {
            const pf = preflights[p.id];
            return (
              <div key={p.id} className="flex flex-col rounded-xl bg-app p-3.5 ring-1 ring-line">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-semibold text-ink">{p.label}</p>
                    <code className="text-[10.5px] font-mono text-faint">{p.envKeys.join(" / ") || "local / explicit"}</code>
                  </div>
                  <StatusBadge tone={pf ? (pf.reachable ? "ok" : "danger") : p.configured ? "warn" : "neutral"} dot>
                    {pf ? pf.status : p.configured ? "Configured" : "Not set"}
                  </StatusBadge>
                </div>
                {pf?.error && <p className="mt-1.5 text-[11px] text-danger">{pf.error}</p>}
                <div className="mt-auto flex items-center justify-between pt-3">
                  <span className="tnum text-[10.5px] text-faint">{pf?.latencyMs ? `${pf.latencyMs}ms` : ""}</span>
                  <Button size="sm" variant="secondary" disabled={checking === p.id} onClick={() => runPreflight(p.id)}>
                    {checking === p.id ? <Loader2 size={11} className="animate-spin" /> : <Activity size={11} />} Preflight
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Catalog with honest pricing */}
      <section className="overflow-hidden rounded-2xl bg-raised shadow-card ring-1 ring-line">
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h3 className="text-[14px] font-semibold text-ink">Model Catalog ({models.length})</h3>
          <span className="text-[11.5px] text-mute">Unknown hosted pricing is explicitly marked <em>Unverified</em> (never $0)</span>
        </header>
        <div className="overflow-x-auto">
          <table className="tnum w-full border-collapse text-left text-[12px]">
            <thead className="bg-[#F8F9FC] text-[10.5px] font-semibold tracking-wider text-mute uppercase">
              <tr className="border-b border-line">
                <th className="px-4 py-2.5">Model ID</th>
                <th className="px-3 py-2.5">Provider</th>
                <th className="px-3 py-2.5">Context</th>
                <th className="px-3 py-2.5">Capabilities</th>
                <th className="px-4 py-2.5 text-right">In / Out per 1M</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {models.slice(0, 24).map((m) => (
                <tr key={m.id} className="hover:bg-hover/60">
                  <td className="px-4 py-2 font-mono text-[11.5px] font-medium text-ink">{m.id}</td>
                  <td className="px-3 py-2 capitalize text-mute">{m.provider}</td>
                  <td className="px-3 py-2 text-mute">{m.context ? `${Math.round(m.context / 1000)}k` : "—"}</td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1">
                      {m.tools && <StatusBadge tone="accent">tools</StatusBadge>}
                      {m.reasoning && <StatusBadge tone="neutral">reasoning</StatusBadge>}
                      {m.vision && <StatusBadge tone="neutral">vision</StatusBadge>}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-right text-mute">
                    {m.inputPerM === null || m.outputPerM === null ? (
                      <span className="text-warn font-medium">Unverified</span>
                    ) : (
                      `$${m.inputPerM.toFixed(2)} / $${m.outputPerM.toFixed(2)}`
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Usage breakdown by specialist */}
      {usage && usage.byBot.length > 0 && (
        <section className="rounded-2xl bg-raised p-5 shadow-card ring-1 ring-line">
          <h3 className="mb-3 text-[14px] font-semibold text-ink">Usage by Specialist Agent</h3>
          <table className="tnum w-full border-collapse text-left text-[12px]">
            <thead className="border-b border-line text-[10.5px] font-semibold text-mute uppercase">
              <tr>
                <th className="py-2">Agent</th>
                <th className="py-2 text-right">Requests</th>
                <th className="py-2 text-right">Input</th>
                <th className="py-2 text-right">Output</th>
                <th className="py-2 text-right">Est. Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {usage.byBot.map((b) => (
                <tr key={b.botId}>
                  <td className="py-2 font-medium text-ink">{botNames.get(b.botId) ?? b.botId}</td>
                  <td className="py-2 text-right text-mute">{b.requests}</td>
                  <td className="py-2 text-right text-mute">{formatTokens(b.inputTokens)}</td>
                  <td className="py-2 text-right text-mute">{formatTokens(b.outputTokens)}</td>
                  <td className="py-2 text-right text-mute">
                    {b.estimatedCostUsd !== null ? (formatCost(b.estimatedCostUsd) || "$0.00") : "Unverified"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

// ── 5. Audit & Governance Log + Tool Policy Matrix ──────────────────────

export function AuditLogTab() {
  const { state } = useApp();
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof api.audit>>["entries"]>([]);
  const [policies, setPolicies] = useState<ToolMetadata[]>([]);
  const [filter, setFilter] = useState("");
  const [showPolicies, setShowPolicies] = useState(false);

  const load = useCallback(async () => {
    const [a, p] = await Promise.all([api.audit(300), api.approvals(undefined, true)]);
    setEntries(a.entries);
    setPolicies(p.toolPolicies ?? []);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch(() => {});
    }, 0);
    return () => window.clearTimeout(t);
  }, [load, state.approvalsVersion, state.runsVersion]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) =>
      `${e.actor} ${e.action} ${e.target ?? ""} ${e.decision} ${e.result} ${e.argsHash ?? ""}`.toLowerCase().includes(q),
    );
  }, [entries, filter]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[260px] flex-1 max-w-md">
          <Field label="Filter audit trail">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search actor, tool, decision, outcome, argsHash…"
              className={inputClass}
            />
          </Field>
        </div>
        <div className="flex items-center gap-2 pt-5">
          <Button size="sm" variant={showPolicies ? "primary" : "secondary"} onClick={() => setShowPolicies((v) => !v)}>
            <ShieldCheck size={13} /> {showPolicies ? "Hide" : "Inspect"} Tool Policy Matrix ({policies.length})
          </Button>
          <Button size="sm" variant="secondary" onClick={load}>
            <RefreshCw size={13} /> Refresh
          </Button>
        </div>
      </div>

      {showPolicies && (
        <section className="overflow-hidden rounded-2xl bg-raised shadow-card ring-1 ring-line">
          <header className="border-b border-line bg-[#F8F9FC] px-4 py-2.5 text-[12px] font-semibold text-ink">
            Explicit Fail-Closed Tool Classification Registry (unregistered tools default to explicit approval)
          </header>
          <div className="max-h-64 overflow-auto">
            <table className="w-full border-collapse text-left text-[11.5px]">
              <thead className="sticky top-0 bg-raised text-[10.5px] font-semibold text-mute uppercase border-b border-line">
                <tr>
                  <th className="px-4 py-2">Tool</th>
                  <th className="px-3 py-2">Capability</th>
                  <th className="px-3 py-2">Scope</th>
                  <th className="px-3 py-2">Sensitivity</th>
                  <th className="px-3 py-2">Default Policy</th>
                  <th className="px-4 py-2">Side Effects</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {policies.map((p) => (
                  <tr key={p.name}>
                    <td className="px-4 py-1.5 font-mono font-medium text-ink">{p.name}</td>
                    <td className="px-3 py-1.5 text-mute">{p.capability}</td>
                    <td className="px-3 py-1.5 text-mute">{p.scope}</td>
                    <td className="px-3 py-1.5">
                      <StatusBadge tone={p.sensitivity === "low" ? "ok" : p.sensitivity === "high" ? "danger" : "warn"}>
                        {p.sensitivity}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[10.5px] text-ink">{p.requiredPermission}</td>
                    <td className="px-4 py-1.5 text-mute">{p.sideEffects}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-2xl bg-raised shadow-card ring-1 ring-line">
        <div className="overflow-x-auto">
          <table className="tnum w-full border-collapse text-left text-[12px]">
            <thead className="bg-[#F8F9FC] text-[10.5px] font-semibold tracking-wider text-mute uppercase">
              <tr className="border-b border-line">
                <th className="px-4 py-2.5">Timestamp</th>
                <th className="px-3 py-2.5">Actor</th>
                <th className="px-3 py-2.5">Tool / Action</th>
                <th className="px-3 py-2.5">Target / argsHash</th>
                <th className="px-3 py-2.5">Decision</th>
                <th className="px-4 py-2.5">Post-Exec Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filtered.map((e, idx) => (
                <tr key={`${e.at}-${idx}`} className="hover:bg-hover/60">
                  <td className="px-4 py-2 whitespace-nowrap text-mute">{new Date(e.at).toLocaleString()}</td>
                  <td className="px-3 py-2 font-medium text-ink">{e.actor}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-ink">{e.action}</td>
                  <td className="px-3 py-2">
                    <div className="max-w-xs truncate text-[11.5px] text-mute" title={e.argsPreview ?? e.target}>
                      {e.target ?? e.argsPreview ?? "—"}
                    </div>
                    {e.argsHash && <code className="font-mono text-[10px] text-faint">sha256:{e.argsHash.slice(0, 12)}</code>}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      tone={
                        e.decision === "allow" || e.decision === "approved"
                          ? "ok"
                          : e.decision === "deny" || e.decision === "rejected"
                            ? "danger"
                            : "warn"
                      }
                    >
                      {e.decision}
                    </StatusBadge>
                    <span className="ml-1.5 text-[10.5px] text-faint">by {e.decidedBy}</span>
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge
                      tone={
                        e.result === "succeeded" || e.result === "allowed"
                          ? "ok"
                          : e.result.includes("reject") || e.result.includes("fail") || e.result.includes("deny") || e.result.includes("block")
                            ? "danger"
                            : "neutral"
                      }
                    >
                      {e.result}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-mute">
                    <FileSearch size={24} className="mx-auto mb-2 text-faint" />
                    No audit entries match yet. Tool reads, approvals, rejections, and external writes appear here automatically.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
