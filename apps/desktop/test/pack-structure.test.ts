/** 内置内容只测结构不测内容对错（ADR-0018）：包结构、实体种子、L0/L1/权威源目录结构。 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseSkillMarkdown } from "@agri/harness";
import { marketEntrySchema, packInfoSchema } from "@agri/domain";
import { z } from "zod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packsDir = path.join(root, "assets/packs");
const knowledgeDir = path.join(root, "assets/knowledge");
const marketPath = path.join(root, "assets/market.json");

/** 三作物内置包同构：pack.json + skills/<crop>-diagnosis/{SKILL.md,references/*.md}，零知识/零脚本。 */
const BUILTIN_PACKS = [
  { crop: "rice", label: "水稻", id: "builtin-rice", skill: "rice-diagnosis" },
  { crop: "wheat", label: "小麦", id: "builtin-wheat", skill: "wheat-diagnosis" },
  { crop: "maize", label: "玉米", id: "builtin-maize", skill: "maize-diagnosis" },
] as const;

/** pack.json 的最小结构校验（其余字段交给 packInfoSchema）；避免对边界 JSON 做裸断言访问。 */
const packFileSchema = z.looseObject({
  id: z.string(),
  crop: z.string(),
  official: z.boolean(),
  knowledgePointer: z.unknown(),
  builtin: z.unknown().optional(),
});

describe("三作物内置技能包（ADR-0006 两块结构，2026-12-22 起不含 detector.json）", () => {
  for (const p of BUILTIN_PACKS) {
    describe(`${p.label}包（${p.id}）`, () => {
      const packDir = path.join(packsDir, p.crop);

      it("pack.json 合法、为官方内置包且 knowledgePointer 指向本作物分区", () => {
        const raw = packFileSchema.parse(JSON.parse(readFileSync(path.join(packsDir, p.crop, "pack.json"), "utf8")));
        expect(raw.id).toBe(p.id);
        expect(raw.crop).toBe(p.label);
        expect(raw.official).toBe(true);
        expect(raw.builtin).toBeUndefined(); // 内置身份由 PackStore 目录配置决定，pack.json 不写 builtin
        expect(raw.knowledgePointer).toBe(p.crop);
        const parsed = packInfoSchema.safeParse({
          ...raw,
          libraries: raw.official ? ["shared", "pack", "user-archive"] : ["user-archive"],
          skills: [],
          builtin: true,
        });
        expect(parsed.success).toBe(true);
      });

      it("SKILL.md 有合法 frontmatter 与方法论正文（只放作物差异）", () => {
        const skillMd = path.join(packDir, `skills/${p.skill}/SKILL.md`);
        expect(existsSync(skillMd)).toBe(true);
        const meta = parseSkillMarkdown(readFileSync(skillMd, "utf8"), "x");
        expect(meta.name).toBe(p.skill);
        expect(meta.description.length).toBeGreaterThan(10);
        expect(meta.body).toContain("排除非病害");
        expect(meta.body).toContain(p.crop);
        // 已删除的会诊/转介与 v1 不做的本地检测器不得出现
        expect(meta.body).not.toContain("consult_experts");
        expect(meta.body).not.toContain("12316");
        expect(meta.body).not.toContain("detector.json");
      });

      it("references 目录存在问诊清单与生育期参考", () => {
        const refDir = path.join(packDir, `skills/${p.skill}/references`);
        const refs = readdirSync(refDir).filter((f) => f.endsWith(".md"));
        expect(refs.length).toBeGreaterThanOrEqual(2);
        expect(refs).toContain("interview.md");
        expect(refs).toContain("growth-stage.md");
      });

      it("包根目录没有 scripts/、knowledge/、detector.json（两块结构）", () => {
        const names = readdirSync(packDir);
        expect(names).not.toContain("scripts");
        expect(names).not.toContain("knowledge");
        expect(names).not.toContain("detector.json");
      });
    });
  }

  it("三包 id / knowledgePointer / skill 名互不重复且分别为 rice/wheat/maize", () => {
    const raw = BUILTIN_PACKS.map((p) => packFileSchema.parse(JSON.parse(readFileSync(path.join(packsDir, p.crop, "pack.json"), "utf8"))));
    expect(new Set(raw.map((r) => r.id)).size).toBe(3);
    expect(new Set(raw.map((r) => r.knowledgePointer)).size).toBe(3);
    expect(raw.map((r) => r.knowledgePointer).sort()).toEqual(["maize", "rice", "wheat"]);
  });
});

describe("技能市场静态清单（assets/market.json）", () => {
  const marketFileSchema = z.object({ entries: z.array(marketEntrySchema) });
  const entries = marketFileSchema.parse(JSON.parse(readFileSync(marketPath, "utf8"))).entries;

  it("每条市场项符合 marketEntrySchema，id 不重复", () => {
    expect(entries.length).toBeGreaterThanOrEqual(6);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it("三作物官方内置条目与 assets/packs 对齐，且不虚构 entitiesCount", () => {
    for (const p of BUILTIN_PACKS) {
      const entry = entries.find((e) => e.id === p.id);
      expect(entry).toBeDefined();
      expect(entry).toMatchObject({
        crop: p.label,
        official: true,
        builtin: true,
        repo: `builtin://${p.crop}`,
      });
      // 三作物分区已落地：entitiesCount 与 assets/knowledge/<crop>/entities.json 对齐
      const expected = { rice: 36, wheat: 19, maize: 20 } as const;
      expect(entry?.entitiesCount).toBe(expected[p.crop as keyof typeof expected]);
    }
  });

  it("保留 sample-wheat / sample-maize 第三方示例，且与官方 builtin 条目语义不冲突", () => {
    for (const [sampleId, officialId] of [
      ["sample-wheat", "builtin-wheat"],
      ["sample-maize", "builtin-maize"],
    ] as const) {
      const sample = entries.find((e) => e.id === sampleId);
      const official = entries.find((e) => e.id === officialId);
      expect(sample).toBeDefined();
      expect(official).toBeDefined();
      expect(sampleId).not.toBe(officialId);
      expect(sample?.official).toBe(false);
      expect(sample?.builtin).toBe(false);
      expect(sample?.repo).not.toMatch(/^builtin:\/\//);
      expect(official?.builtin).toBe(true);
    }
  });
});

describe("官方知识库种子（新布局：三作物分区 + shared 分区）", () => {
  const read = (rel: string) => JSON.parse(readFileSync(path.join(knowledgeDir, rel), "utf8")) as Record<string, unknown>;
  const riceRaw = read("rice/entities.json") as { entries: Array<Record<string, unknown>> };
  const banRaw = read("shared/banlist.json") as { entries: unknown[]; version: string; versionDate: string };
  const legalRaw = read("shared/legal-prohibitions.json") as { entries: unknown[] };
  const iracRaw = read("shared/irac-frac.json") as { entries: unknown[] };

  it("三作物实体数与类型构成：rice 36 / wheat 19 / maize 20", () => {
    const counts = { rice: 36, wheat: 19, maize: 20 } as const;
    for (const [crop, n] of Object.entries(counts)) {
      const raw = read(`${crop}/entities.json`) as { entries: Array<Record<string, unknown>> };
      expect(raw.entries.length).toBe(n);
      expect(raw.entries.every((e) => typeof e.id === "string" && typeof e.name === "string")).toBe(true);
      expect(raw.entries.every((e) => String(e.symptoms ?? "").length > 10)).toBe(true);
      expect(raw.entries.every((e) => Array.isArray(e.citations) && (e.citations as unknown[]).length > 0)).toBe(true);
      // 实体卡不内联防治要点与检测器字段（2026-12-22 新框架）
      expect(raw.entries.every((e) => !("control" in e) && !("detectorClassIds" in e) && !("detectorClassName" in e))).toBe(true);
    }
    expect((riceRaw.entries.filter((e) => e.type === "disease") as unknown[]).length).toBe(22);
    expect((riceRaw.entries.filter((e) => e.type === "insect") as unknown[]).length).toBe(13);
  });

  it("飞虱已合并为单一实体，含三单种别名", () => {
    const ph = riceRaw.entries.find((e) => e.id === "rice-planthopper");
    expect(ph?.name).toBe("稻飞虱");
    const aliases = (ph?.aliases as string[]) ?? [];
    expect(aliases).toContain("褐飞虱");
    expect(aliases).toContain("白背飞虱");
    expect(aliases).toContain("灰飞虱");
    expect(riceRaw.entries.find((e) => e.id === "brown-planthopper")).toBeUndefined();
  });

  it("禁限用名录 80 条 + 法律禁止性条款，带生效日期与来源（UI 必须显示版本日期，票 29）", () => {
    expect(banRaw.entries.length).toBe(80);
    expect(legalRaw.entries.length).toBeGreaterThan(0);
    expect(banRaw.versionDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const banText = readFileSync(path.join(knowledgeDir, "shared/banlist.json"), "utf8");
    expect(banText).toContain("公告");
  });

  it("机理分组映射表非空", () => {
    expect(iracRaw.entries.length).toBeGreaterThanOrEqual(20);
  });

  it("三作物 L0 入口词表 / L1 非病害排除层 / L2 鉴别均存在且有内容；权威源目录非空", () => {
    for (const crop of ["rice", "wheat", "maize"] as const) {
      const l0 = read(`${crop}/l0-lexicon.json`) as { entries: unknown[] };
      const l1 = read(`${crop}/l1-non-disease.json`) as { entries: unknown[] };
      const l2 = read(`${crop}/l2-differentials.json`) as { entries: unknown[] };
      expect(l0.entries.length).toBeGreaterThan(5);
      expect(l1.entries.length).toBeGreaterThanOrEqual(5);
      expect(l2.entries.length).toBeGreaterThanOrEqual(1);
    }
    const auth = read("shared/authority-sources.json") as { groups: unknown[] };
    expect(auth.groups.length).toBeGreaterThanOrEqual(3);
  });
});
