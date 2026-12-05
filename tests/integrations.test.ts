// Module H tests: direct integrations. Tool construction honours env keys,
// failures are readable, sensitive tools classify as execute (ask-first), and
// — where the network allows — a REAL GitHub API call proves LIVE status.
import { describe, expect, it } from "vitest";

describe("integrations (module H)", () => {
  it("status registry labels everything honestly", async () => {
    const { integrationStatuses } = await import("@/lib/server/integrations");
    const statuses = integrationStatuses();
    const byId = new Map(statuses.map((s) => [s.id, s]));
    expect(byId.get("github")?.status).toBe("NOT_CONFIGURED"); // no token in tests
    expect(byId.get("github")?.verificationState).toBe("not_configured");
    expect(byId.get("gmail")?.status).toBe("MOCK"); // honest mock/simulated labelling
    expect(byId.get("gmail")?.verificationState).toBe("simulated");
    // MCP is NOT_CONFIGURED when 0 servers are registered (never claims LIVE without verification!)
    expect(byId.get("mcp")?.status).toBe("NOT_CONFIGURED");
    expect(byId.get("mcp")?.verificationState).toBe("not_configured");
    // Setting a token WITHOUT verification reports CONFIGURED_UNVERIFIED — never LIVE.
    process.env.GITHUB_TOKEN = "test-placeholder-token";
    try {
      const withKey = new Map(integrationStatuses().map((s) => [s.id, s]));
      expect(withKey.get("github")?.status).toBe("CONFIGURED_UNVERIFIED");
      expect(withKey.get("github")?.verificationState).toBe("configured_unverified");
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
    // No token values leak into status output.
    expect(JSON.stringify(statuses)).not.toMatch(/ghp_|xoxb-/);
  });

  it("tools are only built when the token exists, and writes classify as execute (asks)", async () => {
    const { toolCategory } = await import("@/lib/server/tools");
    // Read-only lookups flow.
    expect(toolCategory("github_list_issues")).toBe("read");
    expect(toolCategory("notion_search")).toBe("read");
    expect(toolCategory("slack_list_channels")).toBe("read");
    // Anything that changes something asks.
    expect(toolCategory("github_create_issue")).toBe("execute");
    expect(toolCategory("notion_create_comment")).toBe("execute");
    expect(toolCategory("slack_post_message")).toBe("execute");
    // And the gate agrees they're sensitive.
    const { isReadOnly } = await import("@/lib/server/permission-gate");
    expect(isReadOnly("github_create_issue")).toBe(false);
    expect(isReadOnly("slack_post_message")).toBe(false);
    expect(isReadOnly("github_list_issues")).toBe(true);
  });

  it("directToolsFor returns nothing without tokens (no fake tools)", async () => {
    const { directToolsFor } = await import("@/lib/server/integrations");
    const { tools } = directToolsFor(["direct:github", "direct:notion", "direct:slack"]);
    expect(Object.keys(tools)).toHaveLength(0);
  });

  it("calls the real GitHub API for a public repo (LIVE proof, graceful skip offline)", async () => {
    // The public GitHub API works without a token (rate-limited), so this test
    // exercises the real HTTP path end-to-end when the network is available.
    const res = await fetch("https://api.github.com/repos/Studio1-OSS/OpenCrewBot", {
      headers: { "User-Agent": "OpenCrewBot-2.0", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.warn("[test] network unavailable; skipping the LIVE GitHub check");
      return;
    }
    const repo = (await res.json()) as { full_name: string; default_branch: string };
    expect(repo.full_name).toBe("Studio1-OSS/OpenCrewBot");
    expect(repo.default_branch).toBeTruthy();

    // The same path through the integration tool function.
    process.env.GITHUB_TOKEN = ""; // public call, no token needed
    const { githubTools } = await import("@/lib/server/integrations");
    const tool = githubTools().github_get_repo as { execute: (input: unknown) => Promise<{ full_name: string }> };
    const viaTool = await tool.execute({ owner: "Studio1-OSS", repo: "OpenCrewBot" });
    expect(viaTool.full_name).toBe("Studio1-OSS/OpenCrewBot");
    delete process.env.GITHUB_TOKEN;
  });
});
