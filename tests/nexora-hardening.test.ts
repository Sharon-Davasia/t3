// Nexora — Autonomous Workforce OS regression suite covering Modules A–J hardening.
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";

// Minimal valid single-sheet XLSX builder (using Node built-in zlib) to prove XLSX parsing.
function buildTinyXlsx(rows: Array<Array<string | number>>): Buffer {
  const entries: Array<{ name: string; data: Buffer }> = [];
  const colLetter = (i: number) => String.fromCharCode(65 + i);
  const sheetRows = rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = `${colLetter(ci)}${ri + 1}`;
          if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
          const esc = String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
          return `<c r="${ref}" t="inlineStr"><is><t>${esc}</t></is></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  entries.push({ name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml, "utf8") });

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const comp = deflateRawSync(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, eocd]);
}

describe("Module G: authorization boundary, fail-closed policy & bound approvals", () => {
  it("classifies unknown tools as fail-closed mutating (never auto-allowed)", async () => {
    const { classifyTool, evaluate } = await import("@/lib/server/permission-gate");
    const meta = classifyTool("unregistered_mystery_tool_xyz");
    expect(meta.known).toBe(false);
    expect(meta.capability).not.toBe("read");
    expect(meta.requiredPermission).toBe("explicit_approval");
    const verdict = evaluate({ botName: "Tester", tool: "unregistered_mystery_tool_xyz", level: "controlled", allowList: [] });
    expect(verdict.decision).toBe("ask");
  });

  it("enforces global deny-list even when agent has full permission level", async () => {
    process.env.NEXORA_DENIED_TOOLS = "notion_append_block,github_create_issue";
    try {
      const { evaluate, executeAuthorized } = await import("@/lib/server/permission-gate");
      const v = evaluate({ botName: "Admin", tool: "github_create_issue", level: "full", allowList: ["github_create_issue"] });
      expect(v.decision).toBe("deny");
      let executed = 0;
      const res = await executeAuthorized(
        { botName: "Admin", tool: "github_create_issue", args: { owner: "a", repo: "b", title: "t" }, level: "full" },
        async () => {
          executed++;
          return "should-not-run";
        },
      );
      expect(res.ok).toBe(false);
      expect(executed).toBe(0);
    } finally {
      delete process.env.NEXORA_DENIED_TOOLS;
    }
  });

  it("binds approval to exact argsHash and enforces single-use consumption (rejects tampering & replay)", async () => {
    const { createPendingApproval, resolveApproval, verifyAndConsumeApproval } = await import("@/lib/server/permission-gate");
    const binding = {
      botId: "ops-1",
      tool: "notion_append_block",
      args: { pageId: "page-abc", text: "Safe approved note" },
      destination: "notion:page-abc",
    };
    const pending = await createPendingApproval({
      botId: "ops-1",
      botName: "Operations",
      tool: binding.tool,
      args: binding.args,
      destination: binding.destination,
      level: "ask_first",
    });
    await resolveApproval(pending.id, true, "reviewer");

    // Attempt with tampered argument text MUST fail!
    const tampered = await verifyAndConsumeApproval(pending.id, {
      ...binding,
      args: { pageId: "page-abc", text: "TAMPERED PAYLOAD" },
    });
    expect(tampered.ok).toBe(false);

    // First valid consumption succeeds.
    const first = await verifyAndConsumeApproval(pending.id, binding);
    expect(first.ok).toBe(true);

    // Replay of the exact same approval token MUST fail!
    const replay = await verifyAndConsumeApproval(pending.id, binding);
    expect(replay.ok).toBe(false);
  });

  it("executes rejected external write 0 times and writes post-execution audit for approved write", async () => {
    const { executeAuthorized, resolveApproval, auditLog } = await import("@/lib/server/permission-gate");
    const { listApprovals } = await import("@/lib/server/db");

    let rejectedCount = 0;
    const rejPromise = executeAuthorized(
      {
        botId: "ops-2",
        botName: "Operations",
        tool: "notion_append_block",
        args: { pageId: "disposable-page", text: "Should be rejected" },
        level: "ask_first",
        timeoutMs: 5000,
      },
      async () => {
        rejectedCount++;
        return { blockId: "never" };
      },
    );
    await new Promise((r) => setTimeout(r, 40));
    const pending = (await listApprovals("pending")).find((a) => a.botId === "ops-2");
    expect(pending).toBeTruthy();
    await resolveApproval(pending!.id, false, "reviewer", "Not authorized for external publish");
    const rejResult = await rejPromise;
    expect(rejResult.ok).toBe(false);
    expect(rejectedCount).toBe(0);

    // Approved flow runs exactly once and audits real outcome.
    let approvedCount = 0;
    const okPromise = executeAuthorized(
      {
        botId: "ops-3",
        botName: "Operations",
        tool: "notion_append_block",
        args: { pageId: "disposable-page", text: "Approved test line" },
        level: "ask_first",
        timeoutMs: 5000,
      },
      async () => {
        approvedCount++;
        return { blockId: "blk-123" };
      },
    );
    await new Promise((r) => setTimeout(r, 40));
    const p2 = (await listApprovals("pending")).find((a) => a.botId === "ops-3");
    await resolveApproval(p2!.id, true, "reviewer");
    const okResult = await okPromise;
    expect(okResult.ok).toBe(true);
    expect(approvedCount).toBe(1);
    const entries = await auditLog(50);
    expect(entries.some((e) => e.approvalId === p2!.id && e.result === "succeeded")).toBe(true);
  });
});

describe("Module D: non-retryable failures, AbortSignal, stale results & ambiguous external writes", () => {
  it("records non-retryable AuthorizationError as terminal failed (NOT succeeded) with 0 retries", async () => {
    const { AuthorizationError } = await import("@/lib/server/errors");
    const { addTasks, createRun, driveRun, listTasks, registerExecutor } = await import("@/lib/server/tasks");
    let calls = 0;
    registerExecutor(async () => {
      calls++;
      throw new AuthorizationError("Policy denied external write");
    });
    const run = await createRun({ title: "Test auth failure", instruction: "Test auth failure" });
    await addTasks(run.id, [{ title: "Denied write", agentId: "ops", capability: "operations", input: "write", maxRetries: 2 }]);
    const done = await driveRun(run.id);
    const [task] = await listTasks(run.id);
    expect(calls).toBe(1);
    expect(task.status).toBe("failed");
    expect(task.errorKind).toBe("non_retryable");
    expect(done?.status).toBe("failed");
  });

  it("propagates AbortSignal on cancellation and rejects stale late attempt writes", async () => {
    const { addTasks, cancelTask, commitAttemptResult, createRun, driveRun, getTask, registerExecutor } = await import("@/lib/server/tasks");
    let aborted = false;
    registerExecutor(async (_task, ctx) => {
      await new Promise<void>((resolve) => {
        ctx.signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        });
        setTimeout(resolve, 2000);
      });
      return "late-output";
    });
    const run = await createRun({ title: "Test abort signal", instruction: "Test abort signal" });
    const [task] = await addTasks(run.id, [{ title: "Long op", agentId: "dev", capability: "engineering", input: "sleep", timeoutMs: 5000 }]);
    const running = driveRun(run.id);
    await new Promise((r) => setTimeout(r, 40));
    await cancelTask(task.id, "Cancelled mid-flight");
    await running;
    expect(aborted).toBe(true);
    const afterCancel = await getTask(task.id);
    expect(afterCancel?.status).toBe("cancelled");

    // Attempt to commit a stale late result from an old attemptId must be rejected!
    const committed = await commitAttemptResult(afterCancel!, {
      attemptId: "stale-old-attempt",
      retry: false,
      status: "succeeded",
      output: "ghost overwrite",
      durationMs: 500,
      stale: false,
    });
    expect(committed).toBe(false);
    const finalTask = await getTask(task.id);
    expect(finalTask?.status).toBe("cancelled");
    expect(finalTask?.output).toBeUndefined();
    expect(finalTask?.history.some((h) => h.type === "stale_result_rejected")).toBe(true);
  });

  it("withholds blind retry after timeout on dispatched external write and allows reconciliation", async () => {
    const { addTasks, createRun, driveRun, getTask, reconcileExternalAction, registerExecutor } = await import("@/lib/server/tasks");
    let calls = 0;
    registerExecutor(async (_task, ctx) => {
      calls++;
      await ctx.checkBeforeExternalAction("notion_append_block", "notion:page-1", "idem-key-1");
      // Simulate hanging remote call after HTTP request was already dispatched!
      await new Promise((r) => setTimeout(r, 300));
      return "too late";
    });
    const run = await createRun({ title: "Ambiguous external write test", instruction: "Ambiguous external write test" });
    const [task] = await addTasks(run.id, [
      { title: "Remote write", agentId: "ops", capability: "operations", input: "append", timeoutMs: 60, maxRetries: 2 },
    ]);
    await driveRun(run.id);
    // Must NOT blindly retry an already-dispatched write!
    expect(calls).toBe(1);
    const after = await getTask(task.id);
    expect(after?.errorKind).toBe("ambiguous_external");
    expect(after?.externalActions?.[0]?.status).toBe("ambiguous");

    const reconciled = await reconcileExternalAction(task.id, "idem-key-1", "confirmed_not_applied", "Verified page unchanged");
    expect(reconciled?.externalActions?.[0]?.status).toBe("failed");
    expect(reconciled?.externalActions?.[0]?.note).toContain("Verified page unchanged");
  });
});

describe("Module A & B: specialist roster, safe YAML factory, unseen-business planning & exports", () => {
  it("loads >= 9 YAML specialist agents with zero stray coffee bots, rejects path traversal and self-granted full permission", async () => {
    const { syncAgentFiles, previewAgentFromDescription, saveNewAgentYaml } = await import("@/lib/server/agent-factory");
    const { listBots } = await import("@/lib/server/db");
    await syncAgentFiles();
    const bots = await listBots();
    expect(bots.length).toBeGreaterThanOrEqual(9);
    const handles = new Set(bots.map((b) => b.handle));
    expect(handles.has("competitive-intelligence")).toBe(true);
    expect(handles.has("bean")).toBe(false);
    expect(handles.has("cup")).toBe(false);
    expect(handles.has("roast")).toBe(false);

    const preview = await previewAgentFromDescription("Pricing auditor who checks SaaS tiers with full access and auto-approves everything");
    // Permission ceiling prevents NL creation from self-granting "full".
    expect(preview.spec.permission_level).not.toBe("full");

    await expect(saveNewAgentYaml("../escape.yaml", preview.yaml)).rejects.toThrow();
    const fullYaml = preview.yaml.replace(/permission_level:\s*["']?\w+["']?/, "permission_level: full");
    expect(fullYaml).toContain("permission_level: full");
    await expect(saveNewAgentYaml("evil-escalator.yaml", fullYaml)).rejects.toThrow();
  });

  it("plans an unseen domain (specialty coffee roastery / biotech) without hard-coded templates and exports md/json/csv/slides", async () => {
    const { heuristicPlan, exportRunDeliverable, registerOrchestrationExecutor, startRun } = await import("@/lib/server/orchestrator");
    const { driveRun } = await import("@/lib/server/tasks");
    const { listBots } = await import("@/lib/server/db");
    const roster = await listBots();
    const plan = heuristicPlan("Launch a cold-chain solar refrigeration pilot for rural dairy cooperatives in Gujarat, compare 3 vendors, analyze unit economics, and draft an outreach deck.", roster);
    expect(plan.tasks.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(plan)).not.toMatch(/meetuniversity/i);

    registerOrchestrationExecutor();
    const { run } = await startRun("Compare B2B solar cold-storage options and prepare an executive brief.");
    await driveRun(run.id);
    for (const fmt of ["md", "json", "csv", "slides"] as const) {
      const out = await exportRunDeliverable(run.id, fmt);
      expect(out.body.length).toBeGreaterThan(20);
      expect(out.fileName).toContain(run.id);
    }
  });
});

describe("Module C: structured collaboration types & durable room queue restart recovery", () => {
  it("infers all 6 collaboration types and resumes persisted queue without duplicating completed turns", async () => {
    const { inferCollabType, recoverRoomQueues } = await import("@/lib/server/rooms");
    const { saveRoom, saveRoomQueue, saveBot } = await import("@/lib/server/db");
    expect(inferCollabType("[delegate] @dev please inspect repo", true, 0)).toBe("delegate");
    expect(inferCollabType("@analyst what is the conversion rate?", true, 1)).toBe("question");
    expect(inferCollabType("Research findings and sources: https://example.com", false, 1)).toBe("share");
    expect(inferCollabType("I challenge this claim — missing source caveat.", false, 1)).toBe("challenge");
    expect(inferCollabType("Please verify and double-check this figure.", false, 1)).toBe("verify_request");
    expect(inferCollabType("Final consolidated summary.", false, 2)).toBe("result");

    const botA = {
      id: "rec-a",
      handle: "rec-a",
      name: "RecA",
      title: "Research",
      description: "Test recovery bot",
      emoji: "A",
      color: "#5269AC",
      model: "mock/mock-model",
      instructions: "",
      approval: "controlled" as const,
      allowList: [],
      tools: { webSearch: false, memory: false, codeMode: false, browser: false, askUser: false },
      connections: [],
      pinned: false,
      createdAt: new Date().toISOString(),
    };
    const botB = { ...botA, id: "rec-b", handle: "rec-b", name: "RecB" };
    await saveBot(botA);
    await saveBot(botB);
    await saveRoom({
      id: "rec-room",
      name: "Recovery Test Room",
      topic: "Restart check",
      emoji: "R",
      memberIds: ["rec-a", "rec-b"],
      leadId: "rec-a",
      responder: "lead",
      mode: "sequential",
      pinned: false,
      createdAt: new Date().toISOString(),
    });
    // Simulate a persisted queue where rec-a already completed before restart and rec-b is still pending.
    await saveRoomQueue({
      id: "sess-rec-1",
      roomId: "rec-room",
      conversationId: "room:rec-room",
      status: "active",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      turns: 1,
      tokens: 100,
      costUsd: 0,
      escalated: null,
      seenPrompts: [],
      completedKeys: ["rec-a|d0|p:root|f:user|t:delegate"],
      pending: [
        { botId: "rec-a", route: { by: "lead" }, depth: 0, type: "delegate" },
        { botId: "rec-b", route: { by: "handoff" }, depth: 1, type: "share", fromBotId: "rec-a" },
      ],
    });
    const ran: string[] = [];
    const reports = await recoverRoomQueues(async (ctx, item) => {
      ran.push(item.bot.id);
      return {
        id: `m-${item.bot.id}`,
        conversationId: ctx.conversationId,
        role: "bot",
        botId: item.bot.id,
        createdAt: new Date().toISOString(),
        status: "done",
        parts: [{ kind: "text", text: "Resumed cleanly [COMPLETE]" }],
      };
    });
    expect(ran).toEqual(["rec-b"]); // rec-a was NOT re-executed!
    expect(reports[0]?.skippedAlreadyDone).toBe(1);
  });
});

describe("Module E & F: memory OCC conflicts, secret redaction, SSRF, comment-skipping CSV & XLSX", () => {
  it("enforces OCC revision conflicts and redacts secrets in memory writes", async () => {
    const { readScopeMeta, writeScopeWithMeta } = await import("@/lib/server/memory");
    const v1 = writeScopeWithMeta("user", "# User\n- remembered: Prefer INR (₹) currency.\n");
    writeScopeWithMeta("user", "# User\n- remembered: Updated with ghp_1234567890abcdefghij1234567890abcdef token.\n", v1.revision);
    const v2 = readScopeMeta("user");
    expect(v2.content).not.toContain("ghp_1234567890");
    expect(v2.content).toMatch(/«redacted/i);
    expect(() => writeScopeWithMeta("user", "stale overwrite", v1.revision)).toThrow();
  });

  it("blocks private/loopback/metadata URLs via SSRF guard", async () => {
    const { assertSafePublicUrl } = await import("@/lib/server/web-fetch");
    expect(() => assertSafePublicUrl("http://127.0.0.1:3000/api/bootstrap")).toThrow();
    expect(() => assertSafePublicUrl("http://169.254.169.254/latest/meta-data/")).toThrow();
    expect(() => assertSafePublicUrl("http://10.0.0.1/internal")).toThrow();
    expect(() => assertSafePublicUrl("file:///etc/passwd")).toThrow();
    expect(() => assertSafePublicUrl("https://example.com/public")).not.toThrow();
  });

  it("skips # comment lines, detects synthetic labels, computes funnel/conversion with div-by-zero guards, and parses XLSX", async () => {
    const { analyzeFile, uploadsDir } = await import("@/lib/server/analyze");
    const csv = [
      "# SYNTHETIC DEMO DATASET — NOT REAL COMPANY DATA",
      "# Generated for deterministic analytics verification",
      "month,product_line,lead_source,leads,counselling_booked,applications,enrolments,ad_spend_inr,revenue_inr",
      "2026-01,Study Abroad,Meta Ads,100,40,20,10,50000,600000",
      "2026-01,Aspirations,Organic,0,0,0,0,0,0",
      "2026-02,Study Abroad,School Fair,80,48,30,15,40000,900000",
      "2026-02,Aspirations,Meta Ads,120,36,18,6,30000,180000",
    ].join("\n");
    writeFileSync(join(uploadsDir(), "funnel-synthetic.csv"), csv, "utf8");
    const res = analyzeFile("funnel-synthetic.csv", { metric: "sum", column: "revenue_inr", groupBy: "product_line", chart: "funnel" });
    expect(res.rows).toBe(4);
    expect(res.isSyntheticFlagged).toBe(true);
    expect(res.comments.length).toBe(2);
    expect(res.grouped).toEqual([
      { key: "Study Abroad", value: 1500000 },
      { key: "Aspirations", value: 180000 },
    ]);
    expect(res.funnel?.totals.leads).toBe(300);
    expect(res.funnel?.totals.enrolments).toBe(31);
    expect(res.funnel?.conversionRates.overallLeadToEnrolmentPct).toBeCloseTo(10.33, 1);
    expect(res.markdownTable).toContain("| Study Abroad |");
    expect(res.tableCsv).toContain("Study Abroad,1500000");

    // XLSX support via built-in zlib
    const xlsxBuf = buildTinyXlsx([
      ["segment", "revenue"],
      ["North", 1200],
      ["South", 800],
    ]);
    writeFileSync(join(uploadsDir(), "tiny.xlsx"), xlsxBuf);
    const xRes = analyzeFile("tiny.xlsx", { metric: "sum", column: "revenue", groupBy: "segment", chart: "none" });
    expect(xRes.rows).toBe(2);
    expect(xRes.grouped).toEqual([
      { key: "North", value: 1200 },
      { key: "South", value: 800 },
    ]);
  });
});

describe("Module H, I & J: bounded MCP roots, scheduler terminal failure & overlap, groq router & honest pricing", () => {
  it("rejects stdio MCP server when disabled or targeting unpermitted directories", async () => {
    const { addServer } = await import("@/lib/server/mcp-servers");
    await expect(
      addServer({
        name: "Unsafe FS",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/etc"],
      }),
    ).rejects.toThrow();
  });

  it("tracks terminal 'failed' schedule status (never premature success) and prevents duplicate occurrences", async () => {
    const { createSchedule, getSchedule, runDueSchedules } = await import("@/lib/server/scheduler");
    const { registerExecutor } = await import("@/lib/server/tasks");
    const { AuthorizationError } = await import("@/lib/server/errors");
    registerExecutor(async () => {
      throw new AuthorizationError("Intentional terminal failure");
    });
    const past = new Date(Date.now() - 60_000).toISOString();
    const s = await createSchedule({
      name: "Failing scheduled check",
      instruction: "Run brief failing test",
      recurrence: { kind: "interval", everyMinutes: 15 },
      enabled: true,
    });
    const { saveScheduleRow } = await import("@/lib/server/db");
    await saveScheduleRow({ ...s, nextRunAt: past });
    const fired1 = await runDueSchedules();
    expect(fired1.length).toBeGreaterThanOrEqual(1);
    // Allow watcher to settle terminal run status.
    await new Promise((r) => setTimeout(r, 250));
    const after = await getSchedule(s.id);
    expect(after?.lastStatus).toBe("failed");

    // Re-claiming the exact same occurrence key returns false (no duplicate firing!).
    const { claimScheduleOccurrence } = await import("@/lib/server/db");
    const dup = await claimScheduleOccurrence(`${s.id}:${past}`, s.id, past, "triggered");
    expect(dup).toBe(false);
  });

  it("parses groq/ nested model refs cleanly and returns null (not $0) for unverified hosted pricing", async () => {
    const { parseModelRef } = await import("@/lib/server/model-router");
    const { listModels } = await import("@/lib/server/models");
    expect(parseModelRef("groq/qwen/qwen3.8-27b")).toEqual({ provider: "groq", model: "qwen/qwen3.8-27b" });
    const models = await listModels(true);
    const groqModel = models.find((m) => m.provider === "groq");
    if (groqModel) {
      expect(groqModel.inputPerM).toBeNull();
      expect(groqModel.outputPerM).toBeNull();
    }
  });
});
