import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { executeAuthorized } from "@/lib/server/permission-gate";
import {
  githubInspectRepo,
  integrationStatusesAsync,
  notionAppendTextBlock,
  notionReadPage,
  verifyIntegration,
  type IntegrationStatus,
} from "@/lib/server/integrations";
import { listServers, permittedMcpRoots } from "@/lib/server/mcp-servers";
import { keys } from "@/lib/server/config";

const VALID_INTEGRATIONS: ReadonlySet<string> = new Set([
  "github",
  "notion",
  "slack",
  "composio",
  "mcp",
  "tavily",
  "browserbase",
]);

/** Integration Manager status: honest 7-state lifecycle (never claims LIVE
 * from env key presence alone — uses real read-only verification records). */
export async function GET() {
  return handle(async () => ({
    integrations: await integrationStatusesAsync(),
    mcpServers: await listServers(),
    permittedMcpRoots: permittedMcpRoots(),
    keys: {
      nebius: keys.nebius(),
      tavily: keys.tavily(),
      browserbase: keys.browserbase(),
      jev: keys.jev(),
      composio: keys.composio(),
    },
  }));
}

/** Direct integration actions:
 * - action: "verify" -> runs read-only live verification probe & persists timestamped state.
 * - integration: "github", action: "inspect" -> read-only repo inspection (issues, files, metadata).
 * - integration: "notion", action: "read" | "append" -> routed through `executeAuthorized()` so
 *   writes are bound to exact argsHash, require human approval, consume once, and audit real outcomes. */
export async function POST(request: Request) {
  return handle(async () => {
    const { integration, action, pageId, text, timeoutMs, owner, repo, path, approvalId } = await body<{
      integration?: string;
      action?: string;
      pageId?: string;
      text?: string;
      timeoutMs?: number;
      owner?: string;
      repo?: string;
      path?: string;
      approvalId?: string;
    }>(request);

    if (!integration || !VALID_INTEGRATIONS.has(integration)) {
      throw new InputError(`integration must be one of: ${[...VALID_INTEGRATIONS].join(", ")}.`);
    }

    if (action === "verify") {
      const status = await verifyIntegration(integration as IntegrationStatus["id"]);
      return { action: "verify", status, integrations: await integrationStatusesAsync() };
    }

    if (integration === "github" && action === "inspect") {
      const o = owner?.trim();
      const r = repo?.trim();
      if (!o || !r) throw new InputError("owner and repo are required for GitHub inspect.");
      const auth = await executeAuthorized(
        {
          botName: "Developer",
          tool: "github_get_repo",
          args: { owner: o, repo: r, path: path ?? "" },
          destination: `github:${o}/${r}`,
          level: "controlled",
          allowList: [],
        },
        () => githubInspectRepo(o, r, path ?? ""),
      );
      if (!auth.ok) return { action: "inspect", blocked: true, reason: auth.reason, approvalId: auth.approvalId };
      return { action: "inspect", blocked: false, data: auth.value };
    }

    if (integration === "notion") {
      const target = (pageId ?? process.env.NOTION_PAGE_ID ?? "").trim();
      if (!target) throw new InputError("pageId (or NOTION_PAGE_ID) is required.");
      if (action === "read") {
        const auth = await executeAuthorized(
          {
            botName: "Operations",
            tool: "notion_get_page",
            args: { pageId: target },
            destination: `notion:${target}`,
            level: "controlled",
            allowList: [],
          },
          () => notionReadPage(target),
        );
        if (!auth.ok) return { action: "read", blocked: true, reason: auth.reason };
        return { action: "read", snapshot: auth.value };
      }
      if (action === "append") {
        if (!text?.trim()) throw new InputError("text is required for append.");
        const auth = await executeAuthorized(
          {
            botName: "Operations",
            tool: "notion_append_block",
            args: { pageId: target, text },
            destination: `notion:${target}`,
            level: "ask_first",
            allowList: [],
            timeoutMs,
          },
          () => notionAppendTextBlock(target, text),
          { approvalId },
        );
        if (!auth.ok) {
          return { action: "append", blocked: true, reason: auth.reason, approvalId: auth.approvalId };
        }
        return { action: "append", blocked: false, approvalId: auth.approvalId, ...auth.value };
      }
      throw new InputError("For Notion, action must be 'verify', 'read', or 'append'.");
    }

    throw new InputError("Unsupported action for this integration.");
  });
}
