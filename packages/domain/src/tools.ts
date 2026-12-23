/**
 * 工具契约与注册表（票 09 / ADR-0003）。
 * 工具面 = 六个领域工具 + 两个结构化回报工具（report_diagnosis / propose_memory）+ MCP 动态工具。
 * 全部只读、副作用为零；写操作（记忆落库）由宿主 UI 在用户确认后完成。
 * 工具定义住 agent（票 03 §3），数据操作经桥方法（kb.search / memory.recall / mcp.call / asset.read）。
 */
import type { AgentTool, AgentToolResult, McpContentPart } from "@agri/harness";
import { diagnosisCardSchema, type DiagnosisCard, type SensorFields } from "./rows.js";
import type { KbSearchResult } from "./protocol.js";

export type Library = "shared" | "pack" | "user-archive";

/** 桥方法（main 实现；票 03 §3 的四个数据操作）。 */
export interface AgentBridge {
  kbSearch(p: { library: Library; query: string; limit?: number }): Promise<KbSearchResult[]>;
  memoryRecall(memoryId: string): Promise<{ title: string; brief: string; body: unknown; createdAt: number } | null>;
  mcpCall(serverId: string, tool: string, args: Record<string, unknown>): Promise<{ content: McpContentPart[]; isError: boolean }>;
  assetRead(assetId: string): Promise<{ data: string; mimeType: string; width?: number; height?: number } | null>;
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
  /** 会诊编排（consult.ts）。 */
  runConsultation: (focus: string, options: { signal?: AbortSignal; onUpdate?: (partial: AgentToolResult) => void }) => Promise<ConsultationOutcome>;
  /** 当前会话是否有可取记忆（默认区没有记忆，ADR-0020）。 */
  memoryAvailable: boolean;
}

export interface ConsultationOutcome {
  status: "done" | "failed";
  round: number;
  experts: Array<{ name: string; attended: boolean; verdict?: string; confidence?: number; rationale?: string; error?: string }>;
  consensus?: "unanimous" | "partial" | "disputed";
  summary?: string;
  childSessionId?: string;
  error?: string;
}

const jsonSchema = (s: object) => s;

// ---------------------------------------------------------------------------
// 1. archive_search —— 官方知识库 + 本地知识库（票 16）
// ---------------------------------------------------------------------------

export function makeArchiveSearchTool(deps: ToolDeps): AgentTool {
  const libraries = deps.libraries;
  return {
    name: "archive_search",
    label: "知识库检索",
    kind: "domain",
    description:
      `在知识库中检索病虫害知识与药剂判据。library 参数选库：${libraries.map((l) =>
        l === "shared"
          ? `"shared"（官方·共享分区：禁限用名录、药名归一化、机理分组等国标判据）`
          : l === "pack"
            ? `"pack"（官方·作物分区：病虫害实体卡与防治要点）`
            : `"user-archive"（本地知识库：用户自存资料全文）`,
      ).join("；")}。检索结果带出处（ref/title），引用时必须标注出处。`,
    parameters: jsonSchema({
      type: "object",
      properties: {
        library: { type: "string", enum: libraries, description: "查哪个库" },
        query: { type: "string", description: "检索词（病害名、药剂名、症状关键词等）" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "返回条数，默认 5" },
      },
      required: ["library", "query"],
      additionalProperties: false,
    }),
    outputSchema: { type: "array", items: { type: "object" } },
    async execute(_id, params) {
      const p = params as { library: Library; query: string; limit?: number };
      const results = await deps.bridge.kbSearch({ library: p.library, query: p.query, limit: p.limit });
      const text =
        results.length === 0
          ? "（无命中）知识库中没有找到相关内容。"
          : results
              .map((r, i) => {
                const ver = r.versionDate ? ` · 数据版本 ${r.versionDate}` : "";
                return `[${i + 1}] ${r.title}（出处：${r.ref}${ver}）\n${r.snippet}`;
              })
              .join("\n\n");
      return { content: [{ type: "text", text }], details: { count: results.length }, structuredContent: results };
    },
  };
}

// ---------------------------------------------------------------------------
// 2. web_search —— 纯 HTTPS，不过桥（票 17 / ADR-0017）
// ---------------------------------------------------------------------------

const DEFAULT_SEARXNG_BASE = "https://degoog.org";
const EXA_MCP_URL = "https://mcp.exa.ai/mcp";

async function searxngSearch(baseUrl: string, query: string, limit: number, signal?: AbortSignal): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const url = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`搜索出口 HTTP ${res.status}`);
  const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string" && r.url.length > 0)
    .slice(0, limit)
    .map((r) => ({ title: r.title ?? r.url ?? "", url: r.url ?? "", snippet: (r.content ?? "").slice(0, 400) }));
}

/** Exa 免费 MCP 兜底：streamable-HTTP，免 key（票 26 实证 3/3）。 */
async function exaMcpSearch(query: string, limit: number, signal?: AbortSignal): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const call = async (body: Record<string, unknown>): Promise<unknown> => {
    const res = await fetch(EXA_MCP_URL, { method: "POST", headers, body: JSON.stringify(body), signal });
    if (!res.ok) throw new Error(`Exa MCP HTTP ${res.status}`);
    const sessionId = res.headers.get("mcp-session-id");
    const contentType = res.headers.get("content-type") ?? "";
    const text = await res.text();
    if (contentType.includes("text/event-stream")) {
      for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        try {
          const parsed = JSON.parse(t.slice(5).trim()) as { id?: number; result?: unknown; error?: { message?: string } };
          if (parsed.error) throw new Error(parsed.error.message);
          if (parsed.result !== undefined) return parsed.result;
        } catch (e) {
          if (e instanceof SyntaxError) continue;
          throw e;
        }
      }
      throw new Error("Exa MCP SSE 无结果");
    }
    const parsed = JSON.parse(text) as { result?: unknown; error?: { message?: string }; id?: number };
    if (parsed.error) throw new Error(parsed.error.message);
    return parsed.result;
    void sessionId;
  };
  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agri-workbench", version: "0.1.0" } } });
  await call({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => undefined);
  const tools = (await call({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })) as { tools?: Array<{ name: string }> } | undefined;
  const toolName = tools?.tools?.find((t) => /search/i.test(t.name))?.name ?? "web_search";
  const result = (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: toolName, arguments: { query, numResults: limit } } })) as
    | { content?: Array<{ type: string; text?: string }> }
    | undefined;
  const text = result?.content?.map((c) => c.text ?? "").join("\n") ?? "";
  // Exa 返回 "Title: ...\nURL: ...\nHighlights: ..." 文本块 —— 轻解析
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  const blocks = text.split(/\n(?=Title:)/g);
  for (const block of blocks) {
    const title = /Title:\s*(.+)/.exec(block)?.[1]?.trim();
    const url = /URL:\s*(\S+)/.exec(block)?.[1]?.trim();
    if (title && url) {
      out.push({ title, url, snippet: block.slice(block.indexOf("URL:") + 4).replace(/^:\s*/,"").slice(0, 400) });
    }
  }
  return out.slice(0, limit);
}

/** SSRF 简化守卫（票 26：~20 行）：结果 URL 只允许 http(s) 公网地址。 */
function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname;
    if (/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|::1|\[)/i.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export function makeWebSearchTool(deps: ToolDeps): AgentTool {
  return {
    name: "web_search",
    label: "联网检索",
    kind: "domain",
    description:
      "联网搜索补检索（知识库不足时使用）。只返回标题+URL+摘要，不抓正文。默认走免 key 公共出口（degoog 优先、Exa 兜底），失败时明确报告「未能联网」。注意：采用任何非官方库来源的用药建议前，必须先用 archive_search 核对现行禁限用名录。",
    parameters: jsonSchema({
      type: "object",
      properties: {
        query: { type: "string", description: "搜索词" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "返回条数，默认 5" },
      },
      required: ["query"],
      additionalProperties: false,
    }),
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
      const engines: Array<() => Promise<Array<{ title: string; url: string; snippet: string }>>> = [];
      if (deps.webSearch.mode === "custom" && deps.webSearch.customSearxngUrl) {
        engines.push(() => searxngSearch(deps.webSearch.customSearxngUrl ?? DEFAULT_SEARXNG_BASE, p.query, limit, signal));
      } else {
        engines.push(() => searxngSearch(DEFAULT_SEARXNG_BASE, p.query, limit, signal));
      }
      engines.push(() => exaMcpSearch(p.query, limit, signal));
      const failures: string[] = [];
      for (const engine of engines) {
        try {
          const results = (await engine()).filter((r) => isPublicHttpUrl(r.url));
          if (results.length === 0) {
            failures.push("出口返回 0 条");
            continue;
          }
          const text = results
            .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
            .join("\n\n");
          return {
            content: [{ type: "text", text: `（检索时间：${new Date().toISOString().slice(0, 10)}；结果需自行判断时效）\n\n${text}` }],
            details: { count: results.length },
            structuredContent: results,
          };
        } catch (err) {
          failures.push(err instanceof Error ? err.message : String(err));
        }
      }
      return {
        content: [{ type: "text", text: `未能联网：所有搜索出口都失败了（${failures.join("；")}）。请基于知识库作答，并明确告知用户本次未能联网核实。` }],
        details: { failed: true, failures },
        isError: false,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 3. consult_experts —— 多专家会诊（ADR-0007；成本门控走 beforeToolCall 确认卡）
// ---------------------------------------------------------------------------

export function makeConsultExpertsTool(deps: ToolDeps): AgentTool {
  return {
    name: "consult_experts",
    label: "专家会诊",
    kind: "domain",
    description:
      "发起多专家会诊（病理 / 昆虫 / 栽培营养三位专家独立诊断）。适用：多个候选难以取舍、证据冲突、或高抗药性风险的用药决策。三位专家各自独立分析后返回会诊意见（一致 / 部分到席 / 分歧）。用户需确认后才会真正发起。",
    parameters: jsonSchema({
      type: "object",
      properties: {
        focus: { type: "string", description: "会诊焦点：需要专家们判断的核心问题（一句话）" },
        experts: {
          type: "array",
          items: { type: "string", enum: ["植物病理专家", "昆虫专家", "栽培营养专家"] },
          description: "指定到席专家（留空 = 三位全到）。分歧二轮时只填分歧专家。",
        },
      },
      required: ["focus"],
      additionalProperties: false,
    }),
    outputSchema: { type: "object" },
    async execute(_id, params, signal, onUpdate) {
      const p = params as { focus: string; experts?: string[] };
      const outcome = await deps.runConsultation(p.focus, { signal, onUpdate });
      const lines = outcome.experts.map((e) =>
        e.attended
          ? `- ${e.name}：${e.verdict ?? "(未给出结论)"}（置信 ${e.confidence ?? "?"}）${e.rationale ? ` —— ${e.rationale}` : ""}`
          : `- ${e.name}：未能到席（${e.error ?? "超时或失败"}）`,
      );
      const consensusText =
        outcome.consensus === "unanimous"
          ? "三位专家意见一致"
          : outcome.consensus === "partial"
            ? "部分专家未能到席"
            : outcome.consensus === "disputed"
              ? "专家意见存在分歧（请向用户追问区分性信息后，可再次发起仅含分歧专家的二轮会诊）"
              : "会诊未完成";
      return {
        content: [{ type: "text", text: `会诊结果（${consensusText}）：\n${lines.join("\n")}` }],
        details: outcome,
        structuredContent: outcome,
        isError: outcome.status === "failed",
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 4. get_sensor_data —— 传感器 MCP（票 22）
// ---------------------------------------------------------------------------

export function makeGetSensorDataTool(deps: ToolDeps): AgentTool {
  return {
    name: "get_sensor_data",
    label: "读取传感器",
    kind: "domain",
    description:
      "读取当前田块环境六字段（空气温度℃、空气湿度%、叶面湿度%、光照 μmol/m²/s、土壤温度℃、土壤湿度%）。数值为原始读数，农业含义：高湿+适温利于稻瘟/纹枯等真菌病害侵染；叶面湿度持续 >8h 显著提高侵染风险。",
    parameters: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
    outputSchema: { type: "object" },
    async execute(_id, _params, signal) {
      const r = await deps.bridge.mcpCall("sensor", "get_current_reading", {}, );
      void signal;
      if (r.isError) {
        const text = r.content.map((c) => c.text ?? "").join("\n");
        return { content: [{ type: "text", text: `传感器读取失败：${text || "未知错误"}` }], details: r, isError: true };
      }
      const raw = r.content.find((c) => c.type === "text")?.text ?? "{}";
      let fields: Partial<SensorFields> = {};
      try {
        fields = JSON.parse(raw) as Partial<SensorFields>;
      } catch {
        return { content: [{ type: "text", text: "传感器返回格式无法解析" }], details: r, isError: true };
      }
      const f = fields as SensorFields;
      const text = [
        `空气温度：${f.airTempC} ℃`,
        `空气湿度：${f.airHumidityPct} %`,
        `叶面湿度：${f.leafWetnessPct} %`,
        `光照：${f.lightUmol} μmol/m²/s`,
        `土壤温度：${f.soilTempC} ℃`,
        `土壤湿度：${f.soilHumidityPct} %`,
        `（读数时间：${new Date().toISOString()}）`,
      ].join("\n");
      return { content: [{ type: "text", text }], details: { fields: f, capturedAt: Date.now() }, structuredContent: { fields: f, capturedAt: Date.now() } };
    },
  };
}

// ---------------------------------------------------------------------------
// 5. get_camera_snapshot —— 摄像头 MCP → 存资产 → YOLO（main 侧串接，票 03 §4）
// ---------------------------------------------------------------------------

export function makeGetCameraSnapshotTool(deps: ToolDeps): AgentTool {
  return {
    name: "get_camera_snapshot",
    label: "抓取摄像头帧",
    kind: "domain",
    description: "抓取田间摄像头当前帧（base64 内联，不落盘到会话外），并附带本地检测结果（若有检测器）。用于观察田间实况。",
    parameters: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
    outputSchema: { type: "object" },
    async execute(_toolCallId, _params, _signal, onUpdate) {
      // 约定：main 的 mcp.call 处理器对 camera.get_current_frame 做增强 ——
      // 帧 → 存资产 → YOLO 检测 → content[0] = "asset:<assetId>\n<检测说明>"（票 03 §4 两入口都必经检测）。
      const r = await deps.bridge.mcpCall("camera", "get_current_frame", {});
      if (r.isError) {
        const text = r.content.map((c) => c.text ?? "").join("\n");
        return { content: [{ type: "text", text: `摄像头读取失败：${text || "未知错误"}` }], details: r, isError: true };
      }
      const note = r.content.find((c) => c.type === "text")?.text ?? "";
      const assetId = /^asset:(\S+)/.exec(note)?.[1] ?? "";
      const detectionNote = note.slice(assetId.length + 6).trim();
      onUpdate?.({ content: [{ type: "text", text: "已获取摄像头帧" }], details: {} });
      const read = assetId ? await deps.bridge.assetRead(assetId) : null;
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
      if (detectionNote) content.push({ type: "text", text: detectionNote });
      if (read) content.push({ type: "image", data: read.data, mimeType: read.mimeType });
      if (!read) content.push({ type: "text", text: "（摄像头图像数据不可用）" });
      return {
        content,
        details: { assetId },
        structuredContent: { assetId, capturedAt: Date.now() },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 6. recall_memory —— 按 id 取单条记忆正文（ADR-0021；默认区/关闭时不存在）
// ---------------------------------------------------------------------------

export function makeRecallMemoryTool(deps: ToolDeps): AgentTool | null {
  if (!deps.memoryAvailable) return null;
  return {
    name: "recall_memory",
    label: "取用记忆",
    kind: "domain",
    description: "按记忆 id 取用一条历史病例记忆的完整正文（id 来自系统提示词中的记忆清单）。记忆是用户显式保存的病例摘要：采用其中任何用药建议前，必须先用 archive_search 核对现行禁限用名录。",
    parameters: jsonSchema({
      type: "object",
      properties: { memoryId: { type: "string", description: "记忆清单中的记忆 id" } },
      required: ["memoryId"],
      additionalProperties: false,
    }),
    outputSchema: { type: "object" },
    async execute(_id, params) {
      const p = params as { memoryId: string };
      const m = await deps.bridge.memoryRecall(p.memoryId);
      if (!m) {
        return { content: [{ type: "text", text: `记忆 ${p.memoryId} 不存在（可能已被用户删除）。` }], details: {}, isError: true };
      }
      const text = `【记忆】${m.title}（保存于 ${new Date(m.createdAt).toISOString().slice(0, 10)}）\n简述：${m.brief}\n正文：${JSON.stringify(m.body)}`;
      return { content: [{ type: "text", text }], details: m, structuredContent: m };
    },
  };
}

// ---------------------------------------------------------------------------
// 7. report_diagnosis —— 结构化诊断结论（票 14 路线 A'：结构化回报工具，零副作用）
// ---------------------------------------------------------------------------

export function makeReportDiagnosisTool(): AgentTool {
  return {
    name: "report_diagnosis",
    label: "生成诊断结论",
    kind: "report",
    description:
      "给出结构化诊断结论卡（一次诊断的收束动作）。字段：entity（病虫害名）、confidence（0-1）、crop、site（危害部位/生育期）、severity、evidence（依据清单）、differentials（鉴别要点）、treatments（防治建议，每条必须带 citationIds 指向 citations）、citations（出处：library+ref+title）、caveats（不确定性说明）、refused（是否为拒答卡）。超出官方资料范围的用药问题必须 refused=true 并在 caveats 说明。",
    parameters: jsonSchema(diagnosisCardSchema),
    outputSchema: { type: "object" },
    execute: async (_id, params) => {
      const parsed = diagnosisCardSchema.safeParse(params);
      if (!parsed.success) {
        return {
          content: [{ type: "text", text: `诊断卡字段不合法：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` }],
          details: {},
          isError: true,
        };
      }
      const card = parsed.data as DiagnosisCard;
      const cite = card.citations.map((c) => `「${c.title}」(${c.ref})`).join("；");
      return {
        content: [{ type: "text", text: `诊断结论：${card.entity}（置信 ${card.confidence}）${cite ? `，出处：${cite}` : ""}` }],
        details: card,
        structuredContent: card,
        terminate: true,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 8. propose_memory —— 记忆提案（宿主介导写入，ADR-0021：agent 不落库）
// ---------------------------------------------------------------------------

export function makeProposeMemoryTool(): AgentTool {
  return {
    name: "propose_memory",
    label: "提议保存记忆",
    kind: "report",
    description:
      "提议把本次病例保存为长期记忆（用户确认后才落库）。title 一句话概括，brief 两三句简述（会注入未来同田同作物的会话），body 为结构化病例（复用诊断卡字段：entity/confidence/evidence/treatments/citations 等）。只有用户明确希望记住本病例时才提议，不要主动频繁提议。",
    parameters: jsonSchema({
      type: "object",
      properties: {
        title: { type: "string", description: "一句话标题（如：东块田稻飞虱偏重发生，联苯菊酯+吡蚜酮防治）" },
        brief: { type: "string", description: "2-3 句简述（未来会话只注入这一段）" },
        body: { type: "object", description: "结构化病例（诊断卡字段）" },
      },
      required: ["title", "brief", "body"],
      additionalProperties: false,
    }),
    outputSchema: { type: "object" },
    execute: async (_id, params) => {
      const p = params as { title: string; brief: string; body: unknown };
      return {
        content: [{ type: "text", text: "已向用户提交记忆保存请求，等待用户确认。" }],
        details: p,
        structuredContent: p,
        terminate: true,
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
    label: `MCP:${decl.name}`,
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
  const tools: AgentTool[] = [];
  tools.push(makeArchiveSearchTool(deps));
  tools.push(makeWebSearchTool(deps));
  tools.push(makeConsultExpertsTool(deps));
  tools.push(makeGetSensorDataTool(deps));
  tools.push(makeGetCameraSnapshotTool(deps));
  const recall = makeRecallMemoryTool(deps);
  if (recall) tools.push(recall);
  tools.push(makeReportDiagnosisTool());
  tools.push(makeProposeMemoryTool());
  for (const decl of deps.mcpTools) {
    tools.push(makeMcpTool(decl, deps));
  }
  return tools;
}

/** 工具的中文标签表（投影/UI 用）。 */
export const TOOL_LABELS: Record<string, string> = {
  archive_search: "知识库检索",
  web_search: "联网检索",
  consult_experts: "专家会诊",
  get_sensor_data: "读取传感器",
  get_camera_snapshot: "抓取摄像头帧",
  recall_memory: "取用记忆",
  report_diagnosis: "生成诊断结论",
  propose_memory: "提议保存记忆",
};
