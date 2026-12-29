/** 票 08 总验收：三作物端到端检索 + 分区完整性。 */
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initOfficialKb } from "../src/main/kb/official.js";
import { openOfficialDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { validateKnowledgeDir } from "../src/main/kb/schema.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-acceptance-"));
const db: Db = openOfficialDb(resolveDirs(tmp, path.join(root, "assets")));
const kb = initOfficialKb(path.join(root, "assets/knowledge"), db);

afterAll(() => db.close());

describe("票 08 总验收", () => {
  it("validateKnowledgeDir 对完整目录 0 错误", () => {
    const r = validateKnowledgeDir(path.join(root, "assets/knowledge"));
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("三作物实体分区齐全且互不混入", () => {
    expect(kb.entities("rice").length).toBe(35);
    expect(kb.entities("wheat").length).toBe(19);
    expect(kb.entities("maize").length).toBe(20);
    expect(kb.entities("wheat").every((e) => e.crop === "wheat")).toBe(true);
    expect(kb.entities("maize").every((e) => e.crop === "maize")).toBe(true);
  });

  it("三作物端到端检索：每种作物都能命中本分区实体", () => {
    const rice = kb.search({ library: "pack", crop: "rice", query: "稻瘟病", limit: 5 });
    expect(rice.length).toBeGreaterThan(0);
    const wheat = kb.search({ library: "pack", crop: "wheat", query: "条锈病", limit: 5 });
    expect(wheat.length).toBeGreaterThan(0);
    const maize = kb.search({ library: "pack", crop: "maize", query: "草地贪夜蛾", limit: 5 });
    expect(maize.length).toBeGreaterThan(0);
  });

  it("shared 红线与登记可检索且带版本日期", () => {
    const ban = kb.search({ library: "shared", query: "六六六", limit: 3 });
    expect(ban.length).toBeGreaterThan(0);
    const reg = kb.search({ library: "shared", query: "农药登记", limit: 3 });
    expect(reg.length).toBeGreaterThan(0);
    expect(ban.some((h) => h.versionDate && /^\d{4}-\d{2}-\d{2}$/.test(h.versionDate))).toBe(true);
  });

  it("实体卡带字段级出处，禁止自指泛引", () => {
    for (const crop of ["rice", "wheat", "maize"] as const) {
      const entities = kb.entities(crop);
      expect(entities.length).toBeGreaterThan(0);
      const withCitations = entities.filter((e) => e.citations.length > 0);
      expect(withCitations.length).toBe(entities.length);
      for (const e of withCitations) {
        for (const c of e.citations) {
          expect(c.ref).not.toMatch(/^官方知识库/);
          expect(c.ref.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("名录计数与 seed 版本可用", () => {
    const ban = kb.banlist();
    expect(ban.entries.length).toBe(80);
    expect(ban.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(kb.seedVersion().length).toBeGreaterThan(0);
  });
});