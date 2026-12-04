// Real, keyless web tools (module F registry additions). web_fetch does a real
// HTTP GET and extracts readable text. web_search falls back to DuckDuckGo's
// HTML endpoint when no Tavily key is set — a real search over the public web,
// honestly labelled. Both are read-only and flow through the same gate as the
// other lookup tools.
import { InputError } from "./errors";

const TIMEOUT_MS = 20_000;
const MAX_CHARS = 8000;

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  text: string;
  truncated: boolean;
}

/** Strip scripts/styles/tags and collapse whitespace into readable text. */
function extractText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return { title, text: body.slice(0, MAX_CHARS) };
}

export async function fetchUrl(rawUrl: string): Promise<FetchResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new InputError(`"${rawUrl}" is not a URL.`);
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new InputError("Only http(s) URLs can be fetched.");
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; OpenCrewBot-2.0; +https://github.com/Studio1-OSS/OpenCrewBot)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "follow",
  });
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/") && !contentType.includes("json") && !contentType.includes("xml")) {
    return { url: rawUrl, finalUrl: res.url, status: res.status, title: "", text: `(non-HTML response: ${contentType})`, truncated: false };
  }
  const html = await res.text();
  const { title, text } = extractText(html);
  return { url: rawUrl, finalUrl: res.url, status: res.status, title, text, truncated: text.length >= MAX_CHARS };
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** DuckDuckGo's HTML endpoint: a real web search without an API key. */
export async function duckDuckGoSearch(query: string, max = 6): Promise<SearchHit[]> {
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0 (compatible; OpenCrewBot-2.0)",
    },
    body: new URLSearchParams({ q: query }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DuckDuckGo search ${res.status}: ${res.statusText}`);
  const html = await res.text();
  const hits: SearchHit[] = [];
  const linkRe = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets = [...html.matchAll(snippetRe)].map((m) => m[1]);
  let i = 0;
  for (const match of html.matchAll(linkRe)) {
    const raw = match[1];
    // DDG wraps outbound links in /l/?uddg=<urlencoded>
    const unwrapped = raw.match(/uddg=([^&]+)/)?.[1];
    const url = unwrapped ? decodeURIComponent(unwrapped) : raw;
    const title = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const snippet = (snippets[i] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (title && url.startsWith("http")) hits.push({ title, url, snippet });
    i++;
    if (hits.length >= max) break;
  }
  return hits;
}

/** Wikipedia's public search API: a stable, keyless fallback provider. */
export async function wikipediaSearch(query: string, max = 6): Promise<SearchHit[]> {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "search");
  url.searchParams.set("srsearch", query);
  url.searchParams.set("srlimit", String(max));
  url.searchParams.set("format", "json");
  const res = await fetch(url, {
    headers: { "User-Agent": "OpenCrewBot-2.0 (keyless web search fallback)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikipedia search ${res.status}: ${res.statusText}`);
  const json = (await res.json()) as { query?: { search?: Array<{ title: string; snippet: string }> } };
  return (json.query?.search ?? []).map((r) => ({
    title: r.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
    snippet: r.snippet.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
  }));
}

/** Search the public web without a key: try DuckDuckGo, fall back to
 * Wikipedia. Long queries shrink progressively until something matches. */
export async function keylessSearch(query: string, max = 6): Promise<{ provider: string; results: SearchHit[] }> {
  try {
    const results = await duckDuckGoSearch(query, max);
    if (results.length) return { provider: "duckduckgo", results };
  } catch {
    // fall through to Wikipedia
  }
  const words = query.trim().split(/\s+/);
  const attempts = [query, words.slice(0, 5).join(" "), words.slice(0, 3).join(" ")].filter((q) => q.length > 2);
  for (const attempt of [...new Set(attempts)]) {
    const results = await wikipediaSearch(attempt, max).catch(() => []);
    if (results.length) return { provider: "wikipedia", results };
  }
  return { provider: "wikipedia", results: [] };
}
