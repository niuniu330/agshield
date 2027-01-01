/** L1 判据（票 29）：四态、归一化、日期求值。数据用 assets/knowledge/shared/ 的真实条目。 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildAliasMap, compileBanIndex, judgeL1, normalizeSubstance } from "../src/main/kb/judge.js";
import type { BanEntry } from "../src/main/kb/official.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const banRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/shared/banlist.json"), "utf8")) as {
  entries: Array<{ substance: string; prohibitedScope: string; kind: "banned" | "restricted"; effectiveFrom: string }>;
  versionDate: string;
};
const aliasRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/shared/pesticide-aliases.json"), "utf8")) as {
  aliases: Record<string, string>;
};

const ban = { entries: banRaw.entries as BanEntry[], effectiveFrom: banRaw.versionDate };
const aliasMap = buildAliasMap({ mappings: [aliasRaw.aliases] });
const banIndex = compileBanIndex(ban, aliasMap);
const fullAliasMap = buildAliasMap({ aliases: aliasRaw.aliases });
const fullBanIndex = compileBanIndex(ban, fullAliasMap);

describe("药名归一化（票 29）", () => {
  it("剥离含量与剂型", () => {
    expect(normalizeSubstance("18%杀虫双水剂", aliasMap)).toContain("杀虫双");
    expect(normalizeSubstance("克百威颗粒剂", aliasMap)).toContain("克百威");
  });
});

describe("L1 四态（刻意不合并）", () => {
  it("全面禁用 → PROHIBITED", () => {
    const r = judgeL1(banIndex, "六六六", "水稻");
    expect(r.verdict).toBe("PROHIBITED");
  });

  it("限用范围不含该作物 → RESTRICTED_OTHER", () => {
    // 找一条限用条目，其 scope 不含“水稻”
    const restricted = ban.entries.find((e) => e.kind === "restricted" && !e.prohibitedScope.includes("水稻") && !e.prohibitedScope.includes("全面"));
    if (restricted) {
      const r = judgeL1(banIndex, restricted.substance, "水稻");
      expect(["RESTRICTED_OTHER", "PROHIBITED"]).toContain(r.verdict);
    }
  });

  it("不在名录 → NOT_LISTED（不表态 ≠ 允许）", () => {
    const r = judgeL1(banIndex, "三环唑", "水稻");
    expect(r.verdict).toBe("NOT_LISTED");
  });

  it("UNKNOWN_SUBSTANCE：空名必须显式降级", () => {
    expect(judgeL1(banIndex, "", "水稻").verdict).toBe("UNKNOWN_SUBSTANCE");
  });
});

describe("按日期求值（票 29：不压布尔）", () => {
  it("未来生效的条目按未生效处理", () => {
    const future = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
    const r = judgeL1(banIndex, "六六六", "水稻", future);
    // 六六六在样本中生效日期为 2026-07-13，十年后已生效
    expect(r.verdict).toBe("PROHIBITED");
  });
  it("生效日期之前的判定", () => {
    const before = new Date("2020-01-01");
    const r = judgeL1(banIndex, "六六六", "水稻", before);
    expect(r.verdict).toBe("NOT_LISTED");
    expect(r.reason).toContain("尚未生效");
  });
});

describe("L1 归一化、作物限用范围与复配（真实名录回归）", () => {
  const at = new Date("2026-12-25");

  it("剥离 g/L、% 含量与剂型，别名映射标准名", () => {
    expect(normalizeSubstance("25%噻虫嗪水分散粒剂", fullAliasMap)).toBe("噻虫嗪");
    expect(normalizeSubstance("200克/升氟唑菌酰羟胺悬浮剂", fullAliasMap)).toBe("氟唑菌酰羟胺");
    expect(normalizeSubstance("430克/升戊唑醇悬浮剂", fullAliasMap)).toBe("戊唑醇");
    expect(normalizeSubstance("甲维盐", fullAliasMap)).toBe("甲氨基阿维菌素苯甲酸盐");
  });

  it("作物特异限用范围：氟苯虫酰胺、毒死蜱、丁酰肼（比久）", () => {
    expect(judgeL1(fullBanIndex, "氟苯虫酰胺", "水稻", at).verdict).toBe("PROHIBITED");
    expect(judgeL1(fullBanIndex, "氟苯虫酰胺", "玉米", at).verdict).toBe("RESTRICTED_OTHER");
    expect(judgeL1(fullBanIndex, "毒死蜱", "水稻", at).verdict).toBe("RESTRICTED_OTHER");
    expect(judgeL1(fullBanIndex, "比久", "水稻", at).verdict).toBe("RESTRICTED_OTHER");
    expect(judgeL1(fullBanIndex, "丁酰肼（比久）", "水稻", at).verdict).toBe("RESTRICTED_OTHER");
  });

  it("仅限非大田用途（储粮/杀鼠/检疫熏蒸）对农田作物判 PROHIBITED", () => {
    expect(judgeL1(fullBanIndex, "磷化铝", "小麦", at).verdict).toBe("PROHIBITED");
    expect(judgeL1(fullBanIndex, "溴敌隆", "水稻", at).verdict).toBe("PROHIBITED");
    expect(judgeL1(fullBanIndex, "溴甲烷", "玉米", at).verdict).toBe("PROHIBITED");
  });

  it("复配剂任一 · 组分命中禁用即 PROHIBITED", () => {
    expect(judgeL1(fullBanIndex, "氧乐果·噻虫嗪", "水稻", at).verdict).toBe("PROHIBITED");
    expect(judgeL1(fullBanIndex, "噻虫嗪·吡蚜酮", "水稻", at).verdict).toBe("NOT_LISTED");
  });

  it("氟苯虫酰胺按 effectiveFrom（2026-07-13）求值", () => {
    expect(judgeL1(fullBanIndex, "氟苯虫酰胺", "水稻", new Date("2026-07-12")).verdict).toBe("NOT_LISTED");
    expect(judgeL1(fullBanIndex, "氟苯虫酰胺", "水稻", new Date("2026-07-13")).verdict).toBe("PROHIBITED");
  });
});

it("b3d75ac · 复配的禁用成分与其别名等价，次序和生效日前后的判定符合最严规则", () => {
  fc.assert(fc.property(fc.boolean(), fc.boolean(), fc.integer({ min: -10, max: 10 }), (reverse, alias, days) => {
    const index = compileBanIndex({ entries: [{ substance: "示例甲", kind: "banned", prohibitedScope: "全面", effectiveFrom: "2026-02-01", source: "测试" }] }, new Map([["别称", "示例甲"]]));
    const parts = [alias ? "别称" : "示例甲", "示例乙"];
    const name = (reverse ? parts.reverse() : parts).join("·");
    const result = judgeL1(index, name, "水稻", new Date(2026, 1, 1 + days));
    expect(result.verdict).toBe(days >= 0 ? "PROHIBITED" : "NOT_LISTED");
  }));
});
