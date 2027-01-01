import { expect, it } from "vitest";
import fc from "fast-check";
import {
  acceptDiagnosisReport, acceptPreventionReport, createEvidenceLedger, deriveToolRows,
  kbSearchParamsSchema, memoryBodyInputSchema, cropFromName, cropLabel, CROP_LABELS, KB_CROPS,
} from "../src/index.js";

it("8353406 · efd1291 · 网关序列化等价，失败可重试，每种卡每轮至多一次；引用由凭证决定", () => {
  fc.assert(fc.property(fc.uuid(), fc.string(), fc.boolean(), (citeId, text, encoded) => {
    const ledger = createEvidenceLedger();
    const evidence = { citeId, title: "来源", ref: "文档", library: "pack" as const };
    ledger.recordCitation(evidence);
    const nest = (value: unknown) => encoded ? JSON.stringify(value) : value;
    const payload = { entity: "A", crop: "水稻", evidence: nest([text]), confidence: nest(0.75),
      citations: nest([{ id: "1", citeId, title: text, url: "https://invalid.example/" },
        { id: "2", citeId: "unknown", ref: text, library: "pack", title: "未检索" }]) };
    expect(acceptDiagnosisReport({ ...payload, confidence: " " }, ledger).status).toBe("invalid");
    const first = acceptDiagnosisReport(payload, ledger);
    expect(first.status).toBe("ok");
    if (first.status !== "ok") throw new Error(first.status);
    expect(first.card.citations).toEqual([{ ...evidence, id: "1" }]);
    expect(first.card.evidence).toEqual([text]);
    expect(deriveToolRows("report_diagnosis", first.card)).toEqual([{ kind: "diagnosis", card: first.card }]);
    expect(acceptDiagnosisReport(payload, ledger).status).toBe("skipped");
    ledger.beginTurn();
    expect(acceptDiagnosisReport(payload, ledger)).toEqual(first);
  }));
});

it("f87fd49 · efd1291 · 数值必须有出处，复配成分均须核对，禁用优先，农艺措施不计入核对", () => {
  const state = fc.constantFrom("PROHIBITED" as const, "RESTRICTED_OTHER" as const, "NOT_LISTED" as const, null);
  fc.assert(fc.property(state, state, fc.boolean(), fc.boolean(), fc.boolean(), (a, b, hasRef, fake, interval) => {
    const ledger = createEvidenceLedger();
    ledger.recordCitation({ citeId: "doc", title: "文件", ref: "第 1 页", library: "pack" });
    const names = ["甲成分", "乙成分"];
    const activeIngredient = names.join("·");
    const params = { plans: [{ name: activeIngredient, activeIngredient, redLineChecked: fake,
      ...(interval ? { phiDays: 0 } : { dosage: "示例" }), citationIds: hasRef ? ["1"] : [] }], citations: [{ id: "1", citeId: "doc" }] };
    expect(acceptPreventionReport(params, ledger).status).toBe("rejected");
    ledger.recordRedline({ crop: "水稻", effectiveFrom: "2025-01-01", source: "测试",
      judgements: [a, b].flatMap((verdict, i) => verdict ? [{ substance: names[i]!, normalized: names[i]!, verdict, reason: "test" }] : []) });
    const result = acceptPreventionReport(params, ledger);
    const ok = hasRef && a && b && ![a, b].includes("PROHIBITED");
    expect(result.status).toBe(ok ? "ok" : "rejected");
    if (result.status === "ok") expect(result.card.plans[0]?.redLineChecked).toBe(true);
    const other = acceptPreventionReport({ plans: [{ name: "记录田间现象", redLineChecked: true }] }, ledger);
    expect(other.status).toBe(ok ? "skipped" : "ok");
    if (other.status === "ok") expect(other.card.plans[0]?.redLineChecked).toBe(false);
  }));
});

it("4312e38 · f87fd49 · 非法层、空检索、未声明记忆字段拒绝；作物代码与展示名往返", () => {
  fc.assert(fc.property(fc.constantFrom(...KB_CROPS), fc.constantFrom("", " ", "\n", "　"), fc.uuid(), (crop, space, key) => {
    expect(cropFromName(space + crop.toUpperCase())).toBe(crop);
    expect(cropFromName(cropLabel(crop))).toBe(crop);
    expect(cropLabel(crop)).toBe(CROP_LABELS[crop]);
    expect(cropFromName("constructor")).toBeNull();
    expect(memoryBodyInputSchema.safeParse({ [key]: "未知" }).success).toBe(false);
    for (const layer of ["L5", "shared"]) expect(kbSearchParamsSchema.safeParse({ library: "pack", layer, query: key }).success).toBe(false);
    for (const field of ["query", "activeIngredient", "foodCategory", "entityId", "registrationNumber"]) {
      expect(kbSearchParamsSchema.safeParse({ library: "pack", [field]: space }).success).toBe(false);
    }
  }));
});

it("efd1291 · 核对过的主干可带剂型和括注，另一种仅含相同子串的成分仍需核对", () => {
  fc.assert(fc.property(fc.constantFrom("示例甲", "示例乙", "示例丙"), fc.nat(100), fc.boolean(), (name, n, alternate) => {
    const ledger = createEvidenceLedger();
    ledger.recordRedline({ crop: "水稻", effectiveFrom: "2026-01-01", source: "测试",
      judgements: [{ substance: name, normalized: name, verdict: "NOT_LISTED", reason: "测试" }] });
    const plan = (activeIngredient: string) => acceptPreventionReport({ plans: [{ name, activeIngredient }] }, ledger);
    expect(plan("其他" + name).status).toBe("rejected");
    expect(plan(name + (alternate ? "・" : "·") + "未核对").status).toBe("rejected");
    expect(plan(n + "% " + name + "悬浮剂（测试）").status).toBe("ok");
  }));
});
