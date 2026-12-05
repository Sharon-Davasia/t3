// The reusable skills ecosystem (Module F).
// Each skill lives in /skills/<name>/SKILL.md with structured frontmatter
// (name, description, when_to_use, required_capabilities, applicable_inputs,
// required_tools, output_format, validation_requirements, limitations) and a
// Markdown methodology body. Skills dynamically report live tool readiness so
// users and agents see which backing tools are actually available vs missing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import { keys } from "./config";
import { InputError } from "./errors";

const SKILL_FIELDS = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  when_to_use: z.string().default(""),
  required_capabilities: z.array(z.string()).default([]),
  applicable_inputs: z.array(z.string()).default([]),
  required_tools: z.array(z.string()).default([]),
  output_format: z.string().default(""),
  validation_requirements: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
});

export interface Skill {
  name: string;
  description: string;
  whenToUse: string;
  requiredCapabilities: string[];
  applicableInputs: string[];
  requiredTools: string[];
  outputFormat: string;
  validationRequirements: string[];
  limitations: string[];
  body: string;
  keywords: string[];
  /** Live tool availability computed from current runtime/environment configuration. */
  availableTools: string[];
  missingTools: string[];
  ready: boolean;
}

function skillsDir(): string {
  return resolve(process.env.OPENCREWBOT_SKILLS_DIR || "./skills");
}

function isToolAvailable(toolName: string): boolean {
  switch (toolName) {
    case "web_search":
    case "web_fetch":
    case "analyze_data":
    case "execute_typescript":
    case "memory_add":
    case "memory_edit":
    case "ask_user":
      return true; // built-in keyless / local deterministic tools
    case "read_page":
    case "crawl_site":
      return keys.tavily(); // premium Tavily extract; web_fetch works keyless
    case "github_get_repo":
    case "github_list_files":
    case "github_list_issues":
    case "github_read_file":
    case "github_create_issue":
      return keys.github();
    case "notion_search":
    case "notion_read_page":
    case "notion_append_block":
    case "notion_create_comment":
      return keys.notion();
    case "slack_list_channels":
    case "slack_post_message":
      return keys.slack();
    default:
      if (toolName.startsWith("browser_")) return keys.browserbase();
      return false;
  }
}

const cache = globalThis as unknown as { __opencrewbotSkills?: { at: number; dir: string; raw: Array<Omit<Skill, "availableTools" | "missingTools" | "ready">> } };
const CACHE_TTL_MS = 5_000;

/** Load every SKILL.md and enrich with live tool readiness. */
export function listSkills(): Skill[] {
  const dir = skillsDir();
  const cached = cache.__opencrewbotSkills;
  let base: Array<Omit<Skill, "availableTools" | "missingTools" | "ready">>;
  if (cached && cached.dir === dir && Date.now() - cached.at < CACHE_TTL_MS) {
    base = cached.raw;
  } else {
    base = [];
    if (existsSync(dir)) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const path = join(dir, entry.name, "SKILL.md");
        if (!existsSync(path)) continue;
        try {
          const { data, content } = matter(readFileSync(path, "utf8"));
          const parsed = SKILL_FIELDS.safeParse(data);
          if (!parsed.success) {
            console.error(`[skills] skipping ${entry.name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
            continue;
          }
          const f = parsed.data;
          const kwSource = `${f.name.replace(/-/g, " ")} ${f.when_to_use} ${f.required_capabilities.join(" ")}`;
          const keywords = kwSource.toLowerCase().match(/[a-z]+/g) ?? [];
          base.push({
            name: f.name,
            description: f.description,
            whenToUse: f.when_to_use,
            requiredCapabilities: f.required_capabilities,
            applicableInputs: f.applicable_inputs,
            requiredTools: f.required_tools,
            outputFormat: f.output_format,
            validationRequirements: f.validation_requirements,
            limitations: f.limitations,
            body: content.trim(),
            keywords: [...new Set(keywords.filter((w) => w.length > 3))],
          });
        } catch (error) {
          console.error(`[skills] failed to read ${path}:`, error instanceof Error ? error.message : error);
        }
      }
    }
    base.sort((a, b) => a.name.localeCompare(b.name));
    cache.__opencrewbotSkills = { at: Date.now(), dir, raw: base };
  }

  return base.map((s) => {
    const availableTools = s.requiredTools.filter(isToolAvailable);
    const missingTools = s.requiredTools.filter((t) => !isToolAvailable(t));
    // Note: if only Tavily `read_page` is missing while `web_fetch` is built-in, skill still works via keyless `web_fetch`.
    const blockingMissing = missingTools.filter((t) => t !== "read_page" && t !== "crawl_site");
    return {
      ...s,
      availableTools,
      missingTools,
      ready: blockingMissing.length === 0,
    };
  });
}

/** Pick the skills a task needs: explicitly requested/agent-owned skills plus
 * highest keyword-overlap skills (deduplicated and bounded to avoid prompt bloat). */
export function selectSkills(taskText: string, agentSkills: string[] = [], max = 2): Skill[] {
  const all = listSkills();
  const byName = new Map(all.map((s) => [s.name, s]));
  const seen = new Set<string>();
  const picked: Skill[] = [];
  for (const raw of agentSkills) {
    const name = raw.trim();
    const skill = byName.get(name);
    if (skill && !seen.has(skill.name)) {
      seen.add(skill.name);
      picked.push(skill);
      if (picked.length >= max) return picked;
    }
  }
  const text = taskText.toLowerCase();
  const words = new Set(text.match(/[a-z]+/g) ?? []);
  const scored = all
    .filter((s) => !seen.has(s.name))
    .map((s) => ({
      skill: s,
      hits: s.keywords.filter((k) => words.has(k) || text.includes(k)).length,
    }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  for (const { skill } of scored.slice(0, Math.max(0, max - picked.length))) {
    seen.add(skill.name);
    picked.push(skill);
  }
  return picked;
}

/** Format selected skills for injection into an execution prompt, including actual
 * tool availability & validation rules. Deduplicates by skill name. */
export function skillsForPrompt(skills: Skill[], options?: { maxCharsPerSkill?: number }): string {
  if (!skills.length) return "";
  const seen = new Set<string>();
  const unique = skills.filter((s) => {
    if (seen.has(s.name)) return false;
    seen.add(s.name);
    return true;
  });
  const cap = options?.maxCharsPerSkill;
  return unique
    .map((s) => {
      const full = [
        `### Skill: ${s.name}`,
        s.description,
        s.requiredTools.length ? `Backing tools: ${s.requiredTools.join(", ")} (available: ${s.availableTools.join(", ") || "keyless fallback"})` : "",
        s.outputFormat ? `Expected output: ${s.outputFormat}` : "",
        s.validationRequirements.length ? `Validation checks: ${s.validationRequirements.join("; ")}` : "",
        s.limitations.length ? `Limitations: ${s.limitations.join("; ")}` : "",
        "",
        s.body,
      ]
        .filter(Boolean)
        .join("\n");
      if (cap && full.length > cap) {
        return `${full.slice(0, cap).trimEnd()}\n… [compacted]`;
      }
      return full;
    })
    .join("\n\n");
}

export function skillsSectionForTask(taskText: string, agentSkills: string[] = []): string {
  const section = skillsForPrompt(selectSkills(taskText, agentSkills));
  return section ? `## Skills to apply\n\n${section}` : "";
}

export function readSkillFile(name: string): { name: string; content: string } {
  if (!/^[\w-]+$/.test(name)) throw new InputError("Bad skill name.");
  const path = join(skillsDir(), name, "SKILL.md");
  if (!existsSync(path)) throw new InputError("That skill doesn't exist.");
  return { name, content: readFileSync(path, "utf8") };
}
