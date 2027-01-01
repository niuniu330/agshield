/** renderer store：知识库按作物分区加载、独立缓存、不覆盖他人状态；作物分区解析与第三方包收窄。 */
import fc from "fast-check";
import { describe, expect, it, beforeEach, vi } from "vitest";
import { CROP_LABELS, resolvePackCrop, type InstalledPack, type KbCrop, type KbEntity, type KbMeta } from "@agri/domain";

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

import { useStore } from "../src/renderer/store";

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
  useStore.setState({ kbCrop: "rice", kbByCrop: {} });
});

describe("resolvePackCrop（按包解析官方知识库分区）", () => {
  it("knowledgePointer 优先，其次 crop 文案/代码；第三方/自由文案返回 null（不假装有官方分区）", () => {
    expect(resolvePackCrop(pack({ knowledgePointer: "maize", crop: "水稻" }))).toBe("maize");
    expect(resolvePackCrop(pack({ knowledgePointer: null, crop: "小麦" }))).toBe("wheat");
    expect(resolvePackCrop(pack({ crop: "玉米" }))).toBe("maize");
    expect(resolvePackCrop(pack({ crop: "WHEAT" }))).toBe("wheat");
    expect(resolvePackCrop(pack({ official: false, libraries: ["user-archive"], crop: "自定义" }))).toBeNull();
    expect(CROP_LABELS).toEqual({ rice: "水稻", wheat: "小麦", maize: "玉米" });
  });
});

describe("store 知识库作物分区（按 crop 加载 / 独立缓存 / 不覆盖他人）", () => {
  it("refreshKb(crop) 带 crop 请求并写入该作物缓存（含 crop 字段）", async () => {
    await useStore.getState().refreshKb("wheat");
    const kbCalls = calls.filter((c) => c.cmd.startsWith("kb."));
    expect(kbCalls).toEqual([
      { cmd: "kb.entities", params: { crop: "wheat" } },
      { cmd: "kb.meta", params: { crop: "wheat" } },
    ]);
    const s = useStore.getState();
    // 当前视图分区仍是 rice（未 selectKbCrop）：数据只进 wheat 缓存，不影响当前分区。
    expect(s.kbByCrop.wheat?.entities.map((e) => e.id)).toEqual(["stripe", "powdery"]);
    expect(s.kbByCrop.wheat?.meta?.crop).toBe("wheat");
    expect(s.kbByCrop.rice).toBeUndefined();
  });

  it("selectKbCrop 切换分区：显示该作物真实实体/元数据，不覆盖其他作物缓存", async () => {
    await useStore.getState().selectKbCrop("rice");
    await useStore.getState().selectKbCrop("wheat");
    let s = useStore.getState();
    expect(s.kbCrop).toBe("wheat");
    expect(s.kbByCrop.wheat?.entities.map((e) => e.id)).toEqual(["stripe", "powdery"]);
    expect(s.kbByCrop.wheat?.meta?.crop).toBe("wheat");
    // 切回 rice 用缓存（不再请求）且 wheat 缓存仍在
    calls.length = 0;
    await useStore.getState().selectKbCrop("rice");
    s = useStore.getState();
    expect(s.kbByCrop.rice?.entities.map((e) => e.id)).toEqual(["blast"]);
    expect(s.kbByCrop.wheat?.entities).toHaveLength(2);
    expect(s.kbByCrop.rice?.entities).toHaveLength(1);
  });

  it("空分区（wheat/maize 未迁移）如实返回空数组，不伪造实体；元数据保留 crop", async () => {
    await useStore.getState().selectKbCrop("maize");
    const s = useStore.getState();
    expect(s.kbByCrop.maize?.entities).toEqual([]);
    expect(s.kbByCrop.maize?.meta?.crop).toBe("maize");
    expect(s.kbByCrop.maize?.meta?.banlistCount).toBe(80);
  });

  it("丢失 crop 字段的旧实体负载按目标 crop 补全（迁移期兼容）", async () => {
    responses["entities:rice"] = [{ ...entity("rice", "legacy"), crop: undefined }];
    await useStore.getState().selectKbCrop("rice");
    expect(useStore.getState().kbByCrop.rice?.entities[0]?.crop).toBe("rice");
  });
});

it("e4633e5 · 957b793 · 延迟打开、设备响应和删除交错时保留最新选择与快照", async () => {
  await fc.assert(fc.asyncProperty(fc.uuid(), fc.constantFrom("other", "same", "delete", "new", "market"), async (id, action) => {
    useStore.setState({ bySession: {}, activeSessionId: id, sessionDevices: { sensor: false, camera: false }, view: "chat" });
    const store = useStore.getState();
    const old = Promise.withResolvers<unknown>();
    const device = Promise.withResolvers<unknown>();
    responses["session.list"] = [];
    responses["session.devices"] = device.promise;
    responses["session.open"] = old.promise;
    const prior = store.openSession(id, "old");
    const poll = store.refreshSessionDevices();
    const current = action === "other" ? id + "-b" : id;
    if (action === "delete") await store.deleteSession(id);
    else if (action === "new") store.startNewSession();
    else if (action === "market") store.setView("market");
    else {
      responses["session.open"] = { rows: [], status: "streaming", devices: { sensor: true, camera: false } };
      await store.openSession(current, "new");
    }
    device.resolve({ sensor: false, camera: true });
    old.resolve({ rows: [], status: "idle" });
    await Promise.all([poll, prior]);
    const s = useStore.getState();
    if (action === "delete" || action === "new") expect(s.activeSessionId).toBeNull();
    if (action === "delete") expect(s.bySession[id]).toBeUndefined();
    if (action === "market") expect(s.view).toBe("market");
    if (action === "other" || action === "same") {
      expect(s.activeSessionId).toBe(current);
      expect(s.focusTurn?.id).toBe("new");
      expect(s.bySession[current]?.status).toBe("streaming");
      expect(s.sessionDevices).toEqual({ sensor: true, camera: false });
    }
  }));
});
