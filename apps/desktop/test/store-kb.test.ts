/** renderer store：知识库按作物分区加载、独立缓存、不覆盖他人状态；cropOfPack 映射与第三方包收窄。 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import type { InstalledPack, KbCrop, KbEntity, KbMeta } from "@agri/domain";

const calls: Array<{ cmd: string; params: unknown }> = [];
const responses: Record<string, unknown> = {};

vi.mock("../src/renderer/rpc", () => ({
  request: vi.fn(async (cmd: string, params?: unknown) => {
    calls.push({ cmd, params });
    if (cmd === "kb.entities") {
      const crop = (params as { crop?: KbCrop } | undefined)?.crop ?? "rice";
      return responses[`entities:${crop}`] ?? [];
    }
    if (cmd === "kb.meta") {
      const crop = (params as { crop?: KbCrop } | undefined)?.crop ?? "rice";
      return responses[`meta:${crop}`] ?? null;
    }
    return responses[cmd] ?? null;
  }),
  connect: vi.fn(async () => undefined),
  onEvent: vi.fn(() => () => undefined),
  isConnected: () => true,
}));

import { KB_CROP_LABELS, cropOfPack, useStore } from "../src/renderer/store";

const entity = (crop: KbCrop, id: string): KbEntity => ({
  id,
  name: `${crop}-${id}`,
  aliases: [],
  type: "disease",
  partition: "pack",
  crop,
  docCount: 1,
  symptoms: "s",
  conditions: "c",
  differentials: "d",
  citations: [],
  gaps: [],
});

const meta = (crop: KbCrop): KbMeta => ({
  banlistCount: 80,
  banlistEffectiveFrom: "2024-01-01",
  banlistSource: "公告",
  seedVersion: "v",
  crop,
});

const pack = (over: Partial<InstalledPack>): InstalledPack => ({
  id: "p",
  name: "p",
  crop: "水稻",
  version: "1.0.0",
  official: true,
  license: "",
  description: "",
  libraries: ["shared", "pack", "user-archive"],
  skills: [],
  builtin: true,
  installedAt: 0,
  scriptsIgnored: false,
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(responses)) delete responses[k];
  responses["entities:rice"] = [entity("rice", "blast")];
  responses["meta:rice"] = meta("rice");
  responses["entities:wheat"] = [entity("wheat", "stripe"), entity("wheat", "powdery")];
  responses["meta:wheat"] = meta("wheat");
  responses["entities:maize"] = [];
  responses["meta:maize"] = meta("maize");
  useStore.setState({ kbCrop: "rice", kbEntities: [], kbMeta: null, kbByCrop: {} });
});

describe("cropOfPack（按包解析官方知识库分区）", () => {
  it("knowledgePointer 优先，其次 crop 文案/代码；第三方/自由文案返回 null（不假装有官方分区）", () => {
    expect(cropOfPack(pack({ knowledgePointer: "maize", crop: "水稻" }))).toBe("maize");
    expect(cropOfPack(pack({ knowledgePointer: null, crop: "小麦" }))).toBe("wheat");
    expect(cropOfPack(pack({ crop: "玉米" }))).toBe("maize");
    expect(cropOfPack(pack({ crop: "WHEAT" }))).toBe("wheat");
    expect(cropOfPack(pack({ official: false, libraries: ["user-archive"], crop: "自定义" }))).toBeNull();
    expect(cropOfPack(null)).toBeNull();
    expect(KB_CROP_LABELS).toEqual({ rice: "水稻", wheat: "小麦", maize: "玉米" });
  });
});

describe("store 知识库作物分区（按 crop 加载 / 独立缓存 / 不覆盖他人）", () => {
  it("refreshKb(crop) 带 crop 请求并回填 kbEntities/kbMeta（含 crop 字段）", async () => {
    await useStore.getState().refreshKb("wheat");
    const kbCalls = calls.filter((c) => c.cmd.startsWith("kb."));
    expect(kbCalls).toEqual([
      { cmd: "kb.entities", params: { crop: "wheat" } },
      { cmd: "kb.meta", params: { crop: "wheat" } },
    ]);
    const s = useStore.getState();
    // 当前视图分区仍是 rice（未 selectKbCrop）时不误写 kbEntities；数据只进 wheat 缓存。
    expect(s.kbByCrop.wheat?.entities.map((e) => e.id)).toEqual(["stripe", "powdery"]);
    expect(s.kbByCrop.wheat?.meta?.crop).toBe("wheat");
    expect(s.kbEntities).toEqual([]);
    expect(s.kbMeta).toBeNull();
  });

  it("selectKbCrop 切换分区：显示该作物真实实体/元数据，不覆盖其他作物缓存", async () => {
    await useStore.getState().selectKbCrop("rice");
    await useStore.getState().selectKbCrop("wheat");
    let s = useStore.getState();
    expect(s.kbCrop).toBe("wheat");
    expect(s.kbEntities.map((e) => e.id)).toEqual(["stripe", "powdery"]);
    expect(s.kbMeta?.crop).toBe("wheat");
    // 切回 rice 用缓存（不再请求）且 wheat 缓存仍在
    calls.length = 0;
    await useStore.getState().selectKbCrop("rice");
    s = useStore.getState();
    expect(s.kbEntities.map((e) => e.id)).toEqual(["blast"]);
    expect(s.kbByCrop.wheat?.entities).toHaveLength(2);
    expect(s.kbByCrop.rice?.entities).toHaveLength(1);
  });

  it("空分区（wheat/maize 未迁移）如实返回空数组，不伪造实体；元数据保留 crop", async () => {
    await useStore.getState().selectKbCrop("maize");
    const s = useStore.getState();
    expect(s.kbEntities).toEqual([]);
    expect(s.kbMeta?.crop).toBe("maize");
    expect(s.kbMeta?.banlistCount).toBe(80);
  });

  it("丢失 crop 字段的旧实体负载按目标 crop 补全（迁移期兼容）", async () => {
    responses["entities:rice"] = [{ ...entity("rice", "legacy"), crop: undefined }];
    await useStore.getState().selectKbCrop("rice");
    expect(useStore.getState().kbEntities[0]?.crop).toBe("rice");
  });
});
