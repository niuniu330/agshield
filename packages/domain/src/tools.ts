/**
 * 工具契约与注册表（票 09 / ADR-0003）。
 * 工具面 = 领域工具（archive_search / web_search / get_sensor_data / get_camera_snapshot / recall_memory / check_redline）
 *        + 三个零副作用的结构化回报工具（report_diagnosis / report_prevention / propose_memory）+ MCP 动态工具。
 *        report_diagnosis 与 report_prevention 分开：模型按需先出诊断卡，条件齐全时可直接出防治卡，不要强迫成对调用。
 * 领域工具全部只读、副作用为零；写操作（记忆落库）由宿主 UI 在用户确认后完成（ADR-0021）。
 * 工具定义住 agent（票 03 §3），数据操作经桥方法（kb.search / redline.check / memory.recall / mcp.call / asset.read）。
 */
import type { AgentTool, McpContentPart } from "@agri/harness";
import { z } from "zod";
import { sensorFieldsSchema, type SensorFields } from "./rows.js";
import {
  KB_CROPS,
  KB_QUERY_LAYERS,
  kbSearchParamsSchema,
  memoryBodyInputSchema,
  type AssetReadResult,
  type DeviceAvailability,
  type KbSearchParams,
  type KbSearchResult,
  type RedlineCheckResult,
} from "./protocol.js";
import { localDate } from "./date.js";
import { searchWeb } from "./web-search.js";
import {
  acceptDiagnosisReport,
  acceptPreventionReport,
  createEvidenceLedger,
  diagnosisPayloadSchema,
  preventionPayloadSchema,
  type EvidenceLedger,
} from "./report.js";

export type Library = "shared" | "pack" | "user-archive";

export interface MemoryRecallResult {
  title: string;
  brief: string;
  body: unknown;
  createdAt: number;
}

export interface McpCallResult {
  content: McpContentPart[];
  isError: boolean;
  structuredContent?: unknown;
}

/** 桥方法（main 实现；票 03 §3 的四个数据操作）。 */
export interface AgentBridge {
  kbSearch(p: KbSearchParams): Promise<KbSearchResult[]>;
  /** 红线核对：按有效成分对现行禁限用名录判定（四态 + 生效日 + 出处）。 */
  redlineCheck?(p: { substances: string[]; crop?: string }): Promise<RedlineCheckResult>;
  memoryRecall(memoryId: string): Promise<MemoryRecallResult | null>;
  mcpCall(serverId: string, tool: string, args: Record<string, unknown>): Promise<McpCallResult>;
  assetRead(assetId: string): Promise<AssetReadResult | null>;
}


export interface McpToolDecl {
  serverId: string;
  name: string;
  description: string;
  inputSchema?: unknown;
}

export interface ToolDeps {
  bridge: AgentBridge;
  /** 当前生效 skill 的检索面（ADR-0006：官方包三值全允许，第三方包仅 user-archive）。 */
  libraries: Library[];
  webSearch: { enabled: boolean; mode: "default" | "custom"; customSearxngUrl?: string };
  mcpTools: McpToolDecl[];
  /** 当前会话所属工作区已配置且连接成功的设备（票 43）；未配置的角色不注册对应工具。 */
  devices: DeviceAvailability;
  /** 当前会话是否有可取记忆（默认区没有记忆，ADR-0020）。 */
  memoryAvailable: boolean;
  /** 当前会话是否允许提议保存记忆（必须有工作区且全局记忆开启；默认区为 false）。 */
  memoryWritable: boolean;
  /** 当前技能包是否官方包（决定 report_diagnosis 的出处写法说明：官方 shared/pack 写法 vs 仅本地/联网/记忆）。 */
  official: boolean;
  /** 当前作物标签（水稻/小麦/玉米…），用于出处说明里的分区名。 */
  cropLabel: string;
  /** 会话级引用/红线凭证账本；缺省时 buildToolset 创建一个（工具仍可用，但跨回合不保留）。 */
  ledger?: EvidenceLedger;
}

/** report_diagnosis 的入参 JSON Schema（Zod v4 生成；模型据此按类型产出参数；属性说明来自 rows.ts 的注释，解析不到时由下面兜底）。 */
const diagnosisParameters: Record<string, unknown> = { ...z.toJSONSchema(diagnosisPayloadSchema, { io: "input" }) };
delete diagnosisParameters["$schema"];
/** report_prevention 的入参 JSON Schema（plans + redLineSummary + citations + title）。 */
const preventionParameters: Record<string, unknown> = { ...z.toJSONSchema(preventionPayloadSchema, { io: "input" }) };
delete preventionParameters["$schema"];

/** 工具描述里只保留「这个工具干什么 + 校验会拒绝什么」，字段语义放 schema 的属性说明与工具云输出里（2026-12-27）。 */
const DIAGNOSIS_FIELD_DOCS: Record<string, string> = {
  entity: "病虫害名（拒答卡写对象名）",
  entityType: "实体类型，用于界面徽标",
  crop: "作物",
  site: "危害部位 / 生育期",
  severity: "严重程度",
  confidence: "置信度 0–1",
  evidence: "诊断依据清单",
  differentials: "鉴别要点（2–3 个候选各自的区分点）",
  citations: "出处条目 {id, library, ref, title}",
  caveats: "不确定性说明 / 拒答说明（拿不准、覆盖面外、数据缺口）",
  refused: "是否为拒答卡（超范围/无法判断）；拒答时不编剂量、不转人工、不外部转介",
  escalate: "无法给出带出处剂量时的分级处置：零星观察记录 / 局部请当地植保站确认或送检 / 大面积上报县级植保机构，按严重度取一档",
  dataVersion: "数据版本语境（可省，界面用元数据兜底）",
};
type JsonObj = Record<string, unknown>;
/** 递归给 JSON Schema 的属性补 description：docs 的键是点分路径（如 "citations.items.library"），能处理内联对象与 $ref。 */
function annotateSchema(node: unknown, docs: Record<string, string>, path = ""): void {
  if (!node || typeof node !== "object") return;
  const n = node as JsonObj;
  const props = n["properties"] as Record<string, JsonObj> | undefined;
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (!v || typeof v !== "object") continue;
      const key = path ? `${path}.${k}` : k;
      if (typeof docs[key] === "string") v["description"] = docs[key];
      annotateSchema(v, docs, key);
    }
  }
  const items = n["items"];
  if (Array.isArray(items)) {
    for (const item of items as unknown[]) annotateSchema(item, docs, `${path}.items`);
  } else if (items && typeof items === "object") {
    annotateSchema(items, docs, `${path}.items`);
  }
  const defs = n["$defs"] as Record<string, JsonObj> | undefined;
  if (defs) {
    for (const def of Object.values(defs)) annotateSchema(def, docs, path);
  }
}

/** 出处写法与硬约束（report_diagnosis / report_prevention 共用；不再在系统提示词里重复一整段）。 */
function citationRuleText(official: boolean, cropLabel: string, forPrevention = false): string {
  const tail = forPrevention
    ? "硬约束：先写 citations 再写 plans；每条 plan 的 citationIds 都必须是 citations 中已存在的 id（不能悬空）；带 dosage 的方案必须有至少一个 citationIds；校验不通过会被拒绝并回错误，需修正后重报。"
    : "硬约束：每条 plan 的 citationIds 都必须是本卡 citations 中已存在的 id（不能悬空）；带 dosage 的方案必须有至少一个 citationIds（没有出处的药剂建议不得给剂量）；校验不通过会被拒绝并回错误，需修正后重报。";
  return official
    ? `出处在 citations 数组：每条 {id, library, ref, title}；library 取 shared（官方·共享分区）/ pack（官方·作物分区：${cropLabel}最小诊断框架）/ user-archive（本地知识库）/ web（联网）/ memory（记忆）。ref 定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·${cropLabel}分区·实体名」；网页写完整 URL；记忆写记忆 id。${tail}`
    : `出处在 citations 数组：每条 {id, library, ref, title}；本会话使用第三方技能包，library 只能取 user-archive（本地知识库）/ web / memory，没有官方 shared/pack 出处；ref 写本地文件出处、完整 URL 或记忆 id。${tail}`;
}
annotateSchema(diagnosisParameters, {
  ...DIAGNOSIS_FIELD_DOCS,
  "citations.items.library": "出处来源：shared（官方共享：红线+权威源目录）/ pack（官方作物分区）/ user-archive（本地资料）/ web / memory",
  "citations.items.ref": "定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·<作物>分区·实体名」；网页写完整 URL；记忆写记忆 id",
});
annotateSchema(preventionParameters, {
  title: "防治卡标题（默认「防治建议」）",
  plans: "防治方案（药剂或农艺措施）；无合法依据时不要调用本工具",
  "plans.items.name": "药剂通用名或农艺措施名",
  "plans.items.dosage": "具体用量（带 dosage 的方案必须有 citationIds；没有出处的药剂建议不得给剂量）",
  "plans.items.timing": "施药时机（用生育期语言表达，如「破口前 3–5 天」，不用日历日期）",
  "plans.items.phiDays": "安全间隔期（天）；官方数据含该字段时给出，无依据不写",
  "plans.items.citationIds": "指向 citations[].id；不能悬空；带 dosage 的方案至少一个",
  "plans.items.redLineChecked": "红线核对：本条用药是否已核对现行禁限用名录（模型按提示词自查，无独立校验工具）",
  "plans.items.note": "红线核对说明 / 缺失依据说明",
  redLineSummary: "红线核对整体结论（如「已核对现行禁限用名录（公告第 1039 号）」）",
  "citations.items.library": "出处来源：shared（官方共享：红线+权威源目录）/ pack（官方作物分区）/ user-archive（本地资料）/ web / memory",
  "citations.items.ref": "定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·<作物>分区·实体名」；网页写完整 URL；记忆写记忆 id",
});

function recordOf(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

// ---------------------------------------------------------------------------
// 1. archive_search —— 官方知识库 + 本地知识库（票 16）
// ---------------------------------------------------------------------------

export function makeArchiveSearchTool(deps: ToolDeps): AgentTool {
  const libraries = deps.libraries;
  const ledger = deps.ledger ?? createEvidenceLedger();
  return {
    name: "archive_search",
    kind: "domain",
    description:
      `在知识库中检索病虫害知识与药剂判据。必填 library 参数选库（不要省略；它与 layer 是两个不同参数）：${libraries.map((l) =>
        l === "shared"
          ? `"shared"（官方·共享分区：禁限用名录、药名归一化、机理分组等国标判据）`
          : l === "pack"
            ? `"pack"（官方·作物分区：病虫害实体卡、L0–L4 诊断与防治要点）`
            : `"user-archive"（本地知识库：用户自存的 .docx/.pdf/.txt/.md 资料全文，支持中文 PDF/Word）`,
      ).join("；")}。可附加 crop/layer 与结构化键（entityId/activeIngredient/registrationNumber/foodCategory）精确检索；query 与结构化键至少给一个。官方 pack 查询由当前会话作物包限定，不能跨作物；shared/user-archive 不需要 crop。注意：共享分区只能通过 library:"shared" 指定，layer 不包含 "shared"（layer 只取 entities/L0/L1/L2/L3/L4，用于进一步缩小库内范围）。检索结果带出处（ref/title），引用时必须标注出处。注意区分 L3 各表性质：l3-doses=标准剂量，l3-registrations=登记标签剂量（带证号/PHI），l3-recommendations=年度方案推荐通用名（不含剂量，不能直接当用量），l3-mrl=残留限量（严禁当作用药剂量）；返回中的「红线判定（L1）」卡优先级高于一切推荐（PROHIBITED 即禁用），「数据缺口：l3-doses」表示库内无剂量底本。`,
    parameters: {
      type: "object",
      properties: {
        library: { type: "string", enum: libraries, description: "必填。查哪个库（shared / pack / user-archive；第三方包仅 user-archive）。共享分区用这里指定，不要写进 layer" },
        query: { type: "string", description: "全文检索词（病害名、药剂名、症状关键词等）；与结构化键至少给一个" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "返回条数，默认 5" },
        crop: {
          type: "string",
          enum: [...KB_CROPS],
          description: "作物分区（rice/wheat/maize）。官方 pack 查询由当前会话作物包限定，不能跨作物；shared/user-archive 忽略",
        },
        layer: {
          type: "string",
          enum: [...KB_QUERY_LAYERS],
          description: "可选的知识层过滤：entities / L0 / L1 / L2 / L3 / L4（不含 shared；要查共享分区请设 library:\"shared\"）",
        },
        entityId: { type: "string", description: "实体 id（如 rice-blast）精确检索" },
        activeIngredient: { type: "string", description: "有效成分通用名（匹配剂量/登记/方案推荐通用名记录，并自动前置 L1 禁限用红线判定）" },
        registrationNumber: { type: "string", description: "农药登记证号（登记记录）" },
        foodCategory: { type: "string", description: "食品类别（MRL 记录，如 稻谷/小麦/玉米籽粒）" },
      },
      required: ["library"],
      additionalProperties: false,
    },
    outputSchema: { type: "array", items: { type: "object" } },
    async execute(_id, params) {
      // 严格 schema 在 agent 侧先校验：未知键、非法 crop/layer、空检索条件都拒绝，合法字段原样透传。
      const rawObj = recordOf(params);
      const parsed = kbSearchParamsSchema.safeParse(params);
      if (!parsed.success) {
        const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("；");
        const hints: string[] = [];
        if (!rawObj || typeof rawObj["library"] !== "string") {
          hints.push(`缺少必填参数 library；可用值：${libraries.join(" / ")}`);
        }
        if (rawObj?.["layer"] === "shared") {
          hints.push('layer 不包含 "shared"：要查共享分区请传 library:"shared"，并去掉 layer');
        }
        const hint = hints.length > 0 ? `。提示：${hints.join("；")}` : "";
        return {
          content: [{ type: "text", text: `检索参数不合法：${detail}${hint}` }],
          details: { issues: parsed.error.issues },
          isError: true,
        };
      }
      const p = parsed.data;
      if (!libraries.includes(p.library)) {
        return {
          content: [{ type: "text", text: `当前技能包不允许检索 ${p.library} 库（可用：${libraries.join("、")}）。` }],
          details: { library: p.library, allowed: libraries },
          isError: true,
        };
      }
      if (p.library === "user-archive" && p.query.trim().length === 0) {
        return {
          content: [{ type: "text", text: "本地资料库（user-archive）只支持全文检索，请提供 query；本地库不按 crop/layer/结构化键过滤。" }],
          details: { library: p.library },
          isError: true,
        };
      }
      const request: KbSearchParams = {
        library: p.library,
        query: p.query,
        ...(p.limit !== undefined ? { limit: p.limit } : {}),
        ...(p.crop ? { crop: p.crop } : {}),
        ...(p.layer ? { layer: p.layer } : {}),
        ...(p.entityId ? { entityId: p.entityId } : {}),
        ...(p.activeIngredient ? { activeIngredient: p.activeIngredient } : {}),
        ...(p.registrationNumber ? { registrationNumber: p.registrationNumber } : {}),
        ...(p.foodCategory ? { foodCategory: p.foodCategory } : {}),
      };
      const results = await deps.bridge.kbSearch(request);
      for (const r of results) {
        ledger.recordCitation({ citeId: r.id, library: r.library, ref: r.ref, title: r.title });
      }
      const text =
        results.length === 0
          ? "（无命中）知识库中没有找到相关内容。"
          : results
              .map((r, i) => {
                const meta = [r.crop ? `分区 ${r.crop}` : "", r.layer ? `层 ${r.layer}` : "", r.versionDate ? `数据版本 ${r.versionDate}` : ""]
                  .filter(Boolean)
                  .join(" · ");
                return `[${i + 1}] ${r.title}（出处：${r.ref}${meta ? ` · ${meta}` : ""}；citeId=${r.id}）\n${r.snippet}`;
              })
              .join("\n\n") + "\n\n引用这些结果时，citations 里传 citeId 即可，出处字段由工具按检索结果回填。";
      return { content: [{ type: "text", text }], details: { count: results.length }, structuredContent: results };
    },
  };
}

// ---------------------------------------------------------------------------
// 2. web_search —— 纯 HTTPS，不过桥（票 17 / ADR-0017；传输适配器在 web-search.ts）
// ---------------------------------------------------------------------------

export function makeWebSearchTool(deps: ToolDeps): AgentTool {
  const ledger = deps.ledger ?? createEvidenceLedger();
  return {
    name: "web_search",
    kind: "domain",
    description:
      "联网搜索补检索（知识库不足时使用）。只返回标题+URL+摘要，不抓正文。默认走免 key 公共出口（degoog 优先、Exa 兜底），失败时明确报告「未能联网」。注意：采用任何非官方库来源的用药建议前，必须先用 archive_search 核对现行禁限用名录。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索词" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "返回条数，默认 5" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema: { type: "array", items: { type: "object" } },
    async execute(_id, params, signal) {
      const p = params as { query: string; limit?: number };
      if (!deps.webSearch.enabled) {
        return {
          content: [{ type: "text", text: "联网搜索已在设置中关闭。请基于知识库与已有信息作答，并说明未能联网核实。" }],
          details: { disabled: true },
          isError: false,
        };
      }
      const limit = Math.min(Math.max(p.limit ?? 5, 1), 10);
      const { results, failures } = await searchWeb(
        { query: p.query, limit, mode: deps.webSearch.mode, customSearxngUrl: deps.webSearch.customSearxngUrl },
        signal,
      );
      if (results.length === 0) {
        return {
          content: [{ type: "text", text: `未能联网：所有搜索出口都失败了（${failures.join("；")}）。请基于知识库作答，并明确告知用户本次未能联网核实。` }],
          details: { failed: true, failures },
          isError: false,
        };
      }
      const text = results
        .map((r, i) => {
          // 联网结果也进凭证账本：引用时传 citeId，工具回填标题与 URL。
          const citeId = `web:${i + 1}`;
          ledger.recordCitation({ citeId, library: "web", ref: r.url, title: r.title, url: r.url });
          const grade = r.source ? `【${r.source.label}】` : "";
          return `[${i + 1}] ${grade}${r.title}\n${r.url}\n${r.snippet}\n（citeId=${citeId}）`;
        })
        .join("\n\n");
      return {
        content: [{ type: "text", text: `（检索时间：${new Date().toISOString().slice(0, 10)}；结果需自行判断时效；标【转载/自媒体】的结果须核对原始出处，不得直接当权威依据）\n\n${text}\n\n引用这些结果时，citations 里传 citeId 即可（library 写 web）。` }],
        details: { count: results.length },
        structuredContent: results,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 3. get_sensor_data —— 传感器 MCP（票 22）
// ---------------------------------------------------------------------------

/** 传感器结果：优先 structuredContent，兼容只回文本 JSON 的真实设备。 */
function parseSensorReading(value: unknown): { fields: SensorFields; capturedAt: number } | null {
  if (!value || typeof value !== "object") return null;
  const parsed = sensorFieldsSchema.safeParse(value);
  if (!parsed.success) return null;
  const capturedAt = "capturedAt" in value && typeof value.capturedAt === "number" ? value.capturedAt : Date.now();
  return { fields: parsed.data, capturedAt };
}

export function makeGetSensorDataTool(deps: ToolDeps): AgentTool {
  return {
    name: "get_sensor_data",
    kind: "domain",
    description:
      "读取当前田块环境六字段（空气温度℃、空气湿度%、叶面湿度%、光照 μmol/m²/s、土壤温度℃、土壤湿度%）。数值为原始读数，农业含义：高湿+适温利于多数真菌病害侵染；叶面湿度持续 >8h 显著提高侵染风险。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: { type: "object" },
    async execute(_id, _params, signal) {
      const r = await deps.bridge.mcpCall("sensor", "get_current_reading", {}, );
      void signal;
      if (r.isError) {
        const text = r.content.map((c) => c.text ?? "").join("\n");
        return { content: [{ type: "text", text: `传感器读取失败：${text || "未知错误"}` }], details: r, isError: true };
      }
      let reading = parseSensorReading(r.structuredContent);
      if (!reading) {
        const raw = r.content.find((c) => c.type === "text")?.text ?? "{}";
        try {
          reading = parseSensorReading(JSON.parse(raw));
        } catch {
          reading = null;
        }
      }
      if (!reading) {
        return { content: [{ type: "text", text: "传感器返回格式无法解析" }], details: r, isError: true };
      }
      const { fields: f, capturedAt } = reading;
      const text = [
        `空气温度：${f.airTempC} ℃`,
        `空气湿度：${f.airHumidityPct} %`,
        `叶面湿度：${f.leafWetnessPct} %`,
        `光照：${f.lightUmol} μmol/m²/s`,
        `土壤温度：${f.soilTempC} ℃`,
        `土壤湿度：${f.soilHumidityPct} %`,
        `（读数时间：${new Date(capturedAt).toISOString()}）`,
      ].join("\n");
      return { content: [{ type: "text", text }], details: { fields: f, capturedAt }, structuredContent: { fields: f, capturedAt } };
    },
  };
}

// ---------------------------------------------------------------------------
// 4. get_camera_snapshot —— 摄像头 MCP → 存资产（main 侧串接，票 03 §4）
// ---------------------------------------------------------------------------

export function makeGetCameraSnapshotTool(deps: ToolDeps): AgentTool {
  return {
    name: "get_camera_snapshot",
    kind: "domain",
    description: "抓取田间摄像头当前帧（base64 内联，不落盘到会话外）。用于观察田间实况。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: { type: "object" },
    async execute(_toolCallId, _params, _signal, onUpdate) {
      // main 的 mcp.call 对 camera.get_current_frame 做增强：帧 → 存资产，结果放 structuredContent.assetId。
      const r = await deps.bridge.mcpCall("camera", "get_current_frame", {});
      if (r.isError) {
        const text = r.content.map((c) => c.text ?? "").join("\n");
        return { content: [{ type: "text", text: `摄像头读取失败：${text || "未知错误"}` }], details: r, isError: true };
      }
      const structured = r.structuredContent;
      const assetId = structured && typeof structured === "object" && "assetId" in structured && typeof structured.assetId === "string" ? structured.assetId : "";
      if (!assetId) {
        return { content: [{ type: "text", text: "摄像头未返回帧" }], details: r, isError: true };
      }
      onUpdate?.({ content: [{ type: "text", text: "已获取摄像头帧" }], details: {} });
      const read = await deps.bridge.assetRead(assetId);
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> =
        read && "data" in read
          ? [{ type: "image", data: read.data, mimeType: read.mimeType }]
          : [{ type: "text", text: `（摄像头图像数据不可用${read && "error" in read ? `：${read.error}` : ""}）` }];
      return {
        content,
        details: { assetId },
        structuredContent: { assetId, capturedAt: Date.now() },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 5. recall_memory —— 按 id 取单条记忆正文（ADR-0021；默认区/关闭时不存在）
// ---------------------------------------------------------------------------

export function makeRecallMemoryTool(deps: ToolDeps): AgentTool | null {
  if (!deps.memoryAvailable) return null;
  const ledger = deps.ledger ?? createEvidenceLedger();
  return {
    name: "recall_memory",
    kind: "domain",
    description: "按记忆 id 取用一条历史病例记忆的完整正文（id 来自系统提示词中的记忆清单）。记忆是用户显式保存的病例摘要：采用其中任何用药建议前，必须先用 archive_search 核对现行禁限用名录。",
    parameters: {
      type: "object",
      properties: { memoryId: { type: "string", description: "记忆清单中的记忆 id" } },
      required: ["memoryId"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    async execute(_id, params) {
      const p = params as { memoryId: string };
      const m = await deps.bridge.memoryRecall(p.memoryId);
      if (!m) {
        return { content: [{ type: "text", text: `记忆 ${p.memoryId} 不存在（可能已被用户删除）。` }], details: {}, isError: true };
      }
      const citeId = `memory:${p.memoryId}`;
      ledger.recordCitation({ citeId, library: "memory", ref: p.memoryId, title: m.title });
      const text = `【记忆】${m.title}（保存于 ${localDate(m.createdAt)}）\n简述：${m.brief}\n正文：${JSON.stringify(m.body)}（citeId=${citeId}）`;
      return { content: [{ type: "text", text }], details: m, structuredContent: m };
    },
  };
}

// ---------------------------------------------------------------------------
// 5b. check_redline —— 红线核对的唯一入口（四态判定 + 生效日 + 出处）
// ---------------------------------------------------------------------------

export function makeCheckRedlineTool(deps: ToolDeps): AgentTool | null {
  if (!deps.official || !deps.bridge.redlineCheck) return null;
  const ledger = deps.ledger ?? createEvidenceLedger();
  return {
    name: "check_redline",
    kind: "domain",
    description:
      "按有效成分对现行禁限用农药名录逐一核对（四态：PROHIBITED 禁用/限用范围命中、RESTRICTED_OTHER 在限用名录但不含该作物、NOT_LISTED 不在现行名录、UNKNOWN_SUBSTANCE 药名无法归一）。出防治卡前必须先调用本工具核对每个药剂成分：report_prevention 的 redLineChecked 只认本工具的判定结果，模型自报无效；判 PROHIBITED 的药剂一律不得进入方案。",
    parameters: {
      type: "object",
      properties: {
        substances: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 12, description: "有效成分通用名列表（可带含量/剂型，工具会自动归一；复配剂可整串传）" },
        crop: { type: "string", description: "作物中文名（如 水稻/玉米/小麦）；缺省用当前会话作物" },
      },
      required: ["substances"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    async execute(_id, params) {
      const raw = recordOf(params) ?? {};
      const list: unknown = raw.substances;
      const substances: string[] = [];
      if (Array.isArray(list)) {
        for (const v of list) if (typeof v === "string" && v.trim()) substances.push(v.trim());
      } else if (typeof list === "string" && list.trim()) {
        substances.push(...list.split(/[,，、;；\n]+/).map((s) => s.trim()).filter(Boolean));
      }
      if (substances.length === 0) {
        return { content: [{ type: "text", text: "substances 不能为空：至少给一个有效成分通用名。" }], details: {}, isError: true };
      }
      const crop = typeof raw.crop === "string" && raw.crop.trim() ? raw.crop.trim() : deps.cropLabel;
      const res = await deps.bridge.redlineCheck!({ substances, crop });
      ledger.recordRedline(res);
      const lines = res.judgements.map((j) => {
        const scope = j.matched ? `；命中条目：${j.matched.substance}（${j.matched.kind === "banned" ? "禁用" : "限用"}·${j.matched.prohibitedScope}，生效 ${j.matched.effectiveFrom}）` : "";
        return `- ${j.substance} → ${j.verdict}（标准名 ${j.normalized}）：${j.reason}${scope}`;
      });
      const text = [
        `红线核对（名录生效 ${res.effectiveFrom}，来源 ${res.source}${res.versionDate ? `，数据版本 ${res.versionDate}` : ""}）：`,
        ...lines,
        "说明：NOT_LISTED 仅表示不在现行禁限用名录，不代表允许；仍须核对登记作物范围、标签剂量与安全间隔期。",
      ].join("\n");
      return { content: [{ type: "text", text }], details: res, structuredContent: res };
    },
  };
}

// ---------------------------------------------------------------------------
// 6. report_diagnosis —— 结构化诊断结论（票 14 路线 A'：结构化回报工具，零副作用）
// ---------------------------------------------------------------------------

export function makeReportDiagnosisTool(official: boolean, cropLabel: string, ledgerInput?: EvidenceLedger): AgentTool {
  const ledger = ledgerInput ?? createEvidenceLedger();
  return {
    name: "report_diagnosis",
    kind: "report",
    description: [
      "给出结构化诊断结论卡（只含诊断结论，不含防治方案）；防治建议是独立的 report_prevention 工具，只有用户需要防治决策且依据齐备时才调用。",
      citationRuleText(official, cropLabel),
      "citations 请优先传 citeId（archive_search/web_search/recall_memory 返回里标注的 citeId），只传 citeId 即可，library/ref/title 工具会按真实检索结果回填；只写不存在的 citeId 或自拼 ref 会被标记无法核验。有检索结果支撑时不要留空 citations。",
      "超出官方资料范围/无法判断的用药问题必须 refused=true，并在 caveats 说明缺少什么依据（不转人工、不外部转介）。",
      "一轮只出一张诊断卡：同一轮第二次调用会被跳过并提示改写正文，补充信息不要重复出卡。",
    ].join(""),
    parameters: diagnosisParameters,
    outputSchema: { type: "object" },
    execute: async (_id, params) => {
      const outcome = acceptDiagnosisReport(params, ledger);
      // 一轮只出一张诊断卡：重复调用不再报错（避免模型重试风暴），只提示把补充写进正文
      if (outcome.status === "skipped") {
        return {
          content: [{ type: "text", text: "本轮诊断卡已出，不再重复出卡；补充或更正请直接写进正文（卡外的新信息）。" }],
          details: { skipped: true, reason: outcome.reason },
        };
      }
      if (outcome.status !== "ok") {
        return { content: [{ type: "text", text: outcome.text }], details: {}, isError: true };
      }
      const { card, unknown } = outcome;
      const cite = card.citations.map((c) => `「${c.title}」(${c.ref})`).join("；");
      const warning =
        unknown.length > 0
          ? `\n注意：以下出处未能在本会话检索结果中核验（已保留原样，但可能不准确）：${unknown.join("、")}。请改用 archive_search 返回的 citeId。`
          : "";
      return {
        content: [{ type: "text", text: `诊断结论：${card.entity}（置信 ${card.confidence}）${cite ? `，出处：${cite}` : ""}${warning}` }],
        details: { ...card, unverifiedCitations: unknown },
        structuredContent: card,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 6b. report_prevention —— 结构化防治建议卡（与诊断卡分开；模型按需单独调用）
// ---------------------------------------------------------------------------

export function makeReportPreventionTool(official: boolean, cropLabel: string, ledgerInput?: EvidenceLedger): AgentTool {
  const ledger = ledgerInput ?? createEvidenceLedger();
  return {
    name: "report_prevention",
    kind: "report",
    description: [
      "给出结构化防治建议卡（药剂/农艺措施、红线核对结论与出处）；与 report_diagnosis 分开，只在用户需要防治方案且依据齐备时调用。",
      "条件已齐全时（用户已明确描述病情或前面已出过诊断卡，能直接判断）也可以不重复出诊断卡、直接调用本工具。",
      "用户只问是什么病时不要调用本工具；无合法依据时不要调用，改在文本说明缺口。",
      "出卡前必须先调用 check_redline 核对每个药剂成分：每条 plan 传 activeIngredient（或把成分写进 name）；redLineChecked 与 redLineSummary 由工具按 check_redline 的真实判定回填，模型手填无效。未用 check_redline 核对过的药剂会被拒绝；判 PROHIBITED 的成分一律拒绝。农艺措施不要填 activeIngredient。",
      citationRuleText(official, cropLabel, true),
    ].join(""),
    parameters: preventionParameters,
    outputSchema: { type: "object" },
    execute: async (_id, params) => {
      const outcome = acceptPreventionReport(params, ledger);
      if (outcome.status === "skipped") {
        return {
          content: [{ type: "text", text: "本轮防治卡已出，不再重复出卡；补充或更正请直接写进正文（卡外的新信息）。" }],
          details: { skipped: true, reason: outcome.reason },
        };
      }
      if (outcome.status === "invalid") {
        return { content: [{ type: "text", text: outcome.text }], details: {}, isError: true };
      }
      if (outcome.status === "rejected") {
        return { content: [{ type: "text", text: outcome.text }], details: outcome.details, isError: true };
      }
      const { card, unknown } = outcome;
      const warn = unknown.length > 0 ? `（有 ${unknown.length} 条出处未核验）` : "";
      return {
        content: [{ type: "text", text: `防治建议：${card.plans.map((p) => p.name).join("、") || "（无方案）"}${warn}` }],
        details: { ...card, unverifiedCitations: unknown },
        structuredContent: card,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 7. propose_memory —— 记忆提案（宿主介导写入，ADR-0021：agent 不落库）
// ---------------------------------------------------------------------------

const memoryBodyParameters: Record<string, unknown> = { ...z.toJSONSchema(memoryBodyInputSchema, { io: "input" }) };
delete memoryBodyParameters["$schema"];

export function makeProposeMemoryTool(): AgentTool {
  return {
    name: "propose_memory",
    kind: "report",
    description:
      "提议把本次病例保存为长期记忆（用户确认后才落库）。title 一句话概括，brief 两三句简述（会注入未来同田同作物的会话），body 为结构化病例（只能使用诊断卡字段：entity/entityType/crop/site/severity/confidence/evidence/differentials/citations/prevention/caveats/refused/escalate/dataVersion；不接受自创键名，备注写进 caveats）。只有用户明确说「记住/保存这个病例」或明确同意记住时才提议，不要主动频繁提议。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "一句话标题（如：东块田稻飞虱偏重发生，联苯菊酯+吡蚜酮防治）" },
        brief: { type: "string", description: "2-3 句简述（未来会话只注入这一段）" },
        body: { ...memoryBodyParameters, description: "结构化病例（诊断卡字段；未知键会被拒绝，备注写 caveats）" },
      },
      required: ["title", "brief", "body"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    execute: async (_id, params) => {
      const p = params as { title?: unknown; brief?: unknown; body?: unknown };
      const title = typeof p.title === "string" ? p.title.trim() : "";
      const brief = typeof p.brief === "string" ? p.brief.trim() : "";
      if (!title) {
        return { content: [{ type: "text", text: "记忆标题不能为空。" }], details: {}, isError: true };
      }
      const body = memoryBodyInputSchema.safeParse(p.body);
      if (!body.success) {
        const details = body.error.issues.map((i) => `${i.path.join(".") || "body"} ${i.message}`).join("; ");
        return {
          content: [
            {
              type: "text",
              text: `记忆正文不是结构化病例：${details}。可用字段：entity/entityType/crop/site/severity/confidence/evidence/differentials/citations/prevention/caveats/refused/escalate/dataVersion（不要自创键名，备注写进 caveats）。`,
            },
          ],
          details: {},
          isError: true,
        };
      }
      const proposal = { title, brief, body: body.data };
      return {
        content: [{ type: "text", text: "已向用户提交记忆保存请求，等待用户确认。" }],
        details: proposal,
        structuredContent: proposal,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// MCP 动态工具（声明由宿主下发，票 03 §3）
// ---------------------------------------------------------------------------

export function makeMcpTool(decl: McpToolDecl, deps: ToolDeps): AgentTool {
  return {
    name: decl.name,
    kind: "mcp",
    description: `${decl.description}（来源：MCP 服务器 ${decl.serverId}）`,
    parameters: (typeof decl.inputSchema === "object" && decl.inputSchema !== null ? decl.inputSchema : { type: "object", properties: {} }) as object,
    async execute(_id, params) {
      const r = await deps.bridge.mcpCall(decl.serverId, decl.name, (params as Record<string, unknown>) ?? {});
      const text = r.content
        .map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[图像内容]" : `[${c.type}]`))
        .join("\n");
      return { content: [{ type: "text", text: text || "(空结果)" }], details: r, isError: r.isError };
    },
  };
}

// ---------------------------------------------------------------------------
// 注册表
// ---------------------------------------------------------------------------

export function buildToolset(deps: ToolDeps): AgentTool[] {
  // 同一 toolset 内的所有工具共用一份凭证账本：archive_search 登记、report_* 回填与校验。
  const ledger = deps.ledger ?? createEvidenceLedger();
  const shared: ToolDeps = { ...deps, ledger };
  const tools: AgentTool[] = [];
  tools.push(makeArchiveSearchTool(shared));
  tools.push(makeWebSearchTool(shared));
  // 设备工具按会话所属工作区的设备配置存在性注册（票 43）：没配 → 模型读不到这两个工具
  if (deps.devices.sensor) tools.push(makeGetSensorDataTool(shared));
  if (deps.devices.camera) tools.push(makeGetCameraSnapshotTool(shared));
  const recall = makeRecallMemoryTool(shared);
  if (recall) tools.push(recall);
  const redline = makeCheckRedlineTool(shared);
  if (redline) tools.push(redline);
  tools.push(makeReportDiagnosisTool(deps.official, deps.cropLabel, ledger));
  tools.push(makeReportPreventionTool(deps.official, deps.cropLabel, ledger));
  // 默认区没有工作区（记忆按工作区隔离，ADR-0020/0021）：不暴露 propose_memory，避免产生无法落库的死路卡片。
  if (deps.memoryWritable) tools.push(makeProposeMemoryTool());
  for (const decl of deps.mcpTools) {
    tools.push(makeMcpTool(decl, deps));
  }
  return tools;
}

