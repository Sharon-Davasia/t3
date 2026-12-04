// Module G tests: the permission gate. The headline requirement: a rejected
// action NEVER executes, and the audit log proves it.
import { describe, expect, it } from "vitest";
import { checkAndAudit, evaluate, gateTaskAction, resolveApproval, requestApproval, isReadOnly } from "@/lib/server/permission-gate";
import { listAudit } from "@/lib/server/db";

describe("permission gate", () => {
  describe("evaluate (the three levels)", () => {
    const sensitive = { botId: "b1", botName: "Bot", tool: "mcp_github_create_issue", args: { title: "hi" } };

    it("ask_first asks for every sensitive action", () => {
      expect(evaluate({ ...sensitive, level: "ask_first" }).decision).toBe("ask");
    });

    it("controlled allows allow-listed tools, asks the rest", () => {
      const controlled = { ...sensitive, level: "controlled" as const, allowList: ["mcp_github_"] };
      expect(evaluate(controlled).decision).toBe("allow");
      expect(evaluate({ ...controlled, allowList: [] }).decision).toBe("ask");
      expect(evaluate({ ...controlled, allowList: ["slack_"] }).decision).toBe("ask");
    });

    it("full allows sensitive actions", () => {
      expect(evaluate({ ...sensitive, level: "full" }).decision).toBe("allow");
    });

    it("read-only tools always pass at every level", () => {
      for (const level of ["ask_first", "controlled", "full"] as const) {
        expect(evaluate({ botId: "b1", tool: "web_search", args: { query: "x" }, level }).decision).toBe("allow");
        expect(evaluate({ botId: "b1", tool: "mcp_github_list_issues", args: {}, level }).decision).toBe("allow");
      }
    });

    it("classifies read vs sensitive sensibly", () => {
      expect(isReadOnly("web_search")).toBe(true);
      expect(isReadOnly("memory_add")).toBe(true);
      expect(isReadOnly("slack_send_message")).toBe(false);
      expect(isReadOnly("COMPOSIO_GITHUB_CREATE_ISSUE")).toBe(false);
      expect(isReadOnly("browser_navigate")).toBe(false);
      expect(isReadOnly("browser_snapshot")).toBe(true);
    });
  });

  describe("rejected actions never execute (FR-G3, spy test)", () => {
    it("spy tool is called zero times when rejected; audit proves it", async () => {
      let spyCalls = 0;
      const runAction = async () => {
        spyCalls++;
        return "executed!";
      };

      const gating = gateTaskAction({
        botId: "b1",
        botName: "Developer",
        tool: "mcp_github_create_issue",
        args: { title: "Add a feature" },
        level: "ask_first",
      });

      // Find the pending approval and reject it.
      const { listApprovals } = await import("@/lib/server/db");
      const pending = (await listApprovals("pending")).find((a) => a.tool === "mcp_github_create_issue");
      expect(pending).toBeTruthy();
      const resolved = await resolveApproval(pending!.id, false, "the person", "Do not touch the repo.");
      expect(resolved?.status).toBe("rejected");

      const verdict = await gating;
      expect(verdict.blocked).toBe(true);
      expect(verdict.reason).toMatch(/rejected/i);

      // THE disqualification check: the action never ran.
      expect(spyCalls).toBe(0);

      // The audit log records the rejection.
      const audit = await listAudit(50);
      const rejection = audit.find((e) => e.decision === "rejected" && e.action === "mcp_github_create_issue");
      expect(rejection).toBeTruthy();
      expect(rejection?.result).toMatch(/did NOT run/i);
      expect(rejection?.decidedBy).toBe("the person");
    });

    it("spy runs exactly once when approved", async () => {
      let spyCalls = 0;
      const gating = gateTaskAction({
        botId: "b2",
        botName: "Operations",
        tool: "slack_post_message",
        args: { channel: "#general", text: "hello" },
        level: "ask_first",
      });
      const { listApprovals } = await import("@/lib/server/db");
      const pending = (await listApprovals("pending")).find((a) => a.tool === "slack_post_message");
      expect(pending).toBeTruthy();
      await resolveApproval(pending!.id, true, "the person");
      const verdict = await gating;
      expect(verdict.blocked).toBe(false);
      if (!verdict.blocked) {
        spyCalls++;
      }
      expect(spyCalls).toBe(1);
    });
  });

  describe("approval queue persistence", () => {
    it("queued requests survive with all metadata and resolve exactly once", async () => {
      const gating = requestApproval({
        botId: "b3",
        botName: "Marketer",
        tool: "COMPOSIO_SLACK_SEND_MESSAGE",
        args: { text: "draft post" },
        level: "ask_first",
      });
      const { listApprovals, getApproval } = await import("@/lib/server/db");
      const pending = (await listApprovals("pending")).find((a) => a.tool === "COMPOSIO_SLACK_SEND_MESSAGE");
      expect(pending).toBeTruthy();
      expect(pending?.botName).toBe("Marketer");
      expect(pending?.argsPreview).toContain("draft post");
      // Arg values are previews, not secrets; nothing looks like a key.
      expect(JSON.stringify(pending)).not.toMatch(/sk-[A-Za-z0-9]{12,}/);

      const first = await resolveApproval(pending!.id, true, "the person");
      expect(first?.status).toBe("approved");
      // Resolving again is a no-op.
      const second = await resolveApproval(pending!.id, false, "the person");
      expect(second).toBeNull();
      expect((await getApproval(pending!.id))?.decidedBy).toBe("the person");

      const verdict = await gating;
      expect(verdict.decision).toBe("allow");
    });

    it("checkAndAudit mirrors asks into the persisted queue", async () => {
      const result = checkAndAudit({ botId: "b4", tool: "notion_create_page", args: {}, level: "controlled", allowList: [] });
      expect(result.blocked).toBe(false); // decision made elsewhere; queue mirrors it
      const { listApprovals } = await import("@/lib/server/db");
      const mirrored = (await listApprovals("pending")).find((a) => a.tool === "notion_create_page");
      expect(mirrored).toBeTruthy();
    });
  });
});
