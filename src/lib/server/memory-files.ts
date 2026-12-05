// Safe, atomic Markdown memory persistence (Module E).
// Individual agent memory: data/workspaces/<botId>/MEMORY.md
// Shared room memory:      data/workspaces/rooms/<roomId>.md
// Enforces path traversal protection, size limits, secret redaction, atomic
// tmp+rename writes, and SHA-256 revision tokens for concurrent-edit detection.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { MemoryProvenanceEntry } from "@/lib/shared/types";
import { WORKSPACES_DIR } from "./config";
import { ConflictError, InputError } from "./errors";

/** How much of MEMORY.md goes into the prompt. The file itself can be longer. */
export const MEMORY_PROMPT_LIMIT = { lines: 200, bytes: 16 * 1024 };

/** Hard write limit per memory file to prevent unbounded disk/prompt growth. */
export const MAX_MEMORY_FILE_BYTES = 256 * 1024;

function assertInside(baseDir: string, targetPath: string): string {
  const base = resolve(baseDir);
  const full = resolve(targetPath);
  if (full !== base && !full.startsWith(`${base}${sep}`)) {
    throw new InputError("Blocked unsafe memory path (path traversal detected).");
  }
  return full;
}

function safeId(raw: string, label: string): string {
  if (!raw || raw.includes("..") || raw.includes("/") || raw.includes("\\")) {
    throw new InputError(`Invalid ${label} identifier.`);
  }
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!clean || clean !== raw) {
    throw new InputError(`Invalid ${label} identifier.`);
  }
  return clean;
}

export function revisionOf(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16);
}

/** Atomic file write inside a validated directory with size limit and optional conflict detection. */
export function atomicWriteFile(
  baseDir: string,
  targetPath: string,
  content: string,
  options?: { expectedRevision?: string; redact?: boolean },
): { content: string; revision: string; bytes: number; updatedAt: string } {
  const full = assertInside(baseDir, targetPath);
  const clean = options?.redact === false ? content : redactSecrets(content);
  const bytes = Buffer.byteLength(clean, "utf8");
  if (bytes > MAX_MEMORY_FILE_BYTES) {
    throw new InputError(`Memory file exceeds the ${Math.round(MAX_MEMORY_FILE_BYTES / 1024)} KB size limit (${Math.round(bytes / 1024)} KB).`);
  }
  if (options?.expectedRevision) {
    const current = existsSync(full) ? readFileSync(full, "utf8") : "";
    const curRev = revisionOf(current);
    if (curRev !== options.expectedRevision) {
      throw new ConflictError(
        "This memory file was modified by another edit or agent turn. Reload the latest version before saving.",
        curRev,
      );
    }
  }
  const nonce = randomBytes(4).toString("hex");
  const tmp = assertInside(baseDir, `${full}.${process.pid}.${nonce}.tmp`);
  writeFileSync(tmp, clean, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, full);
  const stat = statSync(full);
  return {
    content: clean,
    revision: revisionOf(clean),
    bytes,
    updatedAt: stat.mtime.toISOString(),
  };
}

export function workspaceDir(botId: string): string {
  const id = safeId(botId, "agent");
  const dir = assertInside(WORKSPACES_DIR, join(WORKSPACES_DIR, id));
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ── room shared memory (Module C/E): one file per room, read fresh every run ─

export function roomMemoryPath(roomId: string): string {
  const id = safeId(roomId, "room");
  const dir = assertInside(WORKSPACES_DIR, join(WORKSPACES_DIR, "rooms"));
  mkdirSync(dir, { recursive: true });
  return assertInside(dir, join(dir, `${id}.md`));
}

export function readRoomMemory(roomId: string): string {
  const path = roomMemoryPath(roomId);
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

export function readRoomMemoryMeta(roomId: string): {
  path: string;
  content: string;
  revision: string;
  bytes: number;
  updatedAt?: string;
  entries: MemoryProvenanceEntry[];
} {
  const path = roomMemoryPath(roomId);
  const content = existsSync(path) ? readFileSync(path, "utf8") : "";
  const updatedAt = existsSync(path) ? statSync(path).mtime.toISOString() : undefined;
  return {
    path,
    content,
    revision: revisionOf(content),
    bytes: Buffer.byteLength(content, "utf8"),
    updatedAt,
    entries: parseProvenanceEntries(content),
  };
}

export function writeRoomMemory(roomId: string, content: string, expectedRevision?: string): { content: string; revision: string; bytes: number; updatedAt: string } {
  const path = roomMemoryPath(roomId);
  const normalized = content.endsWith("\n") || content === "" ? content : `${content}\n`;
  return atomicWriteFile(WORKSPACES_DIR, path, normalized, { expectedRevision, redact: true });
}

export function appendRoomMemory(roomId: string, note: string, why: string, source: string, related?: string): string {
  const existing = readRoomMemory(roomId);
  const entry = [
    `## ${redactSecrets(note.trim()).slice(0, 100).replace(/\n+/g, " ")}`,
    `- remembered: ${redactSecrets(note.trim()).replace(/\n+/g, " ")}`,
    `- when: ${new Date().toISOString()}`,
    `- why: ${redactSecrets(why.trim()) || "shared room context"}`,
    `- source: ${source}`,
    ...(related ? [`- related: ${related}`] : []),
  ].join("\n");
  const next = existing ? `${existing}\n\n${entry}\n` : `# Shared room memory\n\n${entry}\n`;
  return writeRoomMemory(roomId, next).content;
}

// ── individual agent memory ─────────────────────────────────────────────

export function memoryPath(botId: string): string {
  return assertInside(WORKSPACES_DIR, join(workspaceDir(botId), "MEMORY.md"));
}

export function readMemory(botId: string): string {
  const path = memoryPath(botId);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export function readMemoryMeta(botId: string): {
  path: string;
  content: string;
  revision: string;
  bytes: number;
  updatedAt?: string;
  entries: MemoryProvenanceEntry[];
} {
  const path = memoryPath(botId);
  const content = existsSync(path) ? readFileSync(path, "utf8") : "";
  const updatedAt = existsSync(path) ? statSync(path).mtime.toISOString() : undefined;
  return {
    path,
    content,
    revision: revisionOf(content),
    bytes: Buffer.byteLength(content, "utf8"),
    updatedAt,
    entries: parseProvenanceEntries(content),
  };
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk|tvly|ak|ghp|gho|ghu|ghs|ghr|gsk|ntn|secret|xox[abprs])[-_][A-Za-z0-9_-]{10,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /"(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token|authorization)"\s*:\s*"[^"]{4,}"/gi,
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token|token)\s*[:=]\s*[^\s,;}"']+/gi,
];

/** Redact tokens, API keys, passwords and private keys from memory, previews and logs. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (m) => `«redacted ${m.length} chars»`);
  }
  return out;
}

export function writeMemory(botId: string, content: string, expectedRevision?: string): string {
  const path = memoryPath(botId);
  return atomicWriteFile(WORKSPACES_DIR, path, content, { expectedRevision, redact: true }).content;
}

export function writeMemoryWithMeta(
  botId: string,
  content: string,
  expectedRevision?: string,
): { content: string; revision: string; bytes: number; updatedAt: string; entries: MemoryProvenanceEntry[] } {
  const saved = atomicWriteFile(WORKSPACES_DIR, memoryPath(botId), content, { expectedRevision, redact: true });
  return { ...saved, entries: parseProvenanceEntries(saved.content) };
}

export function deleteWorkspace(botId: string): void {
  rmSync(workspaceDir(botId), { recursive: true, force: true });
}

/** The slice of MEMORY.md that loads fresh from disk into the prompt, and whether it was cut. */
export function memoryForPrompt(botId: string): { text: string; truncated: boolean } {
  const full = readMemory(botId);
  let text = full.split("\n").slice(0, MEMORY_PROMPT_LIMIT.lines).join("\n");
  if (Buffer.byteLength(text) > MEMORY_PROMPT_LIMIT.bytes) {
    text = Buffer.from(text).subarray(0, MEMORY_PROMPT_LIMIT.bytes).toString("utf8");
  }
  return { text: text.trim(), truncated: text.length < full.trimEnd().length };
}

/** Append one provenance entry (Module E format) to a bot's MEMORY.md. */
export function appendMemory(botId: string, note: string, section?: string, why?: string, related?: string): string {
  const entry = [
    `## ${note.trim().slice(0, 100).replace(/\n+/g, " ")}`,
    `- remembered: ${note.trim().replace(/\n+/g, " ")}`,
    `- when: ${new Date().toISOString()}`,
    `- why: ${why?.trim() || "the agent saved it while working"}`,
    `- source: agent-${botId}`,
    ...(related ? [`- related: ${related}`] : []),
  ].join("\n");
  let content = readMemory(botId).trimEnd();
  if (section) {
    const heading = `## ${section.trim()}`;
    const idx = content.split("\n").findIndex((l) => l.trim().toLowerCase() === heading.toLowerCase());
    if (idx >= 0) {
      const lines = content.split("\n");
      let end = idx + 1;
      while (end < lines.length && !lines[end].startsWith("## ")) end++;
      while (end > idx + 1 && lines[end - 1].trim() === "") end--;
      lines.splice(end, 0, entry);
      content = lines.join("\n");
    } else {
      content = `${content}${content ? "\n\n" : ""}${heading}\n\n${entry}`;
    }
  } else {
    content = `${content}${content ? "\n\n" : ""}${entry}`;
  }
  return writeMemory(botId, `${content}\n`);
}

export function editMemory(botId: string, find: string, replace: string): { ok: boolean; reason?: string } {
  const content = readMemory(botId);
  const count = content.split(find).length - 1;
  if (!find || count === 0) return { ok: false, reason: "That exact text isn't in MEMORY.md. Read it again and copy the text exactly." };
  if (count > 1) return { ok: false, reason: `That text appears ${count} times. Include more surrounding words so it matches once.` };
  writeMemory(botId, content.replace(find, replace));
  return { ok: true };
}

/** Parse structured Markdown provenance blocks (`## Title` + `- remembered/when/why/source/related`). */
export function parseProvenanceEntries(markdown: string): MemoryProvenanceEntry[] {
  if (!markdown.trim()) return [];
  const blocks = markdown.split(/\n(?=## )/);
  const entries: MemoryProvenanceEntry[] = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed.startsWith("## ")) continue;
    const lines = trimmed.split("\n");
    const title = lines[0].replace(/^##\s+/, "").trim();
    const fields: Record<string, string> = {};
    const free: string[] = [];
    for (const line of lines.slice(1)) {
      const m = line.match(/^-\s*(remembered|when|why|source|related|task|conversation)\s*:\s*(.+)$/i);
      if (m) fields[m[1].toLowerCase()] = m[2].trim();
      else if (line.trim()) free.push(line.replace(/^-\s*/, "").trim());
    }
    const remembered = fields.remembered ?? free.join(" ");
    if (!remembered && !fields.when && !fields.why && !fields.source) continue;
    entries.push({
      title,
      remembered: remembered || title,
      when: fields.when,
      why: fields.why,
      source: fields.source,
      related: fields.related ?? fields.task ?? fields.conversation,
    });
  }
  return entries.reverse();
}
