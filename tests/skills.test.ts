// Module F tests: skills + the analyze_data tool. Eight SKILL.md files parse,
// auto-selection matches by task text, prompt formatting works, and the data
// tool computes real statistics with an honest chart file.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listSkills, selectSkills, skillsForPrompt, skillsSectionForTask } from "@/lib/server/skills";
import { analyzeFile, uploadsDir, chartsDir } from "@/lib/server/analyze";

describe("skills (FR-F1–F3)", () => {
  it("loads the 8 required skills", () => {
    const skills = listSkills();
    const names = skills.map((s) => s.name);
    expect(names.length).toBeGreaterThanOrEqual(8);
    for (const required of [
      "market-research",
      "competitor-analysis",
      "financial-modelling",
      "presentation-creation",
      "email-drafting",
      "code-review",
      "data-analysis",
      "lead-generation",
    ]) {
      expect(names).toContain(required);
    }
  });

  it("every skill has steps, rules and required tools metadata", () => {
    for (const skill of listSkills()) {
      expect(skill.body).toMatch(/## Steps/);
      expect(skill.body).toMatch(/## Rules/);
      expect(skill.requiredTools).toBeInstanceOf(Array);
      expect(skill.whenToUse.length).toBeGreaterThan(0);
    }
  });

  it("auto-selects skills by task text", () => {
    const picked = selectSkills("Compare our pricing against competitors and build a comparison table");
    expect(picked.some((s) => s.name === "competitor-analysis")).toBe(true);

    const data = selectSkills("Analyse the sales spreadsheet and show me the numbers as a chart");
    expect(data.some((s) => s.name === "data-analysis")).toBe(true);

    const email = selectSkills("Draft an email to schools announcing the new program");
    expect(email.some((s) => s.name === "email-drafting")).toBe(true);
  });

  it("agent-named skills always load; the prompt section formats steps", () => {
    const section = skillsSectionForTask("something unrelated", ["code-review"]);
    expect(section).toContain("Skill: code-review");
    expect(section).toContain("## Steps");
    expect(section).toContain("severity");
  });

  it("skillsForPrompt returns empty string for no skills", () => {
    expect(skillsForPrompt([])).toBe("");
  });
});

describe("analyze_data (FR-F4 tool registry)", () => {
  const file = "test-sales.csv";
  before_data(file);

  function before_data(name: string) {
    // Write a small synthetic dataset into the uploads dir.
    writeFileSync(
      join(uploadsDir(), name),
      [
        "month,product,units,revenue",
        "2026-01,Aspirations,120,14400",
        "2026-02,Aspirations,135,16200",
        "2026-01,Study Abroad,80,24000",
        "2026-02,Study Abroad,95,28500",
        "2026-01,School Partnerships,45,9000",
        "2026-02,School Partnerships,60,12000",
      ].join("\n"),
      "utf8",
    );
  }

  it("computes exact sums per group and writes a real SVG chart", () => {
    const result = analyzeFile(file, { metric: "sum", column: "revenue", groupBy: "product", chart: "bar" });
    expect(result.rows).toBe(6);
    expect(result.grouped).toEqual([
      { key: "Study Abroad", value: 52500 },
      { key: "Aspirations", value: 30600 },
      { key: "School Partnerships", value: 21000 },
    ]);
    expect(result.chartUrl).toMatch(/^\/api\/charts\//);
    const chartName = result.chartUrl!.split("/").pop()!;
    const chartPath = join(chartsDir(), chartName);
    expect(existsSync(chartPath)).toBe(true);
    const svg = readFileSync(chartPath, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("52500");
  });

  it("computes means and handles skipped rows honestly", () => {
    const result = analyzeFile(file, { metric: "mean", column: "units", groupBy: "product", chart: "none" });
    expect(result.overall["mean(units)"]).toBeCloseTo((120 + 135 + 80 + 95 + 45 + 60) / 6, 1);
    expect(result.notes.length).toBe(0);
  });

  it("rejects missing files with a readable error", () => {
    expect(() => analyzeFile("nope.csv")).toThrow(/Upload/);
  });
});
