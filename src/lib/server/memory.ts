// The memory service (Module E). Every scope is one plain Markdown file a
// person can read and edit; nothing is cached — files are re-read fresh from
// disk on every turn so manual user corrections override earlier context
// immediately. All writes are atomic, size-limited, path-safe, secret-redacted,
// and support optimistic revision conflict detection.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage, MemoryFileRecord } from "@/lib/shared/types";
import { DATA_DIR } from "./config";
import { InputError } from "./errors";
import { atomicWriteFile, parseProvenanceEntries, redactSecrets, revisionOf } from "./memory-files";

export type MemoryScope = "user" | "project" | "decisions" | "task-history";

const VALID_SCOPES = new Set<MemoryScope>(["user", "project", "decisions", "task-history"]);

function memoryDir(): string {
  const dir = join(DATA_DIR, "memory");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function scopePath(scope: MemoryScope): string {
  if (!VALID_SCOPES.has(scope)) throw new InputError(`Unknown memory scope "${String(scope)}".`);
  return join(memoryDir(), `${scope}.md`);
}

const SCOPE_TITLES: Record<MemoryScope, string> = {
  user: "User preferences",
  project: "Shared project memory",
  decisions: "Important decisions log",
  "task-history": "Historical task context",
};

export function readScope(scope: MemoryScope): string {
  const path = scopePath(scope);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8");
}

export function readScopeMeta(scope: MemoryScope): MemoryFileRecord {
  const path = scopePath(scope);
  const content = existsSync(path) ? readFileSync(path, "utf8") : "";
  const updatedAt = existsSync(path) ? statSync(path).mtime.toISOString() : undefined;
  return {
    scope,
    label: SCOPE_TITLES[scope],
    kind: "shared",
    path,
    content,
    revision: revisionOf(content),
    bytes: Buffer.byteLength(content, "utf8"),
    updatedAt,
    entries: parseProvenanceEntries(content),
  };
}

export function writeScope(scope: MemoryScope, content: string, expectedRevision?: string): string {
  const normalized = content.endsWith("\n") || content === "" ? content : `${content}\n`;
  return atomicWriteFile(memoryDir(), scopePath(scope), normalized, { expectedRevision, redact: true }).content;
}

export function writeScopeWithMeta(scope: MemoryScope, content: string, expectedRevision?: string): MemoryFileRecord {
  const normalized = content.endsWith("\n") || content === "" ? content : `${content}\n`;
  const path = scopePath(scope);
  const saved = atomicWriteFile(memoryDir(), path, normalized, { expectedRevision, redact: true });
  return {
    scope,
    label: SCOPE_TITLES[scope],
    kind: "shared",
    path,
    content: saved.content,
    revision: saved.revision,
    bytes: saved.bytes,
    updatedAt: saved.updatedAt,
    entries: parseProvenanceEntries(saved.content),
  };
}

export interface RememberInput {
  scope: MemoryScope;
  title: string;
  fact: string;
  why: string;
  /** "user", a task id, or an agent id — who/what produced this memory. */
  source: string;
  /** Optional related task/run/conversation reference for provenance. */
  related?: string;
  when?: string;
}

/** Append one provenance entry atomically in the standard Markdown format. */
export function remember(input: RememberInput): string {
  const when = input.when ?? new Date().toISOString();
  const entry = [
    `## ${redactSecrets(input.title.slice(0, 120).trim())}`,
    `- remembered: ${redactSecrets(input.fact.trim())}`,
    `- when: ${when}`,
    `- why: ${redactSecrets(input.why.trim()) || "not given"}`,
    `- source: ${input.source}`,
    ...(input.related ? [`- related: ${input.related}`] : []),
  ].join("\n");
  const path = scopePath(input.scope);
  const existing = existsSync(path) ? readFileSync(path, "utf8").trimEnd() : `# ${SCOPE_TITLES[input.scope]}`;
  const next = `${existing}\n\n${entry}\n`;
  atomicWriteFile(memoryDir(), path, next, { redact: true });
  return entry.trim();
}

/** The slice of a scope that fits a prompt: relevance-ranked when a query is
 * supplied, otherwise newest entries first, capped cleanly to save tokens. */
const PROMPT_CHARS = 1800;

function queryKeywords(query?: string): string[] {
  if (!query) return [];
  const stop = new Set(["this", "that", "with", "from", "have", "will", "your", "about", "into", "their", "what", "when", "where", "which", "please", "should", "could", "would", "task", "output"]);
  return [...new Set((query.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !stop.has(w)))].slice(0, 16);
}

function recentEntries(content: string, maxChars = PROMPT_CHARS, query?: string): string {
  if (!content.trim() || maxChars <= 0) return "";
  const sections = content.split(/\n(?=## )/);
  const header = sections[0].startsWith("#") && !sections[0].startsWith("## ") ? `${sections[0].trim()}\n` : "";
  const entries = sections.filter((s) => s.startsWith("## "));
  if (!entries.length) {
    // Plain user-edited bullet list without `## ` headings (preserve fresh manual edits!).
    const clean = content.trim();
    return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars).trimEnd()}\n… [trimmed]`;
  }

  const keywords = queryKeywords(query);
  // Always keep newest entry + prioritize keyword-relevant entries when query is provided.
  const ranked = entries.map((entry, idx) => {
    const recencyRank = idx / Math.max(1, entries.length);
    const lower = entry.toLowerCase();
    const hits = keywords.reduce((n, kw) => n + (lower.includes(kw) ? 1 : 0), 0);
    const isNewest = idx === entries.length - 1 ? 1 : 0;
    return { entry, idx, score: hits * 3 + isNewest * 1.5 + recencyRank };
  });
  ranked.sort((a, b) => (keywords.length ? b.score - a.score : b.idx - a.idx));

  const chosen: Array<{ entry: string; idx: number }> = [];
  let used = header.length;
  for (const r of ranked) {
    if (used + r.entry.length + 2 > maxChars) {
      if (chosen.length === 0 && maxChars > 140) {
        chosen.push({ entry: `${r.entry.slice(0, Math.max(100, maxChars - header.length - 16)).trimEnd()}\n…`, idx: r.idx });
      }
      continue;
    }
    chosen.push({ entry: r.entry, idx: r.idx });
    used += r.entry.length + 2;
  }
  chosen.sort((a, b) => a.idx - b.idx);
  return `${header}${chosen.map((c) => c.entry).join("\n\n")}`.trim();
}

export interface MemoryPromptLimits {
  query?: string;
  userChars?: number;
  projectChars?: number;
  decisionsChars?: number;
  taskHistoryChars?: number;
}

export function memoryForPrompt(limits?: MemoryPromptLimits): { user: string; project: string; decisions: string; taskHistory: string } {
  const q = limits?.query;
  return {
    // User formatting/currency preferences are always kept newest-first so manual edits apply immediately.
    user: recentEntries(readScope("user"), limits?.userChars ?? 1200),
    project: recentEntries(readScope("project"), limits?.projectChars ?? 1400, q),
    decisions: recentEntries(readScope("decisions"), limits?.decisionsChars ?? 900, q),
    taskHistory: recentEntries(readScope("task-history"), limits?.taskHistoryChars ?? 600, q),
  };
}

export function listMemoryFiles(): MemoryFileRecord[] {
  return (["user", "project", "decisions", "task-history"] as MemoryScope[]).map((scope) => readScopeMeta(scope));
}

// ── task history (Module E): one provenance entry per finished run/task ─

export function recordTaskHistory(runId: string, title: string, outcome: string, detail?: string): void {
  remember({
    scope: "task-history",
    title,
    fact: detail ?? outcome,
    why: `run ${runId} finished with ${outcome}`,
    source: `run-${runId}`,
    related: `run:${runId}`,
  });
}

/** Record a decision someone (person or agent) made, for future runs. */
export function recordDecision(title: string, decision: string, why: string, source: string, related?: string): void {
  remember({ scope: "decisions", title, fact: decision, why, source, related });
}

/** Extract explicit user preferences from a chat message ("remember that …"). */
export async function captureMemoryFromMessage(message: ChatMessage): Promise<void> {
  if (message.role !== "user") return;
  const text = message.parts
    .filter((p) => p.kind === "text")
    .map((p) => (p as { text: string }).text)
    .join(" ");
  const match = text.match(/\bremember(?: that)?\s+(.+?)(?:[.!\n]|$)/i);
  if (match && match[1].trim().length >= 3) {
    remember({
      scope: "user",
      title: match[1].trim().slice(0, 80),
      fact: match[1].trim(),
      why: "asked directly in chat",
      source: "user",
      related: message.conversationId,
    });
  }
}
