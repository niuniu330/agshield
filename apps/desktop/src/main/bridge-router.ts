/**
 * agent → main 桥路由（票 03 §3）：桥命令的解析、策略与响应信封的唯一归属。
 * 知识检索策略在 kb/search module；本文件只做桥命令分派与红线 / 记忆 / MCP / 资产路由。
 */
import {
  a2mBridgeCommands,
  CROP_LABELS,
  redlineCheckResultSchema,
  resolvePackCrop,
  type AssetReadResult,
  type RedlineCheckResult,
} from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { SessionStore } from "./session-store.js";
import { toPackInfo } from "./packs.js";
import { createKnowledgeRetrieval, type PackRef } from "./kb/search.js";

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
  /** 当前 open 过的会话 → 其作物包（同一会话只解析一次，供 kb.search / redline.check 用）。 */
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

  const knowledge = createKnowledgeRetrieval({
    officialKb: deps.officialKb,
    userArchive: deps.userArchive,
    packForSession,
  });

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
          return { ok: true, result: knowledge.searchFromBridge(params) };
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
