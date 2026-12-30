/**
 * agent → main 桥路由（票 03 §3）：四个数据操作的解析、策略与响应信封的唯一归属。
 * AgentHost 只保留子进程 I/O（spawn / 分帧 / 握手 / 退避）；本 module 可注入内存 adapter 直接测真实路由。
 */
import {
  a2mBridgeCommands,
  CROP_LABELS,
  kbSearchParamsSchema,
  kbSearchResultSchema,
  redlineCheckResultSchema,
  resolvePackCrop,
  type AssetReadResult,
  type KbCrop,
  type KbSearchParams,
  type KbSearchResult,
  type OfficialKbSearchRequest,
  type PackInfo,
  type RedlineCheckResult,
} from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { SessionStore } from "./session-store.js";
import { toPackInfo } from "./packs.js";
import * as assets from "./assets.js";

export type PackRef = Pick<PackInfo, "official" | "crop"> & { knowledgePointer?: PackInfo["knowledgePointer"] };

/**
 * 官方库检索路由（agent-host 桥与测试共用的纯函数）：
 * - 每次调用再过一遍 kbSearchParamsSchema（strict）：桥入口已校验，这里保证任何调用点都剥不掉/混不进未知键；
 * - 第三方包只能 user-archive；
 * - pack 查询强制使用当前会话作物包限定的 crop，忽略 agent 传入的 crop（不能跨作物）；
 * - shared 跨作物，不传 crop；
 * - layer 与结构化键原样透传。
 */
export function buildOfficialKbSearchRequest(
  p: KbSearchParams,
  pack: PackRef,
): OfficialKbSearchRequest {
  const parsed = kbSearchParamsSchema.parse(p);
  if (parsed.library === "user-archive") throw new Error("user-archive 不走官方知识库");
  if (!pack.official) throw new Error("第三方技能包只能检索本地知识库（user-archive）");
  const base: OfficialKbSearchRequest = {
    library: parsed.library,
    query: parsed.query,
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    ...(parsed.layer ? { layer: parsed.layer } : {}),
    ...(parsed.entityId ? { entityId: parsed.entityId } : {}),
    ...(parsed.activeIngredient ? { activeIngredient: parsed.activeIngredient } : {}),
    ...(parsed.registrationNumber ? { registrationNumber: parsed.registrationNumber } : {}),
    ...(parsed.foodCategory ? { foodCategory: parsed.foodCategory } : {}),
  };
  if (parsed.library === "shared") return base;
  const crop = resolvePackCrop(pack);
  if (!crop) throw new Error(`当前会话技能包未绑定官方作物分区（crop=${pack.crop}）`);
  return { ...base, crop };
}

/** 防御性过滤：loader 若返回了其他作物分区的结果，pack 查询只保留当前会话作物（无 crop 字段的结果保留）。 */
export function filterPackResultsByCrop(results: KbSearchResult[], crop: KbCrop): KbSearchResult[] {
  return results.filter((r) => !r.crop || r.crop === crop);
}

/**
 * 执行一次 kb.search（桥接与测试共用的纯函数，I/O 由调用方注入）：
 * - user-archive：只查本地资料库，忽略 crop/layer/结构化键；无 query 时返回空集合（不伪造命中）；
 * - shared/pack：必须提供当前会话 pack（否则报错）；pack 由 buildOfficialKbSearchRequest 强制限定作物；
 * - 官方结果逐条过 kbSearchResultSchema（保留 ref/versionDate/crop/layer），pack 再做作物兜底过滤。
 */
export function executeKbSearch(
  p: KbSearchParams & { sessionId?: string },
  pack: PackRef | null,
  officialKb: Pick<OfficialKb, "search">,
  userArchive: Pick<UserArchive, "search">,
): KbSearchResult[] {
  // 桥入口的 a2mBridgeCommands["kb.search"] 已连带 sessionId 一起严格校验；这里剥掉 sessionId 后再过共用 schema，
  // 未知键仍会被 strict 拒绝。
  const { sessionId: _sessionId, ...searchParams } = p;
  const parsed = kbSearchParamsSchema.parse(searchParams);
  if (parsed.library === "user-archive") {
    return userArchive.search(parsed.query.trim(), parsed.limit ?? 5).map((r) => ({
      id: r.id,
      title: r.title,
      snippet: r.snippet,
      library: "user-archive" as const,
      ref: `${r.ref}（本地文件）`,
    }));
  }
  if (!pack) throw new Error("会话未打开或不存在（无法确定当前作物技能包）");
  const request = buildOfficialKbSearchRequest(parsed, pack);
  const raw = officialKb.search(request);
  const valid = raw.flatMap((r) => {
    const checked = kbSearchResultSchema.safeParse(r);
    return checked.success ? [checked.data] : [];
  });
  return request.library === "pack" && request.crop ? filterPackResultsByCrop(valid, request.crop) : valid;
}

export interface BridgeRouterDeps {
  store: Pick<SessionStore, "sessionRecord" | "recallMemory" | "workspaceIdOf">;
  mcp: Pick<McpHost, "call">;
  officialKb: Pick<OfficialKb, "search"> & Partial<Pick<OfficialKb, "checkRedline">>;
  userArchive: Pick<UserArchive, "search">;
  readAsset: (assetId: string) => AssetReadResult | null;
  /** 判定用「今天」（情境日期 settings.simulatedToday 优先）；缺省用系统时钟。 */
  now?: () => Date;
}

export type BridgeResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };

export interface BridgeRouter {
  /** 路由一条 agent → main 桥请求，返回响应信封（不抛错，错误转成 ok:false）。 */
  route(cmd: string, params: unknown): Promise<BridgeResponse>;
  /** 当前 open 过的会话 → 其作物包（同一会话只解析一次，供 kb.search 用）。 */
  rememberSessionPack(sessionId: string, pack: PackRef): void;
  forgetSession(sessionId: string): void;
  packForSession(sessionId: string): PackRef | null;
}

export function createBridgeRouter(deps: BridgeRouterDeps): BridgeRouter {
  const sessionPacks = new Map<string, PackRef>();

  const packForSession = (sessionId: string): PackRef | null => {
    const cached = sessionPacks.get(sessionId);
    if (cached) return cached;
    const rec = deps.store.sessionRecord(sessionId);
    if (!rec?.cropPack) return null;
    const pack = toPackInfo(rec.cropPack);
    sessionPacks.set(sessionId, pack);
    return pack;
  };

  const routeKbSearch = (params: unknown): KbSearchResult[] => {
    const p = a2mBridgeCommands["kb.search"].parse(params);
    const pack = p.library === "user-archive" ? null : packForSession(p.sessionId);
    if (p.library !== "user-archive" && !pack) throw new Error(`会话未打开或不存在：${p.sessionId}`);
    return executeKbSearch(p, pack, deps.officialKb, deps.userArchive);
  };

  const routeRedlineCheck = (params: unknown): RedlineCheckResult => {
    const p = a2mBridgeCommands["redline.check"].parse(params);
    const pack = packForSession(p.sessionId);
    if (!pack) throw new Error(`会话未打开或不存在：${p.sessionId}`);
    if (!pack.official) throw new Error("第三方技能包没有官方红线名录，不能核对禁限用名录");
    if (!deps.officialKb.checkRedline) throw new Error("红线核对不可用（知识库未加载名录判定）");
    // 作物名：显式传入优先；否则按当前会话作物包的 crop/knowledgePointer 推导
    let cropLabel = p.crop?.trim() ?? "";
    if (!cropLabel) {
      const code = resolvePackCrop(pack);
      cropLabel = code ? CROP_LABELS[code] : pack.crop;
    }
    const result = deps.officialKb.checkRedline(p.substances, cropLabel, deps.now?.());
    return redlineCheckResultSchema.parse(result);
  };

  return {
    packForSession,
    rememberSessionPack(sessionId, pack) {
      sessionPacks.set(sessionId, pack);
    },
    forgetSession(sessionId) {
      sessionPacks.delete(sessionId);
    },
    async route(cmd, params) {
      try {
        if (cmd === "kb.search") {
          return { ok: true, result: routeKbSearch(params) };
        }
        if (cmd === "redline.check") {
          return { ok: true, result: routeRedlineCheck(params) };
        }
        if (cmd === "memory.recall") {
          const p = a2mBridgeCommands["memory.recall"].parse(params);
          return { ok: true, result: deps.store.recallMemory(p.sessionId, p.memoryId) };
        }
        if (cmd === "mcp.call") {
          const p = a2mBridgeCommands["mcp.call"].parse(params);
          // 设备工具按会话所属工作区解析（票 43：默认区没有设备）
          const result = await deps.mcp.call(p.serverId, p.tool, p.args, { workspaceId: deps.store.workspaceIdOf(p.sessionId) });
          return { ok: true, result };
        }
        if (cmd === "asset.read") {
          const p = a2mBridgeCommands["asset.read"].parse(params);
          return { ok: true, result: deps.readAsset(p.assetId) };
        }
        return { ok: false, error: { code: "unknown_cmd", message: `未知桥命令 ${cmd}` } };
      } catch (err) {
        return { ok: false, error: { code: "internal", message: err instanceof Error ? err.message : String(err) } };
      }
    },
  };
}

export const defaultReadAsset = (assetId: string): AssetReadResult | null => assets.llmImage(assetId);
