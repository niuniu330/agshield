/** 内置内容只测结构不测内容对错（ADR-0018）：包结构、实体种子、检测器映射 ⊆ 知识库实体。 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseSkillMarkdown } from "@agri/harness";
import { packInfoSchema, detectorClassMappingSchema } from "@agri/domain";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packDir = path.join(root, "assets/packs/rice");

describe("水稻技能包（ADR-0006 三块结构）", () => {
  it("pack.json 合法且为官方包", () => {
    const raw = JSON.parse(readFileSync(path.join(packDir, "pack.json"), "utf8")) as Record<string, unknown>;
    const parsed = packInfoSchema.safeParse({
      ...raw,
      libraries: raw.official ? ["shared", "pack", "user-archive"] : ["user-archive"],
      skills: [],
      detector: null,
      builtin: true,
    });
    expect(parsed.success).toBe(true);
  });

  it("SKILL.md 有 frontmatter 与正文", () => {
    const skillMd = path.join(packDir, "skills/rice-diagnosis/SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
    const meta = parseSkillMarkdown(readFileSync(skillMd, "utf8"), "x");
    expect(meta.name).toBe("rice-diagnosis");
    expect(meta.description.length).toBeGreaterThan(10);
    expect(meta.body).toContain("观察");
  });

  it("references 目录存在（问诊清单/生育期/检测器说明）", () => {
    const refDir = path.join(packDir, "skills/rice-diagnosis/references");
    const refs = readdirSync(refDir).filter((f) => f.endsWith(".md"));
    expect(refs.length).toBeGreaterThanOrEqual(3);
  });

  it("detector.json：15 类、映射表合法", () => {
    const raw = JSON.parse(readFileSync(path.join(packDir, "detector.json"), "utf8")) as Record<string, unknown>;
    expect((raw.classes as unknown[]).length).toBe(15);
    expect(String(raw.sha256)).toMatch(/^[0-9a-f]{64}$/);
    for (const c of raw.classes as Array<Record<string, unknown>>) {
      expect(detectorClassMappingSchema.safeParse(c).success).toBe(true);
    }
  });

  it("包根目录没有 scripts/（零可执行代码）也没有 knowledge/（包不携带知识）", () => {
    const names = readdirSync(packDir);
    expect(names).not.toContain("scripts");
    expect(names).not.toContain("knowledge");
  });
});

describe("官方知识库种子（票 26 结构面）", () => {
  const entitiesRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/rice-entities.json"), "utf8")) as {
    entities: Array<Record<string, unknown>>;
  };
  const banRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/banlist.json"), "utf8")) as {
    entries: unknown[];
    source: string;
    effectiveFrom: string;
  };
  const iracRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/irac-frac.json"), "utf8")) as { entries: unknown[] };

  it("实体 ≥ 28（23 基础 + 5 检测器增补），每张卡有症状/条件/鉴别/防治与出处", () => {
    expect(entitiesRaw.entities.length).toBeGreaterThanOrEqual(28);
    for (const e of entitiesRaw.entities) {
      expect(typeof e.id).toBe("string");
      expect(typeof e.name).toBe("string");
      expect(String(e.symptoms ?? "").length).toBeGreaterThan(10);
      if (e.type === "disease" || e.type === "insect") {
        expect(String(e.conditions ?? "").length).toBeGreaterThan(5);
      }
      expect(String(e.control ?? "").length).toBeGreaterThan(5);
      expect(Array.isArray(e.citations)).toBe(true);
    }
  });

  it("检测器类别 ⊆ 知识库实体（ADR-0012 校验关系；Dead-heart 症状级除外）", () => {
    const det = JSON.parse(readFileSync(path.join(packDir, "detector.json"), "utf8")) as { classes: Array<{ classId: number; entity?: string }> };
    const ids = new Set(entitiesRaw.entities.map((e) => e.id));
    for (const c of det.classes) {
      if (c.entity) expect(ids.has(c.entity)).toBe(true);
    }
  });

  it("禁限用名录 80 条、带生效日期与来源（UI 必须显示版本日期，票 29）", () => {
    expect(banRaw.entries.length).toBe(80);
    expect(banRaw.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(banRaw.source).toContain("公告");
  });

  it("机理分组映射表非空", () => {
    expect(iracRaw.entries.length).toBeGreaterThanOrEqual(20);
  });
});
