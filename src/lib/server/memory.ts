// The memory service (PRD module E). Every scope is one plain Markdown file
// a person can open and edit; nothing is cached — files are re-read on every
// run, so manual edits take effect on the next prompt (FR-E3). Each entry
// carries provenance: what was remembered, when, why, and by whom (FR-E2).
// Scopes (FR-E1): agent, room, project, user, decisions, task history.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage } from "@/lib/shared/types";
import { DATA_DIR } from "./config";
import { redactSecrets } from "./memory-files";

export type MemoryScope = "user" | "project" | "decisions" | "task-history";

const MEMORY_DIR = join(DATA_DIR, "memory");

export function scopePath(scope: MemoryScope): string {
  mkdirSync(MEMORY_DIR, { recursive: true });
  return join(MEMORY_DIR, `${scope}.md`);
}

const SCOPE_TITLES: Record<MemoryScope, string> = {
  user: "The person's preferences",
  project: "Project context",
  decisions: "Decisions log",
  "task-history": "Task history highlights",
};

export function readScope(scope: MemoryScope): string {
  const path = scopePath(scope);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8");
}

export function writeScope(scope: MemoryScope, content: string): string {
  const clean = redactSecrets(content);
  writeFileSync(scopePath(scope), clean.endsWith("\n") ? clean : `${clean}\n`, "utf8");
  return clean;
}

export interface RememberInput {
  scope: MemoryScope;
  title: string;
  fact: string;
  why: string;
  /** "user", a task id, or an agent id — who/what produced this memory. */
  source: string;
  when?: string;
}

/** Append one provenance entry in the standard format (CLAUDE.md). */
export function remember(input: RememberInput): string {
  const when = input.when ?? new Date().toISOString();
  const entry = [
    "",
    `## ${input.title.slice(0, 120).trim()}`,
    `- remembered: ${redactSecrets(input.fact.trim())}`,
    `- when: ${when}`,
    `- why: ${redactSecrets(input.why.trim()) || "not given"}`,
    `- source: ${input.source}`,
  ].join("\n");
  const path = scopePath(input.scope);
  mkdirSync(MEMORY_DIR, { recursive: true });
  if (!existsSync(path)) writeFileSync(path, `# ${SCOPE_TITLES[input.scope]}\n`, "utf8");
  appendFileSync(path, `${entry}\n`, "utf8");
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

export function listMemoryFiles(): Array<{ scope: string; path: string; content: string }> {
  const files: Array<{ scope: string; path: string; content: string }> = [];
  for (const scope of ["user", "project", "decisions", "task-history"] as MemoryScope[]) {
    files.push({ scope, path: scopePath(scope), content: readScope(scope) });
  }
  return files;
}

// ── task history (FR-E1): one provenance line per finished run/task ─────

export function recordTaskHistory(runId: string, title: string, outcome: string, detail?: string): void {
  remember({
    scope: "task-history",
    title,
    fact: detail ?? outcome,
    why: `run ${runId} finished with ${outcome}`,
    source: `run-${runId}`,
  });
}

/** Record a decision someone (person or agent) made, for future runs. */
export function recordDecision(title: string, decision: string, why: string, source: string): void {
  remember({ scope: "decisions", title, fact: decision, why, source });
}

/** Extract user preferences from a chat message ("remember that I like…"). */
export async function captureMemoryFromMessage(message: ChatMessage): Promise<void> {
  if (message.role !== "user") return;
  const text = message.parts
    .filter((p) => p.kind === "text")
    .map((p) => (p as { text: string }).text)
    .join(" ");
  const match = text.match(/remember(?: that)? (.+?)(?:\.|$)/i);
  if (match) {
    remember({ scope: "user", title: match[1].slice(0, 80), fact: match[1], why: "asked directly in chat", source: "user" });
  }
}
