import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { gateTaskAction } from "@/lib/server/permission-gate";
import { integrationStatuses, notionAppendTextBlock, notionReadPage } from "@/lib/server/integrations";
import { listServers } from "@/lib/server/mcp-servers";
import { keys } from "@/lib/server/config";

/** Integration Manager status: every integration and whether it is LIVE
 * (real API calls), NOT_CONFIGURED (real code, missing token) or MOCK. */
export async function GET() {
  return handle(async () => ({
    integrations: integrationStatuses(),
    mcpServers: await listServers(),
    keys: {
      nebius: keys.nebius(),
      tavily: keys.tavily(),
      browserbase: keys.browserbase(),
      jev: keys.jev(),
      composio: keys.composio(),
    },
  }));
}

/** Direct integration actions. Reads flow through the gate's read path;
 * writes park in the approval queue and only execute once approved. */
export async function POST(request: Request) {
  return handle(async () => {
    const { integration, action, pageId, text, timeoutMs } = await body<{
      integration?: string;
      action?: string;
      pageId?: string;
      text?: string;
      timeoutMs?: number;
    }>(request);
    if (integration !== "notion") throw new InputError("integration must be 'notion'.");
    const target = pageId ?? process.env.NOTION_PAGE_ID ?? "";
    if (!target) throw new InputError("pageId (or NOTION_PAGE_ID) is required.");
    if (action === "read") {
      const snapshot = await notionReadPage(target);
      return { action: "read", snapshot };
    }
    if (action === "append") {
      if (!text?.trim()) throw new InputError("text is required for append.");
      const gate = await gateTaskAction(
        { botName: "Operations", tool: "notion_append_block", args: { pageId: target, text }, level: "ask_first", allowList: [], timeoutMs },
      );
      if (gate.blocked) return { action: "append", blocked: true, reason: gate.reason, approvalId: gate.approvalId };
      const result = await notionAppendTextBlock(target, text);
      return { action: "append", blocked: false, ...result };
    }
    throw new InputError("action must be 'read' or 'append'.");
  });
}
