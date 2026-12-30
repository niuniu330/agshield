/** 桥接路由（bridge-router 纯函数）：官方 pack 按会话作物限定、第三方收窄、结构化键透传与结果校验。 */
import { describe, expect, it } from "vitest";
import { kbSearchParamsSchema, resolvePackCrop, type KbSearchParams, type KbSearchResult, type PackInfo } from "@agri/domain";
import { buildOfficialKbSearchRequest, createBridgeRouter, executeKbSearch, filterPackResultsByCrop } from "../src/main/bridge-router.js";

const officialPack = (overrides: Partial<PackInfo> = {}): PackInfo => ({
  id: "builtin-wheat",
  name: "小麦",
  crop: "小麦",
  knowledgePointer: "wheat",
  version: "1.0.0",
  official: true,
  license: "",
  description: "",
  libraries: ["shared", "pack", "user-archive"],
  skills: [],
  builtin: true,
  ...overrides,
});

const thirdPartyPack = (overrides: Partial<PackInfo> = {}): PackInfo => ({
  id: "third-party",
  name: "第三方包",
  crop: "小麦",
  version: "0.1.0",
  official: false,
  license: "MIT",
  description: "",
  libraries: ["user-archive"],
  skills: [],
  builtin: false,
  ...overrides,
});

const packHit = (overrides: Partial<KbSearchResult> = {}): KbSearchResult => ({
  id: "entity:wheat:1",
  title: "小麦锈病",
  snippet: "条锈病",
  library: "pack",
  ref: "NY/T 1",
  versionDate: "2026-12-25",
  crop: "wheat",
  layer: "entities",
  ...overrides,
});

function kbParams(overrides: Partial<KbSearchParams> = {}): KbSearchParams {
  return kbSearchParamsSchema.parse({ library: "pack", query: "锈病", ...overrides });
}

describe("resolvePackCrop", () => {
  it("knowledgePointer 优先；缺失时按 crop 名称/代码映射；无法识别返回 null", () => {
    expect(resolvePackCrop({ crop: "作物", knowledgePointer: "maize" })).toBe("maize");
    expect(resolvePackCrop({ crop: "水稻", knowledgePointer: null })).toBe("rice");
    expect(resolvePackCrop({ crop: "WHEAT" })).toBe("wheat");
    expect(resolvePackCrop({ crop: "玉米" })).toBe("maize");
    expect(resolvePackCrop({ crop: "谷子" })).toBeNull();
  });
});

describe("buildOfficialKbSearchRequest（官方 pack 限定作物）", () => {
  it("pack 查询使用会话包 crop，忽略 agent 传入的 crop；layer 与结构化键原样透传", () => {
    const req = buildOfficialKbSearchRequest(
      kbParams({
        library: "pack",
        crop: "maize",
        layer: "L3",
        entityId: "wheat-rust",
        activeIngredient: "三唑酮",
        registrationNumber: "PD20101234",
        foodCategory: "小麦",
        limit: 3,
      }),
      officialPack({ crop: "小麦", knowledgePointer: "wheat" }),
    );
    expect(req).toEqual({
      library: "pack",
      query: "锈病",
      limit: 3,
      crop: "wheat",
      layer: "L3",
      entityId: "wheat-rust",
      activeIngredient: "三唑酮",
      registrationNumber: "PD20101234",
      foodCategory: "小麦",
    });
  });

  it("shared 查询跨作物，不透传 crop；结构化键/层仍透传（layer 不再接受 shared）", () => {
    const req = buildOfficialKbSearchRequest(
      kbParams({ library: "shared", crop: "rice", activeIngredient: "吡虫啉" }),
      officialPack(),
    );
    expect(req).toEqual({
      library: "shared",
      query: "锈病",
      activeIngredient: "吡虫啉",
    });
    expect("crop" in req).toBe(false);
    // 共享分区由 library:"shared" 表达；layer:"shared" 已从查询枚举移除，schema 直接拒绝
    expect(() => kbParams({ library: "shared", query: "禁限用名录", layer: "shared" as never })).toThrow();
  });

  it("第三方包只能 user-archive：官方库路由抛错；user-archive 不进入官方库路由", () => {
    expect(() => buildOfficialKbSearchRequest(kbParams(), thirdPartyPack())).toThrow(/第三方/);
    expect(() => buildOfficialKbSearchRequest(kbParams({ library: "shared" }), thirdPartyPack())).toThrow(/第三方/);
    expect(() => buildOfficialKbSearchRequest(kbParams({ library: "user-archive" }), officialPack())).toThrow(/user-archive/);
  });

  it("官方包缺合法 crop/knowledgePointer 时 pack 查询明确报错", () => {
    expect(() => buildOfficialKbSearchRequest(kbParams(), officialPack({ crop: "谷子", knowledgePointer: null }))).toThrow(/未绑定官方作物分区/);
  });

  it("严格 schema：未知键/非法枚举被拒绝（不在路由层静默丢弃）", () => {
    const bad = { library: "pack", query: "锈病", crop: "barley" } as unknown as KbSearchParams;
    expect(() => buildOfficialKbSearchRequest(bad, officialPack())).toThrow();
    const extra = { library: "pack", query: "锈病", extra: 1 } as unknown as KbSearchParams;
    expect(() => buildOfficialKbSearchRequest(extra, officialPack())).toThrow();
  });
});

describe("filterPackResultsByCrop", () => {
  it("保留当前作物结果与无 crop 的结果，过滤其他作物", () => {
    const rows = [
      packHit({ id: "a", crop: "wheat" }),
      packHit({ id: "b", crop: "rice" }),
      packHit({ id: "c", crop: undefined }),
      packHit({ id: "d", crop: "maize" }),
    ];
    expect(filterPackResultsByCrop(rows, "wheat").map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("executeKbSearch（桥接策略）", () => {
  it("user-archive 只查本地库、忽略 crop/layer/结构化键，输出带本地文件出处", () => {
    let officialCalled = false;
    const results = executeKbSearch(
      kbParams({ library: "user-archive", query: "本地笔记", crop: "rice", layer: "L3", entityId: "x" }),
      null,
      {
        search: () => {
          officialCalled = true;
          return [];
        },
      },
      { search: (query, limit) => [{ id: "u1", title: query, snippet: "s", ref: "notes.md", path: "p", limit }] as never },
    );
    expect(officialCalled).toBe(false);
    expect(results).toEqual([{ id: "u1", title: "本地笔记", snippet: "s", library: "user-archive", ref: "notes.md（本地文件）" }]);
  });

  it("user-archive 无 query 时返回空集合，不伪造命中", () => {
    let archiveCalls = 0;
    const results = executeKbSearch(
      kbParams({ library: "user-archive", query: "", entityId: "rice-blast" }),
      null,
      { search: () => [] },
      {
        search: () => {
          archiveCalls += 1;
          return [];
        },
      },
    );
    expect(results).toEqual([]);
    expect(archiveCalls).toBe(1);
  });

  it("官方 pack 按会话 crop 路由并兜底过滤跨作物结果；结果保留 ref/versionDate/crop/layer", () => {
    const requests: unknown[] = [];
    const results = executeKbSearch(
      kbParams({ library: "pack", query: "锈病", crop: "maize", layer: "L3", activeIngredient: "三唑酮" }),
      officialPack({ crop: "小麦", knowledgePointer: "wheat" }),
      {
        search: (req) => {
          requests.push(req);
          return [
            packHit({ id: "w1" }),
            packHit({ id: "r1", crop: "rice" }),
            packHit({ id: "n1", crop: undefined }),
          ];
        },
      },
      { search: () => [] },
    );
    expect(requests).toEqual([
      {
        library: "pack",
        query: "锈病",
        layer: "L3",
        activeIngredient: "三唑酮",
        crop: "wheat",
      },
    ]);
    expect(results.map((r) => r.id)).toEqual(["w1", "n1"]);
    expect(results[0]).toMatchObject({ ref: "NY/T 1", versionDate: "2026-12-25", crop: "wheat", layer: "entities" });
  });

  it("桥入口传入带 sessionId 的参数（a2mBridgeCommands 解析结果）可正常执行", () => {
    const withSession = { sessionId: "s1", ...kbParams({ library: "pack", query: "锈病" }) };
    const results = executeKbSearch(withSession, officialPack(), { search: () => [packHit({ id: "w1" })] }, { search: () => [] });
    expect(results.map((r) => r.id)).toEqual(["w1"]);
    const extra = { sessionId: "s1", ...kbParams(), rogue: 1 } as unknown as KbSearchParams & { sessionId: string };
    expect(() => executeKbSearch(extra, officialPack(), { search: () => [] }, { search: () => [] })).toThrow();
  });

  it("官方 shared 跨作物，不传 crop，结果不按作物过滤", () => {
    const requests: unknown[] = [];
    const results = executeKbSearch(
      kbParams({ library: "shared", query: "禁限用名录", crop: "maize" }),
      officialPack({ crop: "水稻", knowledgePointer: "rice" }),
      {
        search: (req) => {
          requests.push(req);
          return [
            packHit({ id: "s1", library: "shared", crop: "wheat", layer: "shared" }),
            packHit({ id: "s2", library: "shared", crop: "rice", layer: "shared" }),
          ];
        },
      },
      { search: () => [] },
    );
    expect(requests).toEqual([{ library: "shared", query: "禁限用名录" }]);
    expect(results.map((r) => r.id)).toEqual(["s1", "s2"]);
  });

  it("官方结果过滤非法行（schema 校验）；第三方包官方库访问被拒；未打开会话无 pack 报错", () => {
    const valid = executeKbSearch(
      kbParams(),
      officialPack(),
      {
        search: () =>
          [
            packHit({ id: "ok" }),
            { id: "bad", title: "坏行" } as unknown as KbSearchResult,
          ],
      },
      { search: () => [] },
    );
    expect(valid.map((r) => r.id)).toEqual(["ok"]);

    expect(() =>
      executeKbSearch(kbParams(), thirdPartyPack(), { search: () => [] }, { search: () => [] }),
    ).toThrow(/第三方/);
    expect(() => executeKbSearch(kbParams(), null, { search: () => [] }, { search: () => [] })).toThrow(/会话未打开/);
  });
});

describe("createBridgeRouter（桥接 router module 的真实路由）", () => {
  const makeRouter = (over: { workspaceId?: string | null; mcpCall?: (s: string, t: string, a: Record<string, unknown>, o?: { workspaceId?: string | null }) => Promise<unknown> } = {}) => {
    const store = {
      sessionRecord: () => ({ workspaceId: over.workspaceId ?? "w1", cropPack: null }),
      recallMemory: () => ({ title: "t", brief: "b", body: {}, createdAt: 1 }),
      workspaceIdOf: () => over.workspaceId ?? "w1",
    };
    const mcp = {
      call: async (s: string, t: string, a: Record<string, unknown>, o?: { workspaceId?: string | null }) =>
        over.mcpCall ? (over.mcpCall(s, t, a, o) as never) : { content: [], isError: false, structuredContent: { server: s, tool: t } },
    };
    const officialKb = { search: (req: { crop?: string }) => [packHit({ id: "o1", crop: req.crop as KbSearchResult["crop"] })] };
    const userArchive = { search: (query: string) => [{ id: "u1", title: query, snippet: "s", ref: "notes.md" }] };
    return createBridgeRouter({ store: store as never, mcp: mcp as never, officialKb: officialKb as never, userArchive: userArchive as never, readAsset: () => ({ error: "缺图" }) });
  };

  it("kb.search 用会话记住的 pack 限定作物；user-archive 不需要 pack", async () => {
    const router = makeRouter();
    router.rememberSessionPack("s1", { official: true, crop: "小麦", knowledgePointer: "wheat" });
    const packRes = await router.route("kb.search", { sessionId: "s1", library: "pack", query: "锈病", crop: "rice" });
    expect(packRes.ok).toBe(true);
    if (packRes.ok) {
      const hits = packRes.result as KbSearchResult[];
      expect(hits[0]?.crop).toBe("wheat");
    }
    router.forgetSession("s1");
    expect((await router.route("kb.search", { sessionId: "s1", library: "pack", query: "锈病" })).ok).toBe(false);
    const archive = await router.route("kb.search", { sessionId: "s1", library: "user-archive", query: "本地" });
    expect(archive.ok).toBe(true);
    if (archive.ok) expect(Array.isArray(archive.result)).toBe(true);
  });

  it("mcp.call 按会话所属工作区解析设备；asset.read 透传读取结果；未知命令返回 unknown_cmd", async () => {
    const seen: Array<string | null | undefined> = [];
    const router = makeRouter({
      workspaceId: "w7",
      mcpCall: async (serverId, tool, _args, opts) => {
        seen.push(opts?.workspaceId);
        return { content: [{ type: "text", text: `${serverId}/${tool}` }], isError: false };
      },
    });
    const mcpRes = await router.route("mcp.call", { sessionId: "s1", serverId: "sensor", tool: "get_current_reading", args: {} });
    expect(mcpRes.ok).toBe(true);
    expect(seen).toEqual(["w7"]);
    const assetRes = await router.route("asset.read", { sessionId: "s1", assetId: "missing" });
    expect(assetRes).toEqual({ ok: true, result: { error: "缺图" } });
    const unknown = await router.route("no.such", {});
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe("unknown_cmd");
  });

  it("redline.check 按会话作物核对；第三方包拒绝；现在时刻（情境日期）透传", async () => {
    const seen: Array<{ substances: string[]; crop: string; at: Date | undefined }> = [];
    const store = {
      sessionRecord: () => ({ workspaceId: "w1", cropPack: null }),
      recallMemory: () => null,
      workspaceIdOf: () => "w1",
    };
    const officialKb = {
      search: () => [],
      checkRedline: (substances: string[], crop: string, at?: Date) => {
        seen.push({ substances, crop, at });
        return {
          crop,
          effectiveFrom: "2026-07-13",
          source: "公告第1039号",
          judgements: substances.map((s) => ({ substance: s, normalized: s, verdict: s === "甲胺磷" ? "PROHIBITED" : "NOT_LISTED", reason: "r" })),
        };
      },
    };
    const router = createBridgeRouter({ store: store as never, mcp: { call: async () => ({ content: [], isError: false }) } as never, officialKb: officialKb as never, userArchive: { search: () => [] } as never, readAsset: () => null, now: () => new Date("2026-08-06T12:00:00") });
    router.rememberSessionPack("s1", { official: true, crop: "玉米", knowledgePointer: "maize" });
    const res = await router.route("redline.check", { sessionId: "s1", substances: ["甲胺磷", "三环唑"] });
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.crop).toBe("玉米");
    expect(seen[0]?.at?.getMonth()).toBe(7);
    if (res.ok) expect((res.result as { judgements: Array<{ verdict: string }> }).judgements.map((j) => j.verdict)).toEqual(["PROHIBITED", "NOT_LISTED"]);

    router.rememberSessionPack("s2", { official: false, crop: "谷子" });
    const denied = await router.route("redline.check", { sessionId: "s2", substances: ["甲胺磷"] });
    expect(denied.ok).toBe(false);
    const missing = await router.route("redline.check", { sessionId: "nope", substances: ["甲胺磷"] });
    expect(missing.ok).toBe(false);
  });

  it("过期桥请求或坏参数转成 ok:false 而不抛错", async () => {
    const router = makeRouter();
    const bad = await router.route("kb.search", { sessionId: "s1", library: "pack" });
    expect(bad.ok).toBe(false);
    const noParam = await router.route("memory.recall", { sessionId: "s1" });
    expect(noParam.ok).toBe(false);
  });
});
