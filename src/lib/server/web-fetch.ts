// Real, keyless public web research tools (Module F).
// Enforces SSRF / safe URL validation (blocking loopback, private RFC1918,
// link-local cloud metadata, and non-http(s) protocols), records access dates
// and source excerpts, and surfaces access failures / paywall 401-403 honestly.
import { isIP } from "node:net";
import { InputError } from "./errors";

const TIMEOUT_MS = 20_000;
const DEFAULT_MAX_CHARS = 2800;
const DEFAULT_MAX_SEARCH_RESULTS = 4;
const HARD_MAX_SEARCH_RESULTS = 6;
const MAX_SNIPPET_CHARS = 220;
const MAX_REDIRECTS = 5;

export function webFetchMaxChars(): number {
  const n = Number(process.env.NEXORA_WEB_FETCH_MAX_CHARS || DEFAULT_MAX_CHARS);
  if (!Number.isFinite(n) || n < 300) return DEFAULT_MAX_CHARS;
  return Math.min(Math.floor(n), 20_000);
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  text: string;
  excerpt: string;
  accessedAt: string;
  contentType: string;
  truncated: boolean;
  accessDenied?: boolean;
  insufficientEvidence?: boolean;
  note?: string;
}

function isPrivateIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    clean === "localhost" ||
    clean === "localhost.localdomain" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".internal") ||
    clean === "metadata.google.internal"
  ) {
    return true;
  }
  const kind = isIP(clean);
  if (kind === 4) {
    const parts = clean.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
  }
  if (kind === 6) {
    if (clean === "::1" || clean === "::" || clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) {
      return true;
    }
    if (clean.startsWith("::ffff:")) return isPrivateIp(clean.slice("::ffff:".length));
  }
  return false;
}

/** Validate a URL is public http(s) and does not target loopback/private/metadata addresses. */
export function assertSafePublicUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new InputError(`"${rawUrl}" is not a valid URL.`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new InputError("Only http(s) URLs can be fetched.");
  }
  if (url.username || url.password) {
    throw new InputError("URLs containing embedded credentials are blocked.");
  }
  if (isPrivateIp(url.hostname)) {
    throw new InputError(`Blocked fetch to private, loopback, or internal host "${url.hostname}".`);
  }
  return url;
}

/** Strip scripts/styles/tags and collapse whitespace into bounded readable text. */
function extractText(html: string, maxChars: number): { title: string; text: string; truncated: boolean; originalChars: number } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 180) : "";
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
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
  const truncated = body.length > maxChars;
  const text = truncated ? body.slice(0, maxChars).replace(/\s+\S*$/, "") : body;
  return { title, text, truncated, originalChars: body.length };
}

export async function fetchUrl(rawUrl: string, options?: { maxChars?: number }): Promise<FetchResult> {
  let current = assertSafePublicUrl(rawUrl);
  const accessedAt = new Date().toISOString();
  let res: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await fetch(current, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; Nexora-OpenCrewBot/2.0; +https://github.com/Studio1-OSS/OpenCrewBot)" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) break;
      current = assertSafePublicUrl(new URL(loc, current).toString());
      continue;
    }
    break;
  }
  if (!res) throw new Error("Failed to fetch URL.");

  const finalUrl = current.toString();
  const contentType = res.headers.get("content-type") ?? "";
  if (res.status === 401 || res.status === 403 || res.status === 402) {
    return {
      url: rawUrl,
      finalUrl,
      status: res.status,
      title: "",
      text: "",
      excerpt: "",
      accessedAt,
      contentType,
      truncated: false,
      accessDenied: true,
      insufficientEvidence: true,
      note: `Access restricted (HTTP ${res.status}). Nexora does not bypass authentication, paywalls, or access controls.`,
    };
  }
  if (!res.ok) {
    return {
      url: rawUrl,
      finalUrl,
      status: res.status,
      title: "",
      text: "",
      excerpt: "",
      accessedAt,
      contentType,
      truncated: false,
      insufficientEvidence: true,
      note: `HTTP ${res.status} (${res.statusText || "request failed"}). Source could not be verified.`,
    };
  }
  if (!contentType.includes("text/") && !contentType.includes("json") && !contentType.includes("xml")) {
    return {
      url: rawUrl,
      finalUrl,
      status: res.status,
      title: "",
      text: `(non-HTML response: ${contentType})`,
      excerpt: "",
      accessedAt,
      contentType,
      truncated: false,
      insufficientEvidence: true,
    };
  }
  const html = await res.text();
  const cap = options?.maxChars ? Math.max(300, Math.min(options.maxChars, 20_000)) : webFetchMaxChars();
  const { title, text, truncated, originalChars } = extractText(html, cap);
  const excerpt = text.slice(0, 260);
  const insufficientEvidence = text.length < 40;
  return {
    url: rawUrl,
    finalUrl,
    status: res.status,
    title,
    text,
    excerpt,
    accessedAt,
    contentType,
    truncated,
    insufficientEvidence,
    ...(insufficientEvidence
      ? { note: "Very little readable text returned (page may require JavaScript or login)." }
      : truncated
        ? { note: `Compacted to ${text.length} of ${originalChars} chars to preserve inference token budget.` }
        : {}),
  };
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  accessedAt: string;
}

/** DuckDuckGo's HTML endpoint: a real web search without an API key. */
export async function duckDuckGoSearch(query: string, max = DEFAULT_MAX_SEARCH_RESULTS): Promise<SearchHit[]> {
  const limit = Math.max(1, Math.min(max, HARD_MAX_SEARCH_RESULTS));
  const accessedAt = new Date().toISOString();
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0 (compatible; Nexora-OpenCrewBot/2.0)",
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
    const unwrapped = raw.match(/uddg=([^&]+)/)?.[1];
    const url = unwrapped ? decodeURIComponent(unwrapped) : raw;
    const title = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
    const snippet = (snippets[i] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET_CHARS);
    if (title && url.startsWith("http")) {
      try {
        assertSafePublicUrl(url);
        hits.push({ title, url, snippet, accessedAt });
      } catch {
        // skip unsafe URLs
      }
    }
    i++;
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Wikipedia's public search API: a stable, keyless fallback provider. */
export async function wikipediaSearch(query: string, max = DEFAULT_MAX_SEARCH_RESULTS): Promise<SearchHit[]> {
  const limit = Math.max(1, Math.min(max, HARD_MAX_SEARCH_RESULTS));
  const accessedAt = new Date().toISOString();
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "search");
  url.searchParams.set("srsearch", query);
  url.searchParams.set("srlimit", String(limit));
  url.searchParams.set("format", "json");
  const res = await fetch(url, {
    headers: { "User-Agent": "Nexora-OpenCrewBot/2.0 (keyless public search fallback)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikipedia search ${res.status}: ${res.statusText}`);
  const json = (await res.json()) as { query?: { search?: Array<{ title: string; snippet: string }> } };
  return (json.query?.search ?? []).slice(0, limit).map((r) => ({
    title: r.title.slice(0, 140),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
    snippet: r.snippet.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET_CHARS),
    accessedAt,
  }));
}

/** Search the public web without a key: try DuckDuckGo, fall back to Wikipedia.
 * Never fabricates results when offline or when no sources match. */
export async function keylessSearch(
  query: string,
  max = DEFAULT_MAX_SEARCH_RESULTS,
): Promise<{ provider: string; accessedAt: string; results: SearchHit[]; insufficientEvidence: boolean; error?: string }> {
  const limit = Math.max(1, Math.min(max, HARD_MAX_SEARCH_RESULTS));
  const accessedAt = new Date().toISOString();
  const errors: string[] = [];
  try {
    const results = await duckDuckGoSearch(query, limit);
    if (results.length) return { provider: "duckduckgo", accessedAt, results, insufficientEvidence: false };
  } catch (err) {
    errors.push(`duckduckgo: ${err instanceof Error ? err.message : String(err)}`);
  }
  const words = query.trim().split(/\s+/);
  const attempts = [query, words.slice(0, 5).join(" "), words.slice(0, 3).join(" ")].filter((q) => q.length > 2);
  for (const attempt of [...new Set(attempts)]) {
    try {
      const results = await wikipediaSearch(attempt, limit);
      if (results.length) return { provider: "wikipedia", accessedAt, results, insufficientEvidence: false };
    } catch (err) {
      errors.push(`wikipedia: ${err instanceof Error ? err.message : String(err)}`);
      break;
    }
  }
  return {
    provider: errors.length ? "unavailable" : "wikipedia",
    accessedAt,
    results: [],
    insufficientEvidence: true,
    ...(errors.length ? { error: errors.join("; ").slice(0, 240) } : {}),
  };
}
