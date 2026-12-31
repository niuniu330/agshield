/**
 * 知识检索 module（main）：一次 archive_search 的全部策略归属。
 * - 检索范围：官方包 shared / pack / user-archive 三值，第三方包仅 user-archive；
 * - pack 查询强制当前会话作物；shared 跨作物，但把会话作物作为红线判定上下文；
 * - 结构化键翻译、结果 schema 校验与作物兜底过滤；
 * - 官方知识库与本地知识库是两个 adapter（ADR-0006 的物理分离不变）。
 */
import {
  CROP_LABELS,
  a2mBridgeCommands,
  kbSearchResultSchema,
  resolvePackCrop,
  type KbCrop,
  type KbSearchParams,
  type KbSearchResult,
  type OfficialKbSearchRequest,
  type PackInfo,
} from "@agri/domain";
import type { OfficialKb } from "./official.js";
import type { UserArchive } from "./user.js";

export type PackRef = Pick<PackInfo, "official" | "crop"> & { knowledgePointer?: PackInfo["knowledgePointer"] };

export interface KnowledgeRetrievalDeps {
  officialKb: Pick<OfficialKb, "search">;
  userArchive: Pick<UserArchive, "search">;
  /** 会话 → 当前技能包；未打开返回 null。 */
  packForSession(sessionId: string): PackRef | null;
}

export interface KnowledgeRetrieval {
  /** 解析并执行一条 kb.search 桥参数（含 sessionId）；参数非法/策略拒绝直接抛错，由调用方转成错误信封。 */
  searchFromBridge(params: unknown): KbSearchResult[];
}

function sessionCropLabel(pack: PackRef): string {
  const code = resolvePackCrop(pack);
  return code ? CROP_LABELS[code] : pack.crop;
}

function buildOfficialRequest(p: KbSearchParams, pack: PackRef): OfficialKbSearchRequest {
  if (p.library === "user-archive") throw new Error("user-archive 不走官方知识库");
  if (!pack.official) throw new Error("第三方技能包只能检索本地知识库（user-archive）");
  const base: OfficialKbSearchRequest = {
    library: p.library,
    query: p.query,
    ...(p.limit !== undefined ? { limit: p.limit } : {}),
    ...(p.layer ? { layer: p.layer } : {}),
    ...(p.entityId ? { entityId: p.entityId } : {}),
    ...(p.activeIngredient ? { activeIngredient: p.activeIngredient } : {}),
    ...(p.registrationNumber ? { registrationNumber: p.registrationNumber } : {}),
    ...(p.foodCategory ? { foodCategory: p.foodCategory } : {}),
  };
  if (p.library === "shared") return { ...base, cropContext: sessionCropLabel(pack) };
  const crop = resolvePackCrop(pack);
  if (!crop) throw new Error(`当前会话技能包未绑定官方作物分区（crop=${pack.crop}）`);
  return { ...base, crop };
}

function filterPackResultsByCrop(results: KbSearchResult[], crop: KbCrop): KbSearchResult[] {
  return results.filter((r) => !r.crop || r.crop === crop);
}

function searchOfficial(p: KbSearchParams, pack: PackRef, officialKb: Pick<OfficialKb, "search">): KbSearchResult[] {
  const request = buildOfficialRequest(p, pack);
  const valid = officialKb.search(request).flatMap((r) => {
    const checked = kbSearchResultSchema.safeParse(r);
    return checked.success ? [checked.data] : [];
  });
  return request.library === "pack" && request.crop ? filterPackResultsByCrop(valid, request.crop) : valid;
}

export function createKnowledgeRetrieval(deps: KnowledgeRetrievalDeps): KnowledgeRetrieval {
  return {
    searchFromBridge(params) {
      const { sessionId, ...raw } = a2mBridgeCommands["kb.search"].parse(params);
      const p = raw as KbSearchParams;
      if (p.library === "user-archive") {
        return deps.userArchive.search(p.query.trim(), p.limit ?? 5).map((r) => ({
          id: r.id,
          title: r.title,
          snippet: r.snippet,
          library: "user-archive" as const,
          ref: `${r.ref}（本地文件）`,
        }));
      }
      const pack = deps.packForSession(sessionId);
      if (!pack) throw new Error("会话未打开或不存在（无法确定当前作物技能包）");
      return searchOfficial(p, pack, deps.officialKb);
    },
  };
}
