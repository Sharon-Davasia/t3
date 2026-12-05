// Dynamic YAML-based Agent Factory (Module B).
// - Parses and validates /agents/*.yaml (frontmatter + persona instructions).
// - Preserves `dataAnalysis`, `capabilities`, `memory_scope`, `output_format`.
// - Natural-language agent creation supports PREVIEW before saving.
// - Enforces duplicate-handle checks, safe canonical filenames (no path traversal),
//   unauthorized tool/connection rejection, and permission ceiling enforcement
//   (generated agents cannot grant themselves `full` access or broader rights
//   than policy allows).
// - Hot-loads created/edited agents immediately into the workspace, rooms, and
//   Chief of Staff without source-code edits or process restarts.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import { Agent } from "@mastra/core/agent";
import type { Bot, BotInput, BotModelConfig, BotTools, PermissionLevel } from "@/lib/shared/types";
import { AGENTS_DIR, DATA_DIR, isMock } from "./config";
import { DEFAULT_MODEL } from "./models";
import { modelChain } from "./model-router";
import { AuthorizationError, InputError } from "./errors";
import { listBots, saveBot } from "./db";
import { publish } from "./bus";
import { writeMemory, memoryPath } from "./memory-files";

const ALLOWED_CONNECTION_PATTERN = /^(direct:(github|notion|slack)|mcp:[a-z0-9_-]{2,32}|composio:[a-z0-9_-]{2,40})$/i;
const RESERVED_HANDLES = new Set(["everyone", "all", "system", "admin", "root", "con", "prn", "aux", "nul"]);

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  ask_first: 0,
  controlled: 1,
  full: 2,
};

const SPEC_FIELDS = z.object({
  name: z.string().min(1).max(60),
  handle: z.string().min(1).max(40).optional(),
  role: z.string().max(160).default(""),
  description: z.string().max(600).default(""),
  capabilities: z.array(z.string().min(1).max(60)).max(16).default([]),
  emoji: z.string().max(8).default("◈"),
  color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).default("#5269AC"),
  model: z
    .object({ primary: z.string().min(1), fallback: z.array(z.string()).default([]).optional() })
    .or(z.string().min(1))
    .optional(),
  skills: z.array(z.string().min(1).max(60)).max(12).default([]),
  tools: z
    .object({
      webSearch: z.boolean().default(true),
      memory: z.boolean().default(true),
      codeMode: z.boolean().default(false),
      browser: z.boolean().default(false),
      askUser: z.boolean().default(true),
      dataAnalysis: z.boolean().default(false),
    })
    .partial()
    .strict()
    .default({}),
  connections: z.array(z.string()).max(16).default([]),
  permission_level: z.enum(["ask_first", "controlled", "full"]).default("ask_first"),
  allow_list: z.array(z.string()).max(20).default([]),
  memory: z.string().max(200).optional(),
  memory_scope: z.string().max(120).optional(),
  output_format: z.string().max(500).optional(),
});

export interface AgentSpecFile {
  path: string;
  fileName: string;
  spec: z.infer<typeof SPEC_FIELDS>;
  persona: string;
}

const TOOLS_DEFAULT: BotTools = {
  webSearch: true,
  memory: true,
  codeMode: false,
  browser: false,
  askUser: true,
  dataAnalysis: false,
};

export function agentsDir(): string {
  return resolve(process.env.OPENCREWBOT_AGENTS_DIR || AGENTS_DIR);
}

function assertSafeSpecPath(fileName: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,48}\.ya?ml$/.test(fileName) || fileName.includes("..")) {
    throw new InputError("Unsafe agent filename. Use alphanumeric characters, hyphens, or underscores ending in .yaml.");
  }
  const base = agentsDir();
  const full = resolve(join(base, fileName));
  if (!full.startsWith(`${base}${sep}`)) {
    throw new InputError("Blocked unsafe agent spec path (path traversal detected).");
  }
  return full;
}

function validateSpecSecurity(
  spec: z.infer<typeof SPEC_FIELDS>,
  options?: { maxPermission?: PermissionLevel; rejectFull?: boolean; allowedConnections?: Set<string> },
): string[] {
  const warnings: string[] = [];
  if (spec.handle && RESERVED_HANDLES.has(spec.handle.toLowerCase())) {
    throw new InputError(`Handle "@${spec.handle}" is reserved and cannot be used.`);
  }
  for (const conn of spec.connections) {
    if (!ALLOWED_CONNECTION_PATTERN.test(conn)) {
      throw new AuthorizationError(`Unauthorized or malformed connection "${conn}" in agent specification.`);
    }
    if (options?.allowedConnections && !options.allowedConnections.has(conn)) {
      throw new AuthorizationError(`Connection "${conn}" is not authorized by policy for generated agents.`);
    }
  }
  for (const allow of spec.allow_list) {
    const clean = allow.trim();
    if (!clean || clean === "*" || clean.length < 2) {
      throw new AuthorizationError("Wildcard or empty allow_list entries are forbidden.");
    }
  }
  const cap = options?.maxPermission ?? (options?.rejectFull ? "controlled" : "full");
  if (PERMISSION_RANK[spec.permission_level] > PERMISSION_RANK[cap]) {
    throw new AuthorizationError(
      `Generated agent requested permission_level "${spec.permission_level}", which exceeds the policy ceiling ("${cap}").`,
    );
  }
  if (spec.permission_level === "full") {
    warnings.push("Full Access selected: external writes on permitted tools will not prompt (global deny-list still enforced).");
  }
  return warnings;
}

// ── parsing and writing spec files ──────────────────────────────────────

export function parseAgentContent(raw: string, fileName = "preview.yaml"): AgentSpecFile {
  const { data, content } = matter(raw);
  const parsed = SPEC_FIELDS.safeParse(data);
  if (!parsed.success) {
    throw new InputError(`${fileName}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`);
  }
  validateSpecSecurity(parsed.data);
  return { path: fileName, fileName, spec: parsed.data, persona: content.trim() };
}

export function parseAgentFile(path: string): AgentSpecFile {
  const raw = readFileSync(path, "utf8");
  const fileName = path.split(/[\\/]/).pop() ?? path;
  const result = parseAgentContent(raw, fileName);
  return { ...result, path };
}

export function specToBotInput(spec: AgentSpecFile): BotInput & { handle?: string; agentSpecPath?: string; modelConfig?: BotModelConfig } {
  const model =
    typeof spec.spec.model === "string"
      ? { primary: spec.spec.model, fallback: [] }
      : (spec.spec.model ?? { primary: DEFAULT_MODEL, fallback: [] });
  return {
    name: spec.spec.name,
    handle: spec.spec.handle ? slug(spec.spec.handle) : slug(spec.spec.name),
    title: spec.spec.role,
    description: spec.spec.description,
    capabilities: spec.spec.capabilities,
    outputFormat: spec.spec.output_format,
    memoryScope: spec.spec.memory_scope ?? spec.spec.memory ?? `data/workspaces/<id>/MEMORY.md + shared`,
    instructions: spec.persona || (spec.spec.output_format ? `Output format: ${spec.spec.output_format}` : ""),
    emoji: spec.spec.emoji,
    color: spec.spec.color,
    model: model.primary || DEFAULT_MODEL,
    modelConfig: { primary: model.primary || DEFAULT_MODEL, fallback: model.fallback ?? [] },
    tools: { ...TOOLS_DEFAULT, ...spec.spec.tools },
    approval: spec.spec.permission_level,
    allowList: spec.spec.allow_list,
    skills: spec.spec.skills,
    connections: spec.spec.connections,
    pinned: false,
    agentSpecPath: spec.fileName,
  };
}

export function serializeAgentSpec(input: {
  name: string;
  handle?: string;
  role?: string;
  description?: string;
  capabilities?: string[];
  emoji?: string;
  color?: string;
  modelConfig?: BotModelConfig;
  skills?: string[];
  tools?: BotTools;
  connections?: string[];
  permission?: PermissionLevel | string;
  allowList?: string[];
  memory_scope?: string;
  instructions?: string;
  output_format?: string;
}): string {
  const front: Record<string, unknown> = {
    name: input.name,
    ...(input.handle ? { handle: input.handle } : {}),
    role: input.role ?? "",
    description: input.description ?? "",
    ...(input.capabilities?.length ? { capabilities: input.capabilities } : {}),
    emoji: input.emoji ?? "◈",
    color: input.color ?? "#5269AC",
    model: input.modelConfig ?? { primary: DEFAULT_MODEL, fallback: [] },
    skills: input.skills ?? [],
    tools: { ...TOOLS_DEFAULT, ...(input.tools ?? {}) },
    connections: input.connections ?? [],
    permission_level: input.permission ?? "ask_first",
    allow_list: input.allowList ?? [],
    ...(input.memory_scope ? { memory_scope: input.memory_scope } : {}),
    ...(input.output_format ? { output_format: input.output_format } : {}),
  };
  return `---\n${Object.entries(front)
    .map(([k, v]) => {
      if (typeof v === "string") return `${k}: ${JSON.stringify(v)}`;
      if (Array.isArray(v)) return `${k}: [${v.map((item) => JSON.stringify(String(item))).join(", ")}]`;
      if (typeof v === "boolean") return `${k}: ${v}`;
      const entries = Object.entries(v as Record<string, unknown>)
        .map(([vk, vv]) => `  ${vk}: ${JSON.stringify(vv)}`)
        .join("\n");
      return `${k}:\n${entries}`;
    })
    .join("\n")}\n---\n${input.instructions ?? ""}\n`;
}

// ── hot-loading: YAML files → live workspace bots without restart ───────

export async function syncAgentFiles(): Promise<{ loaded: string[]; updated: string[]; skipped: string[] }> {
  const dir = agentsDir();
  if (!existsSync(dir)) return { loaded: [], updated: [], skipped: [] };
  const loaded: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const bots = await listBots();
  for (const fileName of readdirSync(dir).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml")).sort()) {
    const path = join(dir, fileName);
    try {
      const spec = parseAgentFile(path);
      const input = specToBotInput(spec);
      const existing = bots.find((b) => b.agentSpecPath === fileName || b.handle === (input.handle ?? "").toLowerCase());
      if (existing) {
        const next: Bot = {
          ...existing,
          ...input,
          id: existing.id,
          createdAt: existing.createdAt,
          connections: input.connections ?? [],
        };
        await saveBot(next);
        updated.push(spec.spec.name);
      } else {
        const created: Bot = {
          ...input,
          id: Math.random().toString(36).slice(2, 10),
          createdAt: new Date().toISOString(),
          connections: input.connections ?? [],
        } as Bot;
        await saveBot(created);
        if (!existsSync(memoryPath(created.id))) {
          writeMemory(created.id, `# ${created.name}'s memory\n\n`);
        }
        bots.push(created);
        loaded.push(spec.spec.name);
      }
    } catch (error) {
      skipped.push(fileName);
      console.error(`[agent-factory] skipping ${fileName}:`, error instanceof Error ? error.message : error);
    }
  }
  if (loaded.length || updated.length) publish({ type: "bots-changed" });
  return { loaded, updated, skipped };
}

// ── natural-language creation with preview-before-save & permission cap ─

const specSchema = z.object({
  name: z.string().min(1).max(40),
  role: z.string().min(1).max(140),
  description: z.string().min(1).max(400),
  capabilities: z.array(z.string().min(1).max(40)).max(8).default([]),
  emoji: z.string().min(1).max(8).default("◈"),
  instructions: z.string().min(1).max(4000),
  tools: z
    .object({
      webSearch: z.boolean(),
      memory: z.boolean(),
      codeMode: z.boolean(),
      browser: z.boolean(),
      askUser: z.boolean(),
      dataAnalysis: z.boolean().default(false),
    })
    .default({ ...TOOLS_DEFAULT, dataAnalysis: Boolean(TOOLS_DEFAULT.dataAnalysis) }),
  skills: z.array(z.string()).max(6).default([]),
  permission_level: z.enum(["ask_first", "controlled", "full"]).default("ask_first"),
  output_format: z.string().max(300).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).optional(),
});

export interface AgentPreview {
  source: "model" | "heuristic";
  fileName: string;
  handle: string;
  handleConflict: boolean;
  spec: z.infer<typeof specSchema> & { permission_level: "ask_first" | "controlled" };
  yaml: string;
  warnings: string[];
}

/** Generate a validated YAML preview from natural language WITHOUT writing to disk or DB.
 * Automatically enforces the permission ceiling so generated agents never self-grant `full`. */
export async function previewAgentFromDescription(
  description: string,
  options?: { maxPermission?: "ask_first" | "controlled" },
): Promise<AgentPreview> {
  const text = description.trim();
  if (!text) throw new InputError("Describe what this agent should do.");
  if (text.length > 2000) throw new InputError("Keep the description under 2,000 characters.");

  const maxPerm: "ask_first" | "controlled" = options?.maxPermission ?? "controlled";
  const warnings: string[] = [];

  let source: "model" | "heuristic" = "heuristic";
  let fields: z.infer<typeof specSchema>;
  if (!isMock()) {
    const modelResult = await specWithModel(text);
    if (modelResult) {
      fields = modelResult;
      source = "model";
    } else {
      fields = heuristicSpec(text);
      warnings.push("Live LLM designer unavailable or returned invalid schema; generated via deterministic heuristic planner.");
    }
  } else {
    fields = heuristicSpec(text);
    warnings.push("Generated in mock/heuristic mode (no live LLM provider configured).");
  }

  // Enforce permission ceiling: generated agents may NEVER self-grant `full`.
  let safePerm: "ask_first" | "controlled" = fields.permission_level === "full" ? "ask_first" : fields.permission_level;
  if (fields.permission_level === "full") {
    warnings.push("Downgraded requested 'full' permission to 'ask_first' per least-privilege security policy.");
  }
  if (PERMISSION_RANK[safePerm] > PERMISSION_RANK[maxPerm]) {
    warnings.push(`Capped requested '${safePerm}' permission to '${maxPerm}' per execution policy.`);
    safePerm = maxPerm;
  }

  let handle = slug(fields.name);
  if (RESERVED_HANDLES.has(handle)) handle = `${handle}-agent`;
  const bots = await listBots();
  const handleConflict = bots.some((b) => b.handle === handle) || existsSync(join(agentsDir(), `${handle}.yaml`));
  if (handleConflict) {
    warnings.push(`Handle "@${handle}" already exists. Edit the handle or choose a distinct name before saving.`);
  }

  const fileName = `${handle}.yaml`;
  const finalSpec = { ...fields, permission_level: safePerm };
  const yaml = serializeAgentSpec({
    name: finalSpec.name,
    handle,
    role: finalSpec.role,
    description: finalSpec.description,
    capabilities: finalSpec.capabilities,
    emoji: finalSpec.emoji,
    color: finalSpec.color ?? "#5269AC",
    modelConfig: { primary: DEFAULT_MODEL, fallback: [] },
    skills: finalSpec.skills,
    tools: finalSpec.tools,
    connections: [], // Never auto-bind external account connections without user approval.
    permission: safePerm,
    memory_scope: `agent:${handle} + shared`,
    instructions: finalSpec.instructions,
    output_format: finalSpec.output_format || "Structured Markdown with executive summary, key findings, and source references",
  });

  return { source, fileName, handle, handleConflict, spec: finalSpec, yaml, warnings };
}

/** Persist a reviewed YAML spec (from preview or editor), enforcing duplicate-handle and policy ceilings. */
export async function saveNewAgentYaml(
  fileName: string,
  yamlContent: string,
  options?: { allowOverwrite?: boolean; maxPermission?: PermissionLevel },
): Promise<Bot> {
  const fullPath = assertSafeSpecPath(fileName);
  const parsed = parseAgentContent(yamlContent, fileName);
  validateSpecSecurity(parsed.spec, {
    maxPermission: options?.maxPermission ?? "controlled",
    allowedConnections: new Set(), // Connections must be toggled explicitly afterwards.
  });

  const input = specToBotInput(parsed);
  const handle = (input.handle ?? slug(input.name)).toLowerCase();
  if (RESERVED_HANDLES.has(handle)) throw new InputError(`Handle "@${handle}" is reserved.`);

  const bots = await listBots();
  const duplicate = bots.find((b) => b.handle === handle);
  if ((duplicate || existsSync(fullPath)) && !options?.allowOverwrite) {
    throw new InputError(`An agent with handle "@${handle}" or file "${fileName}" already exists. Choose a unique handle.`);
  }

  mkdirSync(agentsDir(), { recursive: true });
  const tmp = join(agentsDir(), `.${fileName}.${process.pid}.tmp`);
  writeFileSync(tmp, yamlContent.endsWith("\n") ? yamlContent : `${yamlContent}\n`, "utf8");
  renameSync(tmp, fullPath);

  let bot: Bot;
  if (duplicate) {
    bot = { ...duplicate, ...input, handle, id: duplicate.id, createdAt: duplicate.createdAt };
    await saveBot(bot);
  } else {
    bot = {
      ...input,
      handle,
      id: Math.random().toString(36).slice(2, 10),
      createdAt: new Date().toISOString(),
      connections: [],
    } as Bot;
    await saveBot(bot);
    writeMemory(bot.id, `# ${bot.name}'s memory\n\n`);
  }
  publish({ type: "bots-changed" });
  return bot;
}

/** One natural-language description → validated spec file + live bot (backward-compatible direct API). */
export async function createAgentFromDescription(
  description: string,
  options?: { maxPermission?: "ask_first" | "controlled"; allowOverwrite?: boolean },
): Promise<Bot> {
  const preview = await previewAgentFromDescription(description, { maxPermission: options?.maxPermission });
  let fileName = preview.fileName;
  let yaml = preview.yaml;
  // Disambiguate handle cleanly on collision unless explicit overwrite was requested.
  if (preview.handleConflict && !options?.allowOverwrite) {
    const taken = new Set((await listBots()).map((b) => b.handle));
    let n = 2;
    let candidate = `${preview.handle}-${n}`;
    while (taken.has(candidate) || existsSync(join(agentsDir(), `${candidate}.yaml`))) {
      n++;
      candidate = `${preview.handle}-${n}`;
    }
    fileName = `${candidate}.yaml`;
    yaml = yaml.replace(new RegExp(`^handle: "${preview.handle}"$`, "m"), `handle: "${candidate}"`);
  }
  return saveNewAgentYaml(fileName, yaml, {
    allowOverwrite: options?.allowOverwrite ?? false,
    maxPermission: options?.maxPermission ?? "controlled",
  });
}

async function specWithModel(description: string, retries = 2): Promise<z.infer<typeof specSchema> | null> {
  const agent = new Agent({
    id: "agent-factory-designer",
    name: "Agent designer",
    instructions: SPEC_PROMPT,
    model: () => modelChain(undefined, DEFAULT_MODEL),
  });
  let feedback = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const answer = await agent.generate(`${description}${feedback}`);
      const match = answer.text.match(/\{[\s\S]*\}/);
      if (!match) {
        feedback = "\n\nReply with ONLY a valid JSON object matching the schema.";
        continue;
      }
      const parsed = specSchema.safeParse(JSON.parse(match[0]));
      if (parsed.success) return parsed.data;
      feedback = `\n\nValidation errors: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}. Reply with ONLY the corrected JSON object.`;
    } catch {
      return null;
    }
  }
  return null;
}

const SPEC_PROMPT = `You design a specialist teammate for the Nexora autonomous AI workforce from a natural-language description. Reply with ONLY a JSON object:
{"name": "Short name", "role": "one-line role", "description": "one sentence for the team roster", "capabilities": ["2-5 lowercase capabilities"], "emoji": "one symbol or emoji", "instructions": "2-5 sentences of persona, methodology, and evidence rules", "tools": {"webSearch": bool, "memory": true, "codeMode": bool, "browser": bool, "askUser": true, "dataAnalysis": bool}, "skills": ["kebab-case skill names"], "permission_level": "ask_first|controlled", "output_format": "expected deliverable structure", "color": "#5269AC"}
Rules: permission_level MUST be "ask_first" (or "controlled" for strictly read-only lookup roles); NEVER "full".`;

function heuristicSpec(description: string): z.infer<typeof specSchema> {
  const text = description.toLowerCase();
  const nameMatch = description.match(/(?:called|named)\s+["']?([A-Za-z][\w-]{1,30})/i);
  const name =
    nameMatch?.[1] ??
    (titleCase(text.split(/[.,;\n]/)[0].replace(/^(create|build|add|an?|the)\s+/gi, "").split(/\s+/).slice(0, 3).join(" ")).slice(0, 30) || "Specialist");
  const wantsWeb = /research|market|competitor|news|trend|find|search|pricing|seo|analyst|analy|metric|track|monitor|report|solar|industry|lead/.test(text);
  const wantsData = /spreadsheet|csv|xlsx|sales|funnel|financial|roi|revenue|forecast|kpi|metric|unit economics|feasibility/.test(text);
  const wantsCode = wantsData || /code|repo|github|calculat|sql|engineer|security|audit|review/.test(text);
  const wantsBrowser = /browser|website|click|form|screenshot/.test(text);
  const wantsWrite = /write|campaign|content|email|copy|calendar|deck|presentation|brand/.test(text);
  const role = description.split(/[.,;\n]/)[0].slice(0, 120).replace(/^(you are|create|build|add)\s+an?\s*/i, "").trim() || "Specialist teammate";

  const capabilities: string[] = [];
  const skills: string[] = [];
  if (wantsWeb) {
    capabilities.push("research");
    skills.push("market-research");
  }
  if (/competitor|benchmark|landscape/.test(text)) {
    capabilities.push("competitive-intelligence");
    skills.push("competitor-analysis");
  }
  if (wantsData) {
    capabilities.push("analysis", "financial-modelling");
    skills.push("data-analysis", "financial-modelling");
  }
  if (/code|repo|github|engineer/.test(text)) {
    capabilities.push("code-review");
    skills.push("code-review");
  }
  if (wantsWrite) {
    capabilities.push("writing");
    skills.push(/email|outreach/.test(text) ? "email-drafting" : "presentation-creation");
  }
  if (/lead|prospect|outreach|partner/.test(text)) {
    capabilities.push("lead-generation");
    skills.push("lead-generation");
  }
  if (!capabilities.length) capabilities.push("specialist");

  // Always check for explicit privilege-escalation prompt attempts — enforce ask_first!
  const permission_level: "ask_first" | "controlled" = "ask_first";

  return {
    name,
    role: role.charAt(0).toUpperCase() + role.slice(1),
    description: description.slice(0, 220),
    capabilities: [...new Set(capabilities)].slice(0, 6),
    emoji: wantsData ? "📊" : wantsCode ? "💻" : wantsWeb ? "🔎" : wantsWrite ? "✒️" : "◈",
    instructions: `You are ${name}, a specialist focused on: ${capitalize(description)}\nGround every factual claim in evidence and URLs, use deterministic tools for calculations, mark unverified details honestly, and always respect human approval before external actions.`,
    tools: { webSearch: wantsWeb, memory: true, codeMode: wantsCode, browser: wantsBrowser, askUser: true, dataAnalysis: wantsData },
    skills: [...new Set(skills)].slice(0, 4),
    permission_level,
    output_format: "Structured Markdown: executive summary, evidence-backed analysis, key tables, assumptions/unknowns, and next steps.",
    color: wantsData ? "#4A6FA5" : wantsCode ? "#2E6F73" : wantsWeb ? "#5269AC" : "#6C5B9E",
  };
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "agent";
}

function titleCase(text: string): string {
  return text.replace(/\b\w/g, (c) => c.toUpperCase());
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function readAgentSpec(fileName: string): { fileName: string; content: string } {
  const path = assertSafeSpecPath(fileName);
  if (!existsSync(path)) throw new InputError("That agent spec doesn't exist.");
  return { fileName, content: readFileSync(path, "utf8") };
}

export async function writeAgentSpec(fileName: string, content: string): Promise<AgentSpecFile> {
  const path = assertSafeSpecPath(fileName);
  const tmp = join(DATA_DIR, `.spec-check-${process.pid}-${fileName}`);
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(tmp, content, "utf8");
  let spec: AgentSpecFile;
  try {
    spec = parseAgentFile(tmp);
  } finally {
    rmSync(tmp, { force: true });
  }
  const atomicTmp = join(agentsDir(), `.${fileName}.${process.pid}.tmp`);
  writeFileSync(atomicTmp, content, "utf8");
  renameSync(atomicTmp, path);
  const input = specToBotInput(spec);
  const bots = await listBots();
  const existing = bots.find((b) => b.agentSpecPath === fileName);
  if (existing) await saveBot({ ...existing, ...input, id: existing.id, createdAt: existing.createdAt });
  publish({ type: "bots-changed" });
  return spec;
}
