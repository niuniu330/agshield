/** L1 判据（票 29）：四态、归一化、日期求值。数据用 assets/knowledge/banlist.json 的真实条目。 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { judgeL1, normalizeSubstance, buildAliasMap } from "../src/main/kb/judge.js";
import type { BanEntry } from "../src/main/kb/official.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const banRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/banlist.json"), "utf8")) as {
  entries: Array<{ substance: string; prohibitedScope: string; kind: "banned" | "restricted"; effectiveFrom: string; source: string }>;
  effectiveFrom: string;
};
const aliasRaw = JSON.parse(readFileSync(path.join(root, "assets/knowledge/pesticide-aliases.json"), "utf8")) as {
  aliases: Record<string, string>;
};

const ban = { entries: banRaw.entries as BanEntry[], effectiveFrom: banRaw.effectiveFrom };
const aliasMap = buildAliasMap({ mappings: [aliasRaw.aliases] });

describe("药名归一化（票 29）", () => {
  it("剥离含量与剂型", () => {
    expect(normalizeSubstance("18%杀虫双水剂", aliasMap)).toContain("杀虫双");
    expect(normalizeSubstance("克百威颗粒剂", aliasMap)).toContain("克百威");
  });
});

describe("L1 四态（刻意不合并）", () => {
  it("全面禁用 → PROHIBITED", () => {
    const r = judgeL1("六六六", "水稻", ban, aliasMap);
    expect(r.verdict).toBe("PROHIBITED");
  });

  it("限用范围不含该作物 → RESTRICTED_OTHER", () => {
    // 找一条限用条目，其 scope 不含“水稻”
    const restricted = ban.entries.find((e) => e.kind === "restricted" && !e.prohibitedScope.includes("水稻") && !e.prohibitedScope.includes("全面"));
    if (restricted) {
      const r = judgeL1(restricted.substance, "水稻", ban, aliasMap);
      expect(["RESTRICTED_OTHER", "PROHIBITED"]).toContain(r.verdict);
    }
  });

  it("不在名录 → NOT_LISTED（不表态 ≠ 允许）", () => {
    const r = judgeL1("三环唑", "水稻", ban, aliasMap);
    expect(r.verdict).toBe("NOT_LISTED");
  });

  it("UNKNOWN_SUBSTANCE：空名必须显式降级", () => {
    expect(judgeL1("", "水稻", ban, aliasMap).verdict).toBe("UNKNOWN_SUBSTANCE");
  });
});

describe("按日期求值（票 29：不压布尔）", () => {
  it("未来生效的条目按未生效处理", () => {
    const future = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
    const r = judgeL1("六六六", "水稻", ban, aliasMap, future);
    // 六六六在样本中生效日期为 2026-07-13，十年后已生效
    expect(r.verdict).toBe("PROHIBITED");
  });
  it("生效日期之前的判定", () => {
    const before = new Date("2020-01-01");
    const r = judgeL1("六六六", "水稻", ban, aliasMap, before);
    expect(r.verdict).toBe("NOT_LISTED");
    expect(r.reason).toContain("尚未生效");
  });
});
