// The skills system (PRD module F). A skill is one SKILL.md in /skills/<name>/
// with frontmatter (name, description, when_to_use, required_tools,
// output_format) and a body of steps and rules. Agents select skills
// dynamically by task: matching is keyword-based over when_to_use, so adding
// a skill folder is all it takes to teach the team something new (FR-F3).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import { InputError } from "./errors";

const SKILL_FIELDS = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  when_to_use: z.string().default(""),
  required_tools: z.array(z.string()).default([]),
  output_format: z.string().default(""),
});

export interface Skill {
  name: string;
  description: string;
  whenToUse: string;
  requiredTools: string[];
  outputFormat: string;
  body: string;
  /** Keywords derived from the skill name + when_to_use for auto-selection. */
  keywords: string[];
}

function skillsDir(): string {
  return resolve(process.env.OPENCREWBOT_SKILLS_DIR || "./skills");
}

const cache = (globalThis as unknown as { __opencrewbotSkills?: { at: number; skills: Skill[] } });
const CACHE_TTL_MS = 5_000; // short: file edits should reach agents quickly

/** Load every SKILL.md. Re-reads from disk (a 5s cache smooths bursts only). */
export function listSkills(): Skill[] {
  const cached = cache.__opencrewbotSkills;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.skills;
  const dir = skillsDir();
  const skills: Skill[] = [];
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
        const keywords = `${f.name.replace(/-/g, " ")} ${f.when_to_use}`.toLowerCase().match(/[a-z]+/g) ?? [];
        skills.push({
          name: f.name,
          description: f.description,
          whenToUse: f.when_to_use,
          requiredTools: f.required_tools,
          outputFormat: f.output_format,
          body: content.trim(),
          keywords: [...new Set(keywords.filter((w) => w.length > 3))],
        });
      } catch (error) {
        console.error(`[skills] failed to read ${path}:`, error instanceof Error ? error.message : error);
      }
    }
  }
  cache.__opencrewbotSkills = { at: Date.now(), skills };
  return skills;
}

/** Pick the skills a task needs: score every skill by keyword overlap with the
 * task text; a skill needs at least one strong hit to load. Agent-owned skills
 * always load when named. */
export function selectSkills(taskText: string, agentSkills: string[] = [], max = 3): Skill[] {
  const all = listSkills();
  const byName = new Map(all.map((s) => [s.name, s]));
  const picked: Skill[] = [];
  for (const name of agentSkills) {
    const skill = byName.get(name);
    if (skill && !picked.includes(skill)) picked.push(skill);
  }
  const text = taskText.toLowerCase();
  const words = new Set(text.match(/[a-z]+/g) ?? []);
  const scored = all
    .filter((s) => !picked.includes(s))
    .map((s) => ({ skill: s, hits: s.keywords.filter((k) => words.has(k)).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  for (const { skill } of scored.slice(0, max - picked.length)) picked.push(skill);
  return picked;
}

/** Format the selected skills for a prompt (FR-F1's steps and rules). */
export function skillsForPrompt(skills: Skill[]): string {
  if (!skills.length) return "";
  return skills
    .map((s) =>
      [
        `### Skill: ${s.name}`,
        s.description,
        s.outputFormat ? `Output format: ${s.outputFormat}` : "",
        "",
        s.body,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

/** Convenience: select + format in one call. */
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
