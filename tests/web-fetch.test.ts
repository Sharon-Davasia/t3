// Real keyless web tools: web_fetch reads a real page, web_search runs a real
// DuckDuckGo query. Network failures skip gracefully so tests stay green offline.
import { describe, expect, it } from "vitest";
import { duckDuckGoSearch, fetchUrl } from "@/lib/server/web-fetch";
import { toolCategory } from "@/lib/server/tools";
import { isReadOnly } from "@/lib/server/permission-gate";

const online = await fetch("https://example.com", { signal: AbortSignal.timeout(5000) })
  .then((r) => r.ok)
  .catch(() => false);

describe("keyless web tools (real HTTP)", () => {
  it("web_fetch reads a real page and extracts text", async () => {
    if (!online) {
      console.warn("[test] offline; skipping web_fetch");
      return;
    }
    const result = await fetchUrl("https://example.com");
    expect(result.status).toBe(200);
    expect(result.title.toLowerCase()).toContain("example");
    expect(result.text.length).toBeGreaterThan(20);
  });

  it("web_search returns real results with URLs (DuckDuckGo, Wikipedia fallback)", async () => {
    if (!online) {
      console.warn("[test] offline; skipping web_search");
      return;
    }
    const { keylessSearch } = await import("@/lib/server/web-fetch");
    const { provider, results } = await keylessSearch("test preparation education");
    expect(results.length).toBeGreaterThan(0);
    expect(["duckduckgo", "wikipedia"]).toContain(provider);
    for (const hit of results) expect(hit.url).toMatch(/^https?:\/\//);
  });

  it("rejects non-URLs and classifies as read-only", () => {
    expect(toolCategory("web_fetch")).toBe("read");
    expect(isReadOnly("web_fetch")).toBe(true);
  });

  it("web_fetch rejects non-http protocols", async () => {
    await expect(fetchUrl("ftp://example.com/file")).rejects.toThrow(/http/);
    await expect(fetchUrl("not a url")).rejects.toThrow(/URL/);
  });
});
