/** 内置内容只测结构不测内容对错（ADR-0018）：包结构、实体种子、L0/L1/权威源目录结构。 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseSkillMarkdown } from "@agri/harness";
import { packInfoSchema } from "@agri/domain";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packDir = path.join(root, "assets/packs/rice");
const knowledgeDir = path.join(root, "assets/knowledge");

describe("水稻技能包（ADR-0006 两块结构，2026-12-22 起不含 detector.json）", () => {
  it("pack.json 合法且为官方包", () => {
    const raw = JSON.parse(readFileSync(path.join(packDir, "pack.json"), "utf8")) as Record<string, unknown>;
    const parsed = packInfoSchema.safeParse({
      ...raw,
      libraries: raw.official ? ["shared", "pack", "user-archive"] : ["user-archive"],
      skills: [],
      builtin: true,
    });
    expect(parsed.success).toBe(true);
  });

  it("SKILL.md 有 frontmatter 与正文（方法论只放作物差异）", () => {
    const skillMd = path.join(packDir, "skills/rice-diagnosis/SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
    const meta = parseSkillMarkdown(readFileSync(skillMd, "utf8"), "x");
    expect(meta.name).toBe("rice-diagnosis");
    expect(meta.description.length).toBeGreaterThan(10);
    expect(meta.body).toContain("排除非病害");
    // 不再包含会诊与检测器内容（已删除）
    expect(meta.body).not.toContain("consult_experts");
    expect(meta.body).not.toContain("12316");
  });

  it("references 目录存在（问诊清单/生育期）", () => {
    const refDir = path.join(packDir, "skills/rice-diagnosis/references");
    const refs = readdirSync(refDir).filter((f) => f.endsWith(".md"));
    expect(refs.length).toBeGreaterThanOrEqual(2);
  });

  it("包根目录没有 scripts/、knowledge/，也没有 detector.json（两块结构）", () => {
    const names = readdirSync(packDir);
    expect(names).not.toContain("scripts");
    expect(names).not.toContain("knowledge");
    expect(names).not.toContain("detector.json");
  });
});

describe("官方知识库种子（作物最小诊断框架 + 红线 + 权威源目录）", () => {
  const entitiesRaw = JSON.parse(readFileSync(path.join(knowledgeDir, "rice-entities.json"), "utf8")) as {
    entities: Array<Record<string, unknown>>;
  };
  const banRaw = JSON.parse(readFileSync(path.join(knowledgeDir, "banlist.json"), "utf8")) as {
    entries: unknown[];
    legalProhibitions: unknown[];
    source: string;
    effectiveFrom: string;
  };
  const iracRaw = JSON.parse(readFileSync(path.join(knowledgeDir, "irac-frac.json"), "utf8")) as { entries: unknown[] };

  it("23 个实体（12 病害 + 11 虫害），每张卡有症状/条件/鉴别与出处；无防治/检测器字段", () => {
    expect(entitiesRaw.entities.length).toBe(23);
    expect(entitiesRaw.entities.filter((e) => e.type === "disease").length).toBe(12);
    expect(entitiesRaw.entities.filter((e) => e.type === "insect").length).toBe(11);
    for (const e of entitiesRaw.entities) {
      expect(typeof e.id).toBe("string");
      expect(typeof e.name).toBe("string");
      expect(String(e.symptoms ?? "").length).toBeGreaterThan(10);
      expect(Array.isArray(e.citations)).toBe(true);
      // 实体卡不再内联防治要点与检测器字段（2026-12-22 新框架）
      expect("control" in e).toBe(false);
      expect("detectorClassIds" in e).toBe(false);
      expect("detectorClassName" in e).toBe(false);
    }
  });

  it("飞虱已合并为单一实体，含三单种别名", () => {
    const ph = entitiesRaw.entities.find((e) => e.id === "rice-planthopper");
    expect(ph?.name).toBe("稻飞虱");
    const aliases = (ph?.aliases as string[]) ?? [];
    expect(aliases).toContain("褐飞虱");
    expect(aliases).toContain("白背飞虱");
    expect(aliases).toContain("灰飞虱");
    expect(entitiesRaw.entities.find((e) => e.id === "brown-planthopper")).toBeUndefined();
  });

  it("禁限用名录 80 条 + 法律禁止性条款，带生效日期与来源（UI 必须显示版本日期，票 29）", () => {
    expect(banRaw.entries.length).toBe(80);
    expect(banRaw.legalProhibitions.length).toBeGreaterThan(0);
    expect(banRaw.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(banRaw.source).toContain("公告");
  });

  it("机理分组映射表非空", () => {
    expect(iracRaw.entries.length).toBeGreaterThanOrEqual(20);
  });

  it("L0 入口词表 / L1 非病害排除层 / 权威源目录 / 分作物标准均存在且有内容", () => {
    const l0 = JSON.parse(readFileSync(path.join(knowledgeDir, "rice-l0-lexicon.json"), "utf8")) as { entries: unknown[] };
    const l1 = JSON.parse(readFileSync(path.join(knowledgeDir, "rice-l1-non-disease.json"), "utf8")) as { entries: unknown[] };
    const auth = JSON.parse(readFileSync(path.join(knowledgeDir, "authority-sources.json"), "utf8")) as { groups: unknown[] };
    const std = JSON.parse(readFileSync(path.join(knowledgeDir, "rice-standards.json"), "utf8")) as { standards: unknown[] };
    expect(l0.entries.length).toBeGreaterThan(5);
    expect(l1.entries.length).toBeGreaterThanOrEqual(5);
    expect(auth.groups.length).toBeGreaterThanOrEqual(3);
    expect(std.standards.length).toBeGreaterThanOrEqual(4);
  });
});
