/** 官方知识库数据契约（spec.md §4）最小合成夹具：三作物合法数据 + 典型坏数据定位。 */
import { describe, expect, it } from "vitest";
import { KB_CROPS as CROPS } from "@agri/domain";
import { isThresholdUnit, validateCropPack, validateKnowledgeBundle, validateSharedPartition } from "../src/main/kb/schema.js";
import { PROFILES, asRecord, citation, entriesOf, firstCitation, gap, makePack, makeShared, makeValidBundle, resign } from "./kb-fixture.js";

describe("官方知识库 schema：三作物合法夹具", () => {
  it("shared + rice/wheat/maize 全部通过整库校验", () => {
    const bundle = makeValidBundle();
    const result = validateKnowledgeBundle(bundle);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("单分区入口与整库入口一致通过", () => {
    const shared = makeShared();
    expect(validateSharedPartition(shared).ok).toBe(true);
    for (const crop of CROPS) {
      expect(validateCropPack(crop, makePack(PROFILES[crop])).ok).toBe(true);
    }
  });

  it("显式缺口空表合法", () => {
    const pack = makePack(PROFILES.rice);
    const doses = asRecord(pack["l3-doses.json"]);
    doses.entries = [];
    doses.gaps = [gap("未检索到可核验的剂量依据", "按登记标签与当地植保部门指导")];
    expect(validateCropPack("rice", resign(pack)).ok).toBe(true);
  });

  it("剂量底本：DB32/T 4715—2024 附录B/表B 定位合法，缺附录B定位非法，ICAMA 标签不冒充剂量出处", () => {
    const ok = makePack(PROFILES.rice);
    const okDose = entriesOf(ok, "l3-doses.json")[0]!;
    okDose.citations = [
      citation("DB32/T 4715—2024 附录B 表B.1 稻瘟病 三环唑 每667m²用量", {
        authority: "L3",
        title: "DB32/T 4715—2024 水稻病虫害绿色防控技术规程",
        publisher: "江苏省市场监督管理局",
        publishedAt: "2024",
      }),
    ];
    expect(validateCropPack("rice", resign(ok)).ok).toBe(true);

    const noAppendix = makePack(PROFILES.rice);
    const badDose = entriesOf(noAppendix, "l3-doses.json")[0]!;
    badDose.citations = [
      citation("DB32/T 4715—2024 表1 稻瘟病 病穴率", {
        authority: "L3",
        title: "DB32/T 4715—2024 水稻病虫害绿色防控技术规程",
        publisher: "江苏省市场监督管理局",
        publishedAt: "2024",
      }),
    ];
    const r1 = validateCropPack("rice", resign(noAppendix));
    expect(
      r1.errors.some(
        (e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations" && /GB\/T 8321|DB32\/T 4715/.test(e.message),
      ),
    ).toBe(true);

    const icama = makePack(PROFILES.rice);
    const icamaDose = entriesOf(icama, "l3-doses.json")[0]!;
    icamaDose.citations = [
      citation("PD20101234 标签核准日期2010-05-10 水稻稻瘟病", {
        authority: "L3",
        title: "PD20101234 农药登记标签",
        publisher: "农业农村部农药检定所",
        publishedAt: "2010-05-10",
      }),
    ];
    const r2 = validateCropPack("rice", resign(icama));
    expect(r2.errors.some((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations")).toBe(true);
  });

  it("阈值单位白名单：块/亩、头/亩、个/百丛、头/百穴 可用，非法单位仍拒收", () => {
    for (const unit of ["块/亩", "头/亩", "个/百丛", "头/百穴", "头/百丛", "株/㎡"]) {
      expect(isThresholdUnit(unit)).toBe(true);
    }
    expect(isThresholdUnit("块/公顷")).toBe(false);

    const pack = makePack(PROFILES.rice);
    entriesOf(pack, "l3-thresholds.json")[0]!.unit = "块/亩";
    expect(validateCropPack("rice", resign(pack)).ok).toBe(true);

    const bad = makePack(PROFILES.rice);
    entriesOf(bad, "l3-thresholds.json")[0]!.unit = "块/公顷";
    const err = validateCropPack("rice", resign(bad)).errors.find(
      (e) => e.file === "rice/l3-thresholds.json" && e.path === "entries[0].unit",
    );
    expect(err).toBeDefined();
    expect(err?.message).toContain("非法阈值单位");
  });
});

describe("官方知识库 schema：典型坏数据定位到文件 + 记录路径", () => {
  it("缺出处：实体 citations 为空", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "entities.json")[0]!.citations = [];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "entries[0].citations");
    expect(err).toBeDefined();
    expect(err?.code).toBe("schema");
  });

  it("自指出处：官方知识库·某分区", () => {
    const files = makePack(PROFILES.rice);
    const entity = entriesOf(files, "entities.json")[0]!;
    firstCitation(entity).ref = "官方知识库·水稻分区·稻瘟病";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "entries[0].citations[0].ref");
    expect(err).toBeDefined();
    expect(err?.message).toContain("自指");
  });

  it("泛引出处：剂量仅写标准号无部分/表行", () => {
    const files = makePack(PROFILES.rice);
    const dose = entriesOf(files, "l3-doses.json")[0]!;
    firstCitation(dose).ref = "GB/T 8321";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].citations[0].ref");
    expect(err).toBeDefined();
    expect(err?.message).toContain("禁止泛引");
  });

  it("未知实体引用：阈值指向不存在的实体", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l3-thresholds.json")[0]!.entityId = "rice-unknown";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-thresholds.json" && e.path === "entries[0].entityId");
    expect(err).toBeDefined();
    expect(err?.code).toBe("unknown-entity");
  });

  it("未知实体引用：L0 映射到不存在的实体", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l0-lexicon.json")[0]!.mapsToEntityIds = ["rice-nope"];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find(
      (e) => e.file === "rice/l0-lexicon.json" && e.path === "entries[0].mapsToEntityIds[0]",
    );
    expect(err?.code).toBe("unknown-entity");
  });

  it("无缺口空表：entries 为空且 gaps 为空", () => {
    const files = makePack(PROFILES.rice);
    const doses = asRecord(files["l3-doses.json"]);
    doses.entries = [];
    doses.gaps = [];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-doses.json" && e.path === "entries");
    expect(err).toBeDefined();
    expect(err?.message).toContain("gaps");
  });

  it("非法剂量单位：ppm 不在剂量白名单", () => {
    const files = makePack(PROFILES.rice);
    const dose = entriesOf(files, "l3-doses.json")[0]!;
    asRecord(dose.dosage).unit = "ppm";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-doses.json" && e.path === "entries[0].dosage.unit");
    expect(err).toBeDefined();
    expect(err?.message).toContain("非法剂量单位");
  });

  it("L2 鉴别特征缺少某实体的观察值", () => {
    const files = makePack(PROFILES.rice);
    const l2 = entriesOf(files, "l2-differentials.json")[0]!;
    const features = l2.features;
    if (!Array.isArray(features)) throw new Error("fixture: no features");
    const observations = asRecord(asRecord(features[0]).observations);
    delete observations[PROFILES.rice.entityB];
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find(
      (e) =>
        e.file === "rice/l2-differentials.json" &&
        e.path === `entries[0].features[0].observations.${PROFILES.rice.entityB}`,
    );
    expect(err).toBeDefined();
  });

  it("L0 生育期词映射到 L4 不存在的阶段", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l0-lexicon.json")[1]!.mapsToStage = "不存在的生育期";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l0-lexicon.json" && e.path === "entries[1].mapsToStage");
    expect(err?.code).toBe("unknown-stage");
  });

  it("MRL 食品类别不能简单写作物名", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l3-mrl.json")[0]!.foodCategory = "水稻";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-mrl.json" && e.path === "entries[0].foodCategory");
    expect(err).toBeDefined();
  });

  it("邻域约束无部级明文不能冒充法定禁用", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l3-neighborhood.json")[0]!.constraintLevel = "prohibited";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-neighborhood.json" && e.path === "entries[0].constraintLevel");
    expect(err).toBeDefined();
    expect(err?.message).toContain("warning");
  });

  it("抗性记录出处必须包含监测年份", () => {
    const files = makePack(PROFILES.rice);
    entriesOf(files, "l3-resistance.json")[0]!.monitorYear = 2019;
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/l3-resistance.json" && e.path === "entries[0].monitorYear");
    expect(err).toBeDefined();
  });

  it("版本日期不一致与非法日期", () => {
    const mismatched = makePack(PROFILES.rice);
    asRecord(mismatched["entities.json"]).versionDate = "2026-11-01";
    const r1 = validateCropPack("rice", resign(mismatched));
    expect(
      r1.errors.some(
        (e) => e.file === "rice/entities.json" && e.path === "versionDate" && e.code === "version-mismatch",
      ),
    ).toBe(true);

    const invalid = makePack(PROFILES.rice);
    asRecord(invalid["manifest.json"]).versionDate = "2026-02-30";
    const r2 = validateCropPack("rice", resign(invalid));
    expect(r2.errors.some((e) => e.file === "rice/manifest.json" && e.path === "versionDate")).toBe(true);
  });

  it("manifest 记录数/构建校验值不一致", () => {
    const countBad = makePack(PROFILES.rice);
    const manifest = asRecord(countBad["manifest.json"]);
    const files = manifest.files;
    if (!Array.isArray(files)) throw new Error("fixture: no manifest files");
    const first = asRecord(files[0]);
    first.records = Number(first.records) + 1;
    const r1 = validateCropPack("rice", countBad);
    expect(r1.errors.some((e) => e.file === "rice/manifest.json" && e.path === "files[0].records")).toBe(true);

    const checksumBad = makePack(PROFILES.rice);
    asRecord(checksumBad["entities.json"]).note = "改过但未重算校验值";
    const r2 = validateCropPack("rice", checksumBad);
    expect(
      r2.errors.some((e) => e.file === "rice/manifest.json" && e.path === "build.checksum" && e.code === "checksum-mismatch"),
    ).toBe(true);
  });

  it("文件 crop 与包目录不一致", () => {
    const files = makePack(PROFILES.rice);
    asRecord(files["entities.json"]).crop = "wheat";
    const result = validateCropPack("rice", resign(files));
    const err = result.errors.find((e) => e.file === "rice/entities.json" && e.path === "crop");
    expect(err?.code).toBe("crop-mismatch");
  });

  it("共享分区：别名指向未知标准名", () => {
    const shared = makeShared();
    const aliases = asRecord(shared["pesticide-aliases.json"]);
    aliases.aliases = { "不存在的别名": "不存在的标准名" };
    const result = validateSharedPartition(resign(shared));
    const err = result.errors.find(
      (e) => e.file === "shared/pesticide-aliases.json" && e.path === "aliases.不存在的别名",
    );
    expect(err).toBeDefined();
  });

  it("共享分区：缺少法律禁止性条款", () => {
    const shared = makeShared();
    delete asRecord(shared["banlist.json"]).legalProhibitions;
    const result = validateSharedPartition(resign(shared));
    const err = result.errors.find(
      (e) => e.file === "shared/banlist.json" && e.path === "legalProhibitions" && e.code === "missing-legal-prohibitions",
    );
    expect(err).toBeDefined();
  });
});
