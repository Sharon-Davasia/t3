// The agent factory (PRD module B). Agents are editable spec files in
// /agents (YAML frontmatter + persona body). The factory parses them into
// bots, hot-loads them on boot and via /api/agents/reload (no restart, no
// code edits), and can create a new agent from a natural-language
// description: with a model key it asks the model for the spec; in mock mode
// a deterministic heuristic stands in.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import { Agent } from "@mastra/core/agent";
import type { Bot, BotInput, BotModelConfig, BotTools } from "@/lib/shared/types";
import { AGENTS_DIR, DATA_DIR, isMock } from "./config";
import { DEFAULT_MODEL } from "./models";
import { modelChain } from "./model-router";
import { InputError } from "./errors";
import { getBot, saveBot, listBots } from "./db";
import { publish } from "./bus";

const SPEC_FIELDS = z.object({
  name: z.string().min(1),
  handle: z.string().min(1).optional(),
  role: z.string().default(""),
  description: z.string().default(""),
  emoji: z.string().default("🤖"),
  color: z.string().default("#3b82f6"),
  model: z
    .object({ primary: z.string(), fallback: z.array(z.string()).default([]).optional() })
    .or(z.string())
    .optional(),
  skills: z.array(z.string()).default([]),
  tools: z
    .object({
      webSearch: z.boolean().default(true),
      memory: z.boolean().default(true),
      codeMode: z.boolean().default(false),
      browser: z.boolean().default(false),
      askUser: z.boolean().default(true),
    })
    .partial()
    .default({}),
  connections: z.array(z.string()).default([]),
  permission_level: z.enum(["ask_first", "controlled", "full"]).default("ask_first"),
  allow_list: z.array(z.string()).default([]),
  memory: z.string().optional(),
  output_format: z.string().optional(),
});

export interface AgentSpecFile {
  path: string;
  fileName: string;
  spec: z.infer<typeof SPEC_FIELDS>;
  persona: string;
}

const TOOLS_DEFAULT: BotTools = { webSearch: true, memory: true, codeMode: false, browser: false, askUser: true, dataAnalysis: false };

export function agentsDir(): string {
  // AGENTS_DIR resolves to the repo's /agents; tests may override it.
  return AGENTS_DIR;
}

// ── parsing and writing spec files ──────────────────────────────────────

export function parseAgentFile(path: string): AgentSpecFile {
  const raw = readFileSync(path, "utf8");
  const { data, content } = matter(raw);
  const parsed = SPEC_FIELDS.safeParse(data);
  if (!parsed.success) {
    throw new InputError(`${path}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return { path, fileName: path.split(/[\\/]/).pop() ?? path, spec: parsed.data, persona: content.trim() };
}

export function specToBotInput(spec: AgentSpecFile): BotInput & { handle?: string; agentSpecPath?: string; modelConfig?: BotModelConfig } {
  const model =
    typeof spec.spec.model === "string"
      ? { primary: spec.spec.model, fallback: [] }
      : (spec.spec.model ?? { primary: DEFAULT_MODEL, fallback: [] });
  return {
    name: spec.spec.name,
    handle: spec.spec.handle,
    title: spec.spec.role,
    description: spec.spec.description,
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
  emoji?: string;
  color?: string;
  modelConfig?: BotModelConfig;
  skills?: string[];
  tools?: BotTools;
  connections?: string[];
  permission?: string;
  allowList?: string[];
  instructions?: string;
  output_format?: string;
}): string {
  const front: Record<string, unknown> = {
    name: input.name,
    ...(input.handle ? { handle: input.handle } : {}),
    role: input.role ?? "",
    description: input.description ?? "",
    emoji: input.emoji ?? "🤖",
    color: input.color ?? "#3b82f6",
    model: input.modelConfig ?? { primary: DEFAULT_MODEL, fallback: [] },
    skills: input.skills ?? [],
    tools: input.tools ?? TOOLS_DEFAULT,
    connections: input.connections ?? [],
    permission_level: input.permission ?? "ask_first",
    allow_list: input.allowList ?? [],
    ...(input.output_format ? { output_format: input.output_format } : {}),
  };
  return `---\n${Object.entries(front)
    .map(([k, v]) => {
      // YAML: strings need quotes when they contain '#', ':' or start oddly —
      // always quote to stay safe.
      if (typeof v === "string") return `${k}: ${JSON.stringify(v)}`;
      if (Array.isArray(v)) return `${k}: [${v.map((item) => JSON.stringify(String(item))).join(", ")}]`;
      if (typeof v === "boolean") return `${k}: ${v}`;
      const entries = Object.entries(v as Record<string, unknown>)
        .map(([vk, vv]) => `  ${vk}: ${typeof vv === "string" ? JSON.stringify(vv) : JSON.stringify(vv)}`)
        .join("\n");
      return `${k}:\n${entries}`;
    })
    .join("\n")}\n---\n${input.instructions ?? ""}\n`;
}

// ── hot-loading (FR-B3): files → bots, no restart ───────────────────────

/** Read every /agents/*.yaml and upsert its bot. Factory agents are tracked
 * by `agentSpecPath`, so re-syncing only touches agents the factory owns. */
export async function syncAgentFiles(): Promise<{ loaded: string[]; updated: string[] }> {
  const dir = agentsDir();
  if (!existsSync(dir)) return { loaded: [], updated: [] };
  const loaded: string[] = [];
  const updated: string[] = [];
  const bots = await listBots();
  for (const fileName of readdirSync(dir).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))) {
    const path = join(dir, fileName);
    try {
      const spec = parseAgentFile(path);
      const input = specToBotInput(spec);
      const existing = bots.find((b) => b.agentSpecPath === fileName || b.handle === (input.handle ?? "").toLowerCase());
      if (existing) {
        await saveBot({ ...existing, ...input, id: existing.id, createdAt: existing.createdAt, connections: input.connections ?? [] });
        updated.push(spec.spec.name);
      } else {
        await saveBot({
          ...input,
          id: Math.random().toString(36).slice(2, 10),
          createdAt: new Date().toISOString(),
          connections: input.connections ?? [],
        } as Bot);
        loaded.push(spec.spec.name);
      }
    } catch (error) {
      // A broken spec file shouldn't stop the app; name it in the console.
      console.error(`[agent-factory] skipping ${fileName}:`, error instanceof Error ? error.message : error);
    }
  }
  if (loaded.length || updated.length) publish({ type: "bots-changed" });
  return { loaded, updated };
}

// ── natural-language creation (FR-B1) ───────────────────────────────────

const specSchema = z.object({
  name: z.string().min(1).max(40),
  role: z.string().min(1).max(120),
  description: z.string().min(1).max(400),
  emoji: z.string().min(1).max(8).default("🤖"),
  instructions: z.string().min(1).max(4000),
  tools: z
    .object({
      webSearch: z.boolean(),
      memory: z.boolean(),
      codeMode: z.boolean(),
      browser: z.boolean(),
      askUser: z.boolean(),
    })
    .default(TOOLS_DEFAULT),
  skills: z.array(z.string()).max(6).default([]),
  permission_level: z.enum(["ask_first", "controlled", "full"]).default("ask_first"),
  output_format: z.string().max(300).default(""),
  color: z.string().optional(),
});

/** One natural-language description → spec file + live bot. */
export async function createAgentFromDescription(description: string): Promise<Bot> {
  const text = description.trim();
  if (!text) throw new InputError("Describe what this agent should do.");
  if (text.length > 2000) throw new InputError("Keep the description under 2,000 characters.");

  const fields = isMock() ? heuristicSpec(text) : ((await specWithModel(text)) ?? heuristicSpec(text));
  const fileName = slug(fields.name);
  const filePath = join(agentsDir(), `${fileName}.yaml`);
  const specText = serializeAgentSpec({
    name: fields.name,
    handle: fileName,
    role: fields.role,
    description: fields.description,
    emoji: fields.emoji,
    color: fields.color,
    modelConfig: { primary: DEFAULT_MODEL, fallback: [] },
    skills: fields.skills,
    tools: fields.tools,
    connections: [],
    permission: fields.permission_level,
    instructions: fields.instructions,
    output_format: fields.output_format,
  });
  mkdirSync(agentsDir(), { recursive: true });
  writeFileSync(filePath, specText, "utf8");

  // Hot-load straight into the running app.
  const spec = parseAgentFile(filePath);
  const input = specToBotInput(spec);
  const existing = (await listBots()).find((b) => b.handle === (input.handle ?? "").toLowerCase());
  let bot: Bot;
  if (existing) {
    bot = { ...existing, ...input, id: existing.id, createdAt: existing.createdAt };
    await saveBot(bot);
  } else {
    bot = {
      ...input,
      id: Math.random().toString(36).slice(2, 10),
      createdAt: new Date().toISOString(),
      connections: [],
    } as Bot;
    await saveBot(bot);
  }
  publish({ type: "bots-changed" });
  return bot;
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
      if (!match) return null;
      const parsed = specSchema.safeParse(JSON.parse(match[0]));
      if (parsed.success) return parsed.data;
      feedback = `\n\nYour previous reply failed schema validation (${parsed.error.issues
        .map((i) => i.message)
        .join("; ")}). Reply with ONLY the corrected JSON object.`;
    } catch {
      return null;
    }
  }
  return null;
}

const SPEC_PROMPT = `You design a teammate for an AI workforce from a natural-language description. Reply with ONLY a JSON object:
{"name": "Short name", "role": "one-line role", "description": "one sentence for the team roster", "emoji": "one emoji", "instructions": "2-5 sentences of persona and rules", "tools": {"webSearch": bool, "memory": true, "codeMode": bool, "browser": bool, "askUser": true}, "skills": ["kebab-case skill names"], "permission_level": "ask_first|controlled|full", "output_format": "what its replies should look like"}
Rules: permission_level is "ask_first" unless the role clearly only looks things up (then "controlled"); never "full". tools.webSearch only if it needs current information; codeMode only if it must compute or analyse data.`;

/** Deterministic spec for mock mode. */
function heuristicSpec(description: string): z.infer<typeof specSchema> {
  const text = description.toLowerCase();
  const nameMatch = description.match(/(?:called|named)\s+["']?([A-Za-z][\w-]{1,30})/i);
  const name = nameMatch?.[1] ?? (titleCase(text.split(/[.,;\n]/)[0].split(/\s+/).slice(0, 3).join(" ")).slice(0, 30) || "Specialist");
  const wantsWeb = /research|market|competitor|news|trend|find|search|pricing|seo|analyst|analy|metric|track|monitor|report/.test(text);
  const wantsCode = /code|repo|github|analys|data|spreadsheet|calculat|sql|chart/.test(text);
  const wantsBrowser = /browser|website|click|form|screenshot|scrape/.test(text);
  const role = text.split(/[.,;\n]/)[0].slice(0, 110).replace(/^you are an?\s*/i, "").trim() || "Specialist teammate";
  return {
    name,
    role: role.charAt(0).toUpperCase() + role.slice(1),
    description: description.slice(0, 200),
    emoji: wantsCode ? "🛠️" : wantsWeb ? "🔎" : "🤖",
    instructions:
      `You are ${name}. ${capitalize(description)}\nBe concise and concrete; say plainly when something is unverified, and ask before acting outside your role.`,
    tools: { webSearch: wantsWeb, memory: true, codeMode: wantsCode, browser: wantsBrowser, askUser: true },
    skills: [],
    permission_level: "ask_first",
    output_format: "",
    color: "#3b82f6",
  };
}

// ── helpers ─────────────────────────────────────────────────────────────

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "agent";
}

function titleCase(text: string): string {
  return text.replace(/\b\w/g, (c) => c.toUpperCase());
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Raw spec file contents for the editor UI. */
export function readAgentSpec(fileName: string): { fileName: string; content: string } {
  if (!/^[\w-]+\.ya?ml$/.test(fileName)) throw new InputError("Bad file name.");
  const path = join(agentsDir(), fileName);
  if (!existsSync(path)) throw new InputError("That agent spec doesn't exist.");
  return { fileName, content: readFileSync(path, "utf8") };
}

/** Save an edited spec and hot-load it immediately (FR-B3, FR-E3-style loop). */
export async function writeAgentSpec(fileName: string, content: string): Promise<AgentSpecFile> {
  if (!/^[\w-]+\.ya?ml$/.test(fileName)) throw new InputError("Bad file name.");
  const path = join(agentsDir(), fileName);
  // Validate before saving: parse the proposed content from a scratch copy.
  const tmp = join(DATA_DIR, `.spec-check-${fileName}`);
  writeFileSync(tmp, content, "utf8");
  let spec: AgentSpecFile;
  try {
    spec = parseAgentFile(tmp);
  } finally {
    rmSync(tmp, { force: true });
  }
  writeFileSync(path, content, "utf8");
  const input = specToBotInput(spec);
  const bots = await listBots();
  const existing = bots.find((b) => b.agentSpecPath === fileName);
  if (existing) await saveBot({ ...existing, ...input, id: existing.id, createdAt: existing.createdAt });
  publish({ type: "bots-changed" });
  return spec;
}
