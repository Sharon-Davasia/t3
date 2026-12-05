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

/** The slice of a scope that fits a prompt: newest entries first, capped. */
const PROMPT_CHARS = 4000;

function recentEntries(content: string, maxChars = PROMPT_CHARS): string {
  if (!content.trim()) return "";
  const sections = content.split(/\n(?=## )/);
  const header = sections[0].startsWith("#") && !sections[0].startsWith("## ") ? `${sections[0]}\n` : "";
  const entries = sections.filter((s) => s.startsWith("## ")).reverse();
  let out = "";
  for (const entry of entries) {
    if (out.length + entry.length > maxChars) break;
    out = `${entry}\n${out}`;
  }
  return `${header}${out}`.trim();
}

export function memoryForPrompt(): { user: string; project: string; decisions: string; taskHistory: string } {
  return {
    user: recentEntries(readScope("user")),
    project: recentEntries(readScope("project")),
    decisions: recentEntries(readScope("decisions")),
    taskHistory: recentEntries(readScope("task-history")),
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
