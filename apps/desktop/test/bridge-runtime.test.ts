/** 知识检索 module（createKnowledgeRetrieval）+ 桥路由：检索范围、作物限定、结果校验与桥接分发。 */
import { describe, expect, it } from "vitest";
import { kbSearchParamsSchema, resolvePackCrop, type InstalledPack, type KbSearchParams, type KbSearchResult, type OfficialKbSearchRequest, type PackInfo } from "@agri/domain";
import { createBridgeRouter } from "../src/main/bridge-router.js";
import { createKnowledgeRetrieval, type PackRef } from "../src/main/kb/search.js";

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

interface FakeOfficial {
  search(req: OfficialKbSearchRequest): KbSearchResult[];
}
interface FakeArchive {
  search(query: string, limit?: number): Array<{ id: string; title: string; snippet: string; ref: string; path: string }>;
}

function makeRetrieval(
  pack: PackRef | null,
  officialKb: FakeOfficial = { search: () => [] },
  userArchive: FakeArchive = { search: () => [] },
) {
  return createKnowledgeRetrieval({ officialKb, userArchive, packForSession: () => pack });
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

describe("知识检索 module（createKnowledgeRetrieval）", () => {
  it("pack 查询强制会话作物、忽略 agent 传入 crop，结构化键原样透传并过滤跨作物结果", () => {
    const requests: OfficialKbSearchRequest[] = [];
    const retrieval = makeRetrieval(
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
    );
    const results = retrieval.searchFromBridge({
      sessionId: "s1",
      ...kbParams({
        library: "pack",
        crop: "maize",
        layer: "L3",
        entityId: "wheat-rust",
        activeIngredient: "三唑酮",
        registrationNumber: "PD20101234",
        foodCategory: "小麦",
        limit: 3,
      }),
    });
    expect(requests).toEqual([
      {
        library: "pack",
        query: "锈病",
        limit: 3,
        crop: "wheat",
        layer: "L3",
        entityId: "wheat-rust",
        activeIngredient: "三唑酮",
        registrationNumber: "PD20101234",
        foodCategory: "小麦",
      },
    ]);
    expect(results.map((r) => r.id)).toEqual(["w1", "n1"]);
    expect(results[0]).toMatchObject({ ref: "NY/T 1", versionDate: "2026-12-25", crop: "wheat", layer: "entities" });
  });

  it("shared 跨作物不传 crop，但把会话作物作为红线判定上下文；结果不按作物过滤", () => {
    const requests: OfficialKbSearchRequest[] = [];
    const retrieval = makeRetrieval(
      officialPack({ crop: "小麦", knowledgePointer: "wheat" }),
      {
        search: (req) => {
          requests.push(req);
          return [
            packHit({ id: "s1", library: "shared", crop: "wheat", layer: "shared" }),
            packHit({ id: "s2", library: "shared", crop: "rice", layer: "shared" }),
          ];
        },
      },
    );
    const results = retrieval.searchFromBridge({
      sessionId: "s1",
      ...kbParams({ library: "shared", crop: "rice", activeIngredient: "吡虫啉" }),
    });
    expect(requests).toEqual([{ library: "shared", query: "锈病", activeIngredient: "吡虫啉", cropContext: "小麦" }]);
    expect("crop" in (requests[0] ?? {})).toBe(false);
    expect(results.map((r) => r.id)).toEqual(["s1", "s2"]);
  });

  it("第三方包只能检索本地知识库：官方库路由抛错；user-archive 忽略过滤键并映射本地出处", () => {
    let officialCalled = false;
    let archiveCalls = 0;
    const retrieval = makeRetrieval(
      thirdPartyPack(),
      {
        search: () => {
          officialCalled = true;
          return [];
        },
      },
      {
        search: (query, limit) => {
          archiveCalls += 1;
          return [{ id: "u1", title: query, snippet: "s", ref: "notes.md", path: "p", limit } as never];
        },
      },
    );
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", ...kbParams() })).toThrow(/第三方/);
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", ...kbParams({ library: "shared" }) })).toThrow(/第三方/);
    const results = retrieval.searchFromBridge({
      sessionId: "s1",
      ...kbParams({ library: "user-archive", query: "本地笔记", crop: "rice", layer: "L3", entityId: "x" }),
    });
    expect(officialCalled).toBe(false);
    expect(archiveCalls).toBe(1);
    expect(results).toEqual([{ id: "u1", title: "本地笔记", snippet: "s", library: "user-archive", ref: "notes.md（本地文件）" }]);
  });

  it("user-archive 无 query 时返回空集合，不伪造命中", () => {
    let archiveCalls = 0;
    const retrieval = makeRetrieval(thirdPartyPack(), undefined, {
      search: () => {
        archiveCalls += 1;
        return [];
      },
    });
    expect(retrieval.searchFromBridge({ sessionId: "s1", ...kbParams({ library: "user-archive", query: "", entityId: "rice-blast" }) })).toEqual([]);
    expect(archiveCalls).toBe(1);
  });

  it("官方包缺合法 crop/knowledgePointer 时 pack 查询明确报错", () => {
    const retrieval = makeRetrieval(officialPack({ crop: "谷子", knowledgePointer: null }));
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", ...kbParams() })).toThrow(/未绑定官方作物分区/);
  });

  it("严格 schema：未知键 / 非法枚举 / 缺检索条件被拒绝", () => {
    const retrieval = makeRetrieval(officialPack());
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", library: "pack", query: "锈病", crop: "barley" })).toThrow();
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", library: "pack", query: "锈病", extra: 1 })).toThrow();
    expect(() => retrieval.searchFromBridge({ sessionId: "s1", library: "pack" })).toThrow();
    expect(() => kbParams({ library: "shared", query: "禁限用名录", layer: "shared" as never })).toThrow();
  });

  it("官方结果过滤非法行；未打开会话无 pack 报错", () => {
    const valid = makeRetrieval(officialPack(), {
      search: () => [packHit({ id: "ok" }), { id: "bad", title: "坏行" } as unknown as KbSearchResult],
    }).searchFromBridge({ sessionId: "s1", ...kbParams() });
    expect(valid.map((r) => r.id)).toEqual(["ok"]);
    expect(() => makeRetrieval(null).searchFromBridge({ sessionId: "s1", ...kbParams() })).toThrow(/会话未打开/);
  });
});

describe("createBridgeRouter（桥接 router module 的真实路由）", () => {
  const packRow = (over: Partial<PackInfo> = {}): InstalledPack => ({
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
    installedAt: 0,
    scriptsIgnored: false,
    ...over,
  });
  const makeRouter = (over: { workspaceId?: string | null; pack?: InstalledPack | null; mcpCall?: (s: string, t: string, a: Record<string, unknown>, o?: { workspaceId?: string | null }) => Promise<unknown> } = {}) => {
    const store = {
      sessionRecord: (id: string) => ({ workspaceId: over.workspaceId ?? "w1", cropPack: over.pack === undefined ? (id === "s2" ? packRow({ id: "third", name: "第三方包", crop: "谷子", official: false, knowledgePointer: null, libraries: ["user-archive"] }) : packRow()) : over.pack }),
      recallMemory: () => ({ title: "t", brief: "b", body: {}, createdAt: 1 }),
      workspaceIdOf: () => over.workspaceId ?? "w1",
    };
    const mcp = {
      call: async (s: string, t: string, a: Record<string, unknown>, o?: { workspaceId?: string | null }) =>
        over.mcpCall ? (over.mcpCall(s, t, a, o) as never) : { content: [], isError: false, structuredContent: { server: s, tool: t } },
    };
    const officialKb = { search: (req: OfficialKbSearchRequest) => [packHit({ id: "o1", crop: req.crop as KbSearchResult["crop"] })] };
    const userArchive = { search: (query: string) => [{ id: "u1", title: query, snippet: "s", ref: "notes.md" }] };
    return createBridgeRouter({ store: store as never, mcp: mcp as never, officialKb: officialKb as never, userArchive: userArchive as never, readAsset: () => ({ error: "缺图" }) });
  };

  it("kb.search 用会话记录里的 pack 限定作物；会话不存在时 pack 查询报错，user-archive 仍可用", async () => {
    const router = makeRouter();
    const packRes = await router.route("kb.search", { sessionId: "s1", library: "pack", query: "锈病", crop: "rice" });
    expect(packRes.ok).toBe(true);
    if (packRes.ok) {
      const hits = packRes.result as KbSearchResult[];
      expect(hits[0]?.crop).toBe("wheat");
    }
    const archive = await router.route("kb.search", { sessionId: "missing", library: "user-archive", query: "本地" });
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
      sessionRecord: (id: string) =>
        id === "nope"
          ? null
          : {
              workspaceId: "w1",
              cropPack:
                id === "s2"
                  ? packRow({ official: false, crop: "谷子", knowledgePointer: null, libraries: ["user-archive"] })
                  : packRow({ crop: "玉米", knowledgePointer: "maize" }),
            },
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
    const res = await router.route("redline.check", { sessionId: "s1", substances: ["甲胺磷", "三环唑"] });
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.crop).toBe("玉米");
    expect(seen[0]?.at?.getMonth()).toBe(7);
    if (res.ok) expect((res.result as { judgements: Array<{ verdict: string }> }).judgements.map((j) => j.verdict)).toEqual(["PROHIBITED", "NOT_LISTED"]);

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
