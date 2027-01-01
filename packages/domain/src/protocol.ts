/**
 * 跨边界协议（票 04 / ADR-0015）：一套信封、两张命令面。
 * - 渲染↔main：MessagePort 上的 NDJSON（Channel RPC 的最小形态）
 * - main↔agent：NDJSON stdio
 * 全部 zod 校验；版本握手见 PROTOCOL_VERSION 与 hello/ready。
 */
import { z } from "zod";
import { conversationRowSchema, rowTransportSchema, diagnosisCardSchema, sensorFieldsSchema, type ConversationRow } from "./rows.js";

export const PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// 信封
// ---------------------------------------------------------------------------

export const envelopeSchema = z.union([
  z.object({ t: z.literal("req"), id: z.number().int(), cmd: z.string(), params: z.unknown().optional() }),
  z.union([
    z.object({ t: z.literal("res"), id: z.number().int(), ok: z.literal(true), result: z.unknown().optional() }),
    z.object({ t: z.literal("res"), id: z.number().int(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  ]),
  z.object({ t: z.literal("evt"), evt: z.record(z.string(), z.unknown()) }),
]);
export type Envelope = z.infer<typeof envelopeSchema>;
export type EnvelopeSender = (env: Envelope) => void;

export class ProtocolError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// 官方知识库作物分区与层（与 apps/desktop/src/main/kb/schema.ts 的 CROPS/LAYERS 对齐）
// ---------------------------------------------------------------------------

/** 官方知识库作物分区（schema.ts CROPS）。 */
export const KB_CROPS = ["rice", "wheat", "maize"] as const;
export const kbCropSchema = z.enum(KB_CROPS);
export type KbCrop = z.infer<typeof kbCropSchema>;

/** 官方知识库层（schema.ts LAYERS：shared + entities + L0–L4）。 */
export const KB_LAYERS = ["shared", "entities", "L0", "L1", "L2", "L3", "L4"] as const;
export const kbLayerSchema = z.enum(KB_LAYERS);
export type KbLayer = z.infer<typeof kbLayerSchema>;

/**
 * 检索参数里的 layer 枚举：排除 "shared"（它与 library 的 "shared" 撞名，
 * 模型常误把 layer 当 library）。共享分区用 library:"shared" 表达，layer 只取包内层。
 */
export const KB_QUERY_LAYERS = ["entities", "L0", "L1", "L2", "L3", "L4"] as const;
export const kbQueryLayerSchema = z.enum(KB_QUERY_LAYERS);
export type KbQueryLayer = z.infer<typeof kbQueryLayerSchema>;

// ---------------------------------------------------------------------------
// 领域数据形状（两个边界共用）
// ---------------------------------------------------------------------------

export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** 必填枚举：34 个省级单位（ADR-0020）。 */
  province: z.string(),
  address: z.string().optional(),
  createdAt: z.number(),
  sessionCount: z.number().int().optional(),
  memoryCount: z.number().int().optional(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const PROVINCES = [
  "北京市", "天津市", "河北省", "山西省", "内蒙古自治区", "辽宁省", "吉林省", "黑龙江省",
  "上海市", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省", "河南省",
  "湖北省", "湖南省", "广东省", "广西壮族自治区", "海南省", "重庆市", "四川省", "贵州省",
  "云南省", "西藏自治区", "陕西省", "甘肃省", "青海省", "宁夏回族自治区", "新疆维吾尔自治区",
  "香港特别行政区", "澳门特别行政区", "台湾省",
] as const;

/** 记忆正文（存储/读取）：结构化病例（复用诊断卡字段；允许历史数据里的额外键，但已知字段必须合法）。 */
export const memoryBodySchema = diagnosisCardSchema.partial().catchall(z.unknown());
export type MemoryBody = z.infer<typeof memoryBodySchema>;

/**
 * 记忆正文（propose_memory 入参）：strict，未知键直接报错并提示正确字段。
 * 避免模型自创「红线核对」「cases」等结构，落库后主实体/evidence 被默认值冲空。
 */
export const memoryBodyInputSchema = diagnosisCardSchema.partial().strict();
export type MemoryBodyInput = z.infer<typeof memoryBodyInputSchema>;

export const memoryCardStateSchema = z.enum(["saved", "dismissed"]);
export type MemoryCardState = z.infer<typeof memoryCardStateSchema>;

export const memoryItemSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  crop: z.string(),
  createdAt: z.number(),
  title: z.string(),
  brief: z.string(),
  /** 结构化病例（复用 diagnosis 卡字段，ADR-0021）。 */
  body: memoryBodySchema,
  sourceSessionId: z.string().optional(),
});
export type MemoryItem = z.infer<typeof memoryItemSchema>;

export const sessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable().optional(),
  cropPackId: z.string(),
  cropPackName: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

const sessionMatchSchema = z.object({
  sessionId: z.string(),
  /** 正文命中的回合；只有标题/作物/田块命中时缺省。 */
  turnId: z.string().optional(),
  snippet: z.string(),
});
export type SessionMatch = z.infer<typeof sessionMatchSchema>;

/** 当前会话所属工作区 id（默认区为 null）；renderer 各处不再各自 sessions.find。 */
export function activeWorkspaceIdOf(sessions: ReadonlyArray<Pick<SessionSummary, "id" | "workspaceId">>, activeSessionId: string | null): string | null {
  if (!activeSessionId) return null;
  return sessions.find((s) => s.id === activeSessionId)?.workspaceId ?? null;
}

export const modelConfigSchema = z.object({
  baseUrl: z.string().default(""),
  apiKey: z.string().default(""),
  model: z.string().default(""),
  /** 聊天中显示的名称（可选；为空时回退到 model id）。 */
  name: z.string().optional(),
  contextWindow: z.number().int().positive().default(131072),
  maxOutputTokens: z.number().int().positive().default(8192),
  temperature: z.number().min(0).max(2).optional(),
  /** 思考档位（由 resolveModelConfig 从 model.think 解析；用于透传 reasoning_effort）。 */
  think: z.enum(["low", "mid", "high"]).optional(),
});
export type ModelConfig = z.infer<typeof modelConfigSchema>;

// ---------------------------------------------------------------------------
// 模型设置（票 07 UI 定稿：自定义供应商管理 + 思考档位）
// 多供应商列表 + 当前选中（activeProviderId/activeModelId + think 三档）。
// agent 侧仍消费旧的 ModelConfig 形状 —— resolveModelConfig 负责解析。
// ---------------------------------------------------------------------------

export const modelEntrySchema = z.object({
  id: z.string().min(1),
  /** 聊天与列表中的显示名称（可选；留空时显示 id）。 */
  name: z.string().max(60).optional(),
  contextWindow: z.number().int().positive().default(131072),
  maxOutputTokens: z.number().int().positive().default(8192),
});
export type ModelEntry = z.infer<typeof modelEntrySchema>;

export const providerConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  baseUrl: z.string().default(""),
  apiKey: z.string().default(""),
  /** 连接测试结果缓存：ok / fail / untested（状态点）。 */
  status: z.enum(["ok", "fail", "untested"]).default("untested"),
  /** 启用后才出现在聊天的可选列表。 */
  enabled: z.boolean().default(true),
  models: z.array(modelEntrySchema).default([]),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

/** 思考档位 → temperature 映射：低 0.2 / 中 0.4 / 高 0.7。 */
export const THINK_TEMPERATURE = { low: 0.2, mid: 0.4, high: 0.7 } as const;
export type ThinkLevel = keyof typeof THINK_TEMPERATURE;
/** 思考档位顺序（UI 分段控件与提示共用）。 */
export const THINK_LEVELS = ["low", "mid", "high"] as const satisfies ReadonlyArray<ThinkLevel>;

export const modelSettingsSchema = z.object({
  providers: z.array(providerConfigSchema).default([]),
  activeProviderId: z.string().optional(),
  activeModelId: z.string().optional(),
  think: z.enum(["low", "mid", "high"]).default("mid"),
});
export type ModelSettings = z.infer<typeof modelSettingsSchema>;

/** 模型条目保存前校验（表单与存储共用同一条规则）。返回错误文案；合法返回 null。 */
export function validateModelEntry(entry: { id: string; contextWindow: number; maxOutputTokens: number }, existing: ReadonlyArray<{ id: string }>, editIndex: number | null): string | null {
  const id = entry.id.trim();
  if (!id) return "模型 ID 不能为空";
  if (existing.some((m, i) => m.id === id && (editIndex !== null ? i !== editIndex : true))) return "该供应商已存在同名模型 ID";
  if (!Number.isSafeInteger(entry.contextWindow) || entry.contextWindow < 1 || !Number.isSafeInteger(entry.maxOutputTokens) || entry.maxOutputTokens < 1) {
    return "上下文窗口和最大输出需要填写正整数";
  }
  if (entry.maxOutputTokens >= entry.contextWindow) return "最大输出需要小于上下文窗口";
  return null;
}

/** 模型条目表单清洗：id/name 去空白，name 留空时不写字段。 */
export function cleanModelEntry(entry: ModelEntry): ModelEntry {
  const name = entry.name?.trim();
  return {
    id: entry.id.trim(),
    ...(name ? { name } : {}),
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
  };
}

/** 供应商在列表中的展示名：空名回退「未命名」。 */
export function providerDisplayName(p: { name: string }): string {
  return p.name.trim() || "未命名";
}

/** 模型列表更新：编辑或追加（editIndex 为 null 时追加）。 */
export function upsertModelEntry(models: ReadonlyArray<ModelEntry>, entry: ModelEntry, editIndex: number | null): ModelEntry[] {
  if (editIndex !== null) return models.map((m, i) => (i === editIndex ? entry : m));
  return [...models, entry];
}

/** 解析当前生效模型；未配置返回 null。 */
export function resolveModelConfig(s: { model: ModelSettings }): ModelConfig | null {
  const ms = s.model;
  const providers = ms.providers.filter((p) => p.enabled && p.models.length > 0);
  const provider = providers.find((p) => p.id === ms.activeProviderId) ?? providers[0];
  if (!provider) return null;
  const entry = provider.models.find((m) => m.id === ms.activeModelId) ?? provider.models[0];
  if (!entry) return null;
  return {
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: entry.id,
    ...(entry.name?.trim() ? { name: entry.name.trim() } : {}),
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    temperature: THINK_TEMPERATURE[ms.think],
    think: ms.think,
  };
}

// ---------------------------------------------------------------------------
// MCP 服务器配置表（票 06/24/43）：kind=generic 为第三方通用 MCP（全局）；kind=device 为工作区设备 MCP
// （传感器/摄像头，id 固定 sensor/camera，按 workspaceId 绑定；stdio 命令留空 = 应用自带虚拟进程）。
// ---------------------------------------------------------------------------

export const deviceRoleSchema = z.enum(["sensor", "camera"]);
export type DeviceRole = z.infer<typeof deviceRoleSchema>;

/** 设备 MCP 的客户端键（按工作区 + 角色唯一定位；与通用 MCP 的 server.id 区分）。 */
export function deviceClientKey(workspaceId: string, role: DeviceRole): string {
  return `device:${workspaceId}:${role}`;
}

export const mcpServerSettingSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(40),
    /** generic = 第三方通用 MCP；device = 工作区设备 MCP（票 43：底层同一张配置表）。 */
    kind: z.enum(["generic", "device"]).default("generic"),
    /** 设备配置必填（属于哪块田）；通用 MCP 恒为 null。 */
    workspaceId: z.string().nullable().default(null),
    transport: z.enum(["stdio", "http"]),
    /** stdio；设备配置的 stdio 留空表示使用应用自带虚拟设备进程。 */
    command: z.string().optional(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    /** http */
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).default({}),
    timeoutMs: z.number().int().min(1000).max(120000).default(30000),
    /** 工具暴露：direct = 注入工具清单；hidden = 保留登记但暂不下发（票 06）。 */
    exposure: z.enum(["direct", "hidden"]).default("direct"),
    enabled: z.boolean().default(true),
  })
  .superRefine((s, ctx) => {
    if (s.kind === "device") {
      if (!s.workspaceId) ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "设备配置必须指定工作区" });
      if (s.id !== "sensor" && s.id !== "camera") {
        ctx.addIssue({ code: "custom", path: ["id"], message: "设备配置 id 只能是 sensor 或 camera" });
      }
    } else if (s.workspaceId) {
      ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "通用 MCP 服务器不能绑定工作区" });
    }
  });
export type McpServerSetting = z.infer<typeof mcpServerSettingSchema>;

/** asset.ingestImage 结果：转码回传入库后的资产元数据。 */
export const ingestedAssetSchema = z.object({
  assetId: z.string(),
  mimeType: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
  sizeBytes: z.number(),
});
export type IngestedAsset = z.infer<typeof ingestedAssetSchema>;

export const deviceSaveParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
    role: deviceRoleSchema,
    transport: z.enum(["stdio", "http"]).default("stdio"),
    command: z.string().optional(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).default({}),
    timeoutMs: z.number().int().min(1000).max(120000).default(15000),
    enabled: z.boolean().default(true),
  })
  .strict();
export type DeviceSaveParams = z.infer<typeof deviceSaveParamsSchema>;

export const settingsSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).default("system"),
  model: modelSettingsSchema.prefault({}),
  webSearch: z
    .object({
      enabled: z.boolean().default(true),
      /** default = 免 key 公共出口（degoog 优先 + Exa 兜底）；custom = 自建 SearXNG。 */
      mode: z.enum(["default", "custom"]).default("default"),
      customSearxngUrl: z.string().optional(),
    })
    .prefault({}),
  memoryEnabled: z.boolean().default(true),
  sensorPollSeconds: z.number().min(1).max(60).default(2.5),
  archiveDir: z.string().optional(),
  /** 情境日期（YYYY-MM-DD）：设置后系统提示词的「今天」与 L1 判定日期都用它；用于历史资料回放/测试。 */
  simulatedToday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  mcpServers: z.array(mcpServerSettingSchema).default([]),
});
export type SettingsDoc = z.infer<typeof settingsSchema>;

// ---------------------------------------------------------------------------
// 设置增量（settings.set）：键级整体替换，仅 model / webSearch 一层合并。
// 形状在本 schema 收窄：调用者只传意图字段，不搬运整包快照；合并规则只此一处。
// ---------------------------------------------------------------------------

export const modelSettingsPatchSchema = z
  .object({
    providers: z.array(providerConfigSchema).optional(),
    activeProviderId: z.string().optional(),
    activeModelId: z.string().optional(),
    think: z.enum(["low", "mid", "high"]).optional(),
  })
  .strict();
export const webSearchPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["default", "custom"]).optional(),
    customSearxngUrl: z.string().optional(),
  })
  .strict();
export const settingsPatchSchema = z
  .object({
    theme: z.enum(["light", "dark", "system"]).optional(),
    model: modelSettingsPatchSchema.optional(),
    webSearch: webSearchPatchSchema.optional(),
    memoryEnabled: z.boolean().optional(),
    sensorPollSeconds: z.number().min(1).max(60).optional(),
    archiveDir: z.string().optional(),
    simulatedToday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    mcpServers: z.array(mcpServerSettingSchema).optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/** 应用增量到设置文档：键级替换，model / webSearch 各合并一层。 */
export function patchSettings(doc: SettingsDoc, patch: SettingsPatch): SettingsDoc {
  const { simulatedToday, ...rest } = patch;
  const next: Record<string, unknown> = {
    ...doc,
    ...rest,
    model: { ...doc.model, ...patch.model },
    webSearch: { ...doc.webSearch, ...patch.webSearch },
  };
  if (simulatedToday === null) delete next.simulatedToday;
  else if (simulatedToday !== undefined) next.simulatedToday = simulatedToday;
  return settingsSchema.parse(next);
}
/**
 * 当前生效的「今天」：情境日期优先（字符串 YYYY-MM-DD 按本地日期解析），否则取系统时钟。
 * 用于系统提示词「今天」与 L1 名录生效日判定，保证两者同一口径。
 */
export function effectiveNow(settings: Pick<SettingsDoc, "simulatedToday">, realNow: Date): Date {
  const s = settings.simulatedToday;
  if (!s) return realNow;
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return realNow;
  return new Date(y, m - 1, d, 12, 0, 0);
}

// ---------------------------------------------------------------------------
// 作物技能包（ADR-0006：两块结构，包不携带知识；2026-12-22 起 YOLO 为 v2 可选扩展，v1 不含检测器）
// ---------------------------------------------------------------------------

export const packSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  references: z.array(z.object({ name: z.string(), body: z.string() })).default([]),
});
export type PackSkill = z.infer<typeof packSkillSchema>;

export const packInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  crop: z.string(),
  /** 官方包指向的官方知识库作物分区；第三方包恒无（结构收窄在 packs.ts）。 */
  knowledgePointer: kbCropSchema.nullable().optional(),
  version: z.string(),
  official: z.boolean(),
  license: z.string().default(""),
  description: z.string().default(""),
  /** 检索范围：官方包三值全允许；第三方包收窄为仅 user-archive（ADR-0006）。 */
  libraries: z.array(z.enum(["shared", "pack", "user-archive"])).default(["shared", "pack", "user-archive"]),
  skills: z.array(packSkillSchema).default([]),
  builtin: z.boolean().default(false),
});
export type PackInfo = z.infer<typeof packInfoSchema>;

export const installedPackSchema = packInfoSchema.extend({
  installedAt: z.number().default(0),
  scriptsIgnored: z.boolean().default(false),
});
export type InstalledPack = z.infer<typeof installedPackSchema>;

export const marketEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  crop: z.string(),
  version: z.string(),
  description: z.string().default(""),
  license: z.string().default(""),
  /** git 仓库地址（静态清单，ADR-0009）。 */
  repo: z.string(),
  official: z.boolean().default(false),
  /** ---- 以下为市场页展示字段（票 16，可选，缺省走兜底文案）---- */
  /** 一句话简介（卡片正文）。 */
  brief: z.string().optional(),
  /** 官方知识库分区名，如「水稻分区」。 */
  section: z.string().optional(),
  /** 覆盖实体数。 */
  entitiesCount: z.number().int().optional(),
  /** 版本历史 [[版本, 说明]]。 */
  changelog: z.array(z.tuple([z.string(), z.string()])).optional(),
  /** 详细介绍（详情页正文）。 */
  intro: z.string().optional(),
  /** 随应用内置（不可卸载）。 */
  builtin: z.boolean().default(false),
});
export type MarketEntry = z.infer<typeof marketEntrySchema>;

// ---------------------------------------------------------------------------
// 本地知识库（用户资料库）状态（ADR-0013）
// ---------------------------------------------------------------------------

export const archiveStatusSchema = z.object({
  dir: z.string().optional(),
  docs: z.number().int().default(0),
  chunks: z.number().int().default(0),
  invalidCount: z.number().int().default(0),
  /** 超长被截断的文档数（部分索引仍可检索）。 */
  truncatedCount: z.number().int().default(0),
  lastScanAt: z.number().optional(),
  docsList: z
    .array(
      z.object({
        docId: z.string(),
        path: z.string(),
        title: z.string(),
        chunks: z.number().int(),
        status: z.enum(["ok", "truncated"]),
      }),
    )
    .default([]),
  invalidDocs: z
    .array(
      z.object({
        docId: z.string(),
        path: z.string(),
        reason: z.string(),
        status: z.enum(["missing", "failed"]).optional(),
      }),
    )
    .default([]),
});
export type ArchiveStatus = z.infer<typeof archiveStatusSchema>;

// ---------------------------------------------------------------------------
// 会话初始化（main → agent，session.open 载荷）
// ---------------------------------------------------------------------------

export const deviceAvailabilitySchema = z.object({ sensor: z.boolean(), camera: z.boolean() });
export type DeviceAvailability = z.infer<typeof deviceAvailabilitySchema>;

export const sessionInitSchema = z.object({
  sessionId: z.string(),
  workspace: z.object({ id: z.string(), name: z.string(), province: z.string(), address: z.string().optional() }).nullable(),
  cropPack: packInfoSchema,
  model: modelConfigSchema,
  /** 注入集 = 当前工作区 × 当前会话作物（ADR-0021），每条带 id。 */
  memories: z.array(z.object({ id: z.string(), title: z.string(), brief: z.string(), createdAt: z.number() })).default([]),
  /** 当前会话所属工作区已配置且连接成功的设备（票 43：按会话工作区解析，默认区恒为 false）。 */
  devices: deviceAvailabilitySchema.prefault({ sensor: false, camera: false }),
  mcpTools: z
    .array(z.object({ serverId: z.string(), name: z.string(), description: z.string().default(""), inputSchema: z.unknown().optional() }))
    .default([]),
  settings: z
    .object({
      webSearchEnabled: z.boolean().default(true),
      memoryEnabled: z.boolean().default(true),
      today: z.string(),
    })
    .prefault({ today: "" }),
  history: z.array(conversationRowSchema).default([]),
  /** 重新生成时从原会话的最大行号续接，不复用已撤回的行号。 */
  nextRowId: z.number().int().positive().optional(),
});
export type SessionInit = z.infer<typeof sessionInitSchema>;
export type HistoryRow = ConversationRow;

// ---------------------------------------------------------------------------
// 渲染 → main 命令面（票 04 命令表）
// ---------------------------------------------------------------------------

export const r2mCommands = {
  "app.info": z.object({}).strict(),
  "session.create": z.object({ workspaceId: z.string().nullable(), cropPackId: z.string() }).strict(),
  "session.list": z.object({}).strict(),
  "session.search": z.object({ query: z.string().trim().min(1).max(80) }).strict(),
  "session.open": z.object({ id: z.string() }).strict(),
  "session.delete": z.object({ id: z.string() }).strict(),
  "session.rename": z.object({ id: z.string(), title: z.string().min(1).max(80) }).strict(),
  "session.send": z.object({ sessionId: z.string(), text: z.string().default(""), assetIds: z.array(z.string()).default([]) }).strict(),
  "session.abort": z.object({ sessionId: z.string() }).strict(),
  /** 重新生成：删除该回合及之后的全部行，重开会话上下文，并用原用户消息重新提问。 */
  "session.regenerate": z.object({ sessionId: z.string(), turnId: z.string() }).strict(),
  "session.export": z.object({ id: z.string() }).strict(),
  "workspace.list": z.object({}).strict(),
  "workspace.create": z.object({ name: z.string().min(1).max(40), province: z.string(), address: z.string().max(120).optional() }).strict(),
  "workspace.deletePreview": z.object({ id: z.string() }).strict(),
  "workspace.delete": z.object({ id: z.string() }).strict(),
  "memory.list": z.object({ workspaceId: z.string().nullable() }).strict(),
  "memory.create": z.object({
    workspaceId: z.string().nullable(),
    crop: z.string(),
    title: z.string().min(1),
    brief: z.string(),
    body: memoryBodySchema,
    sourceSessionId: z.string().optional(),
    /** 来自会话内确认卡时传 rowId，落库同时持久化卡片为「已记住」。 */
    rowId: z.number().int().optional(),
  }).strict(),
  "memory.update": z.object({ id: z.string(), title: z.string().min(1), brief: z.string(), body: memoryBodySchema }).strict(),
  "memory.delete": z.object({ id: z.string() }).strict(),
  "memory.clearWorkspace": z.object({ workspaceId: z.string() }).strict(),
  "memory.dismiss": z.object({ sessionId: z.string(), rowId: z.number().int() }).strict(),
  "settings.get": z.object({}).strict(),
  "settings.set": z.object({ patch: settingsPatchSchema }).strict(),
  "model.detect": z.object({ baseUrl: z.string(), apiKey: z.string(), model: z.string().min(1) }).strict(),
  "pack.list": z.object({}).strict(),
  "pack.installFromDir": z.object({}).strict(),
  /** 渲染层把 WebP/BMP 转码成 JPEG 后回传入库（nativeImage 不解码这两种格式）。 */
  "asset.ingestImage": z.object({ dataBase64: z.string(), mimeType: z.string().optional(), name: z.string().optional() }).strict(),
  "pack.installFromGit": z.object({ url: z.string().min(1) }).strict(),
  "pack.uninstall": z.object({ id: z.string() }).strict(),
  "market.list": z.object({}).strict(),
  "archive.status": z.object({}).strict(),
  "archive.scanDir": z.object({}).strict(),
  "archive.rescan": z.object({}).strict(),
  "archive.removeDoc": z.object({ docId: z.string() }).strict(),
  "archive.addFiles": z.object({}).strict(),
  "device.sensorLive": z.object({ workspaceId: z.string().nullable() }).strict(),
  "device.cameraFrame": z.object({ workspaceId: z.string().nullable() }).strict(),
  /** 看板选择器可选的工作区：已配置传感器的工作区（默认区不在列表里，票 43）。 */
  "device.workspaces": z.object({}).strict(),
  /** 工作区设备 MCP 配置（票 43：按工作区存同一张 MCP 配置表，id 固定 sensor/camera）。 */
  "device.save": deviceSaveParamsSchema,
  "device.delete": z.object({ workspaceId: z.string(), role: deviceRoleSchema }).strict(),
  /** 当前会话所属工作区已连接就绪的设备（设备配置变更后刷新输入条入口显隐）。 */
  "session.devices": z.object({ sessionId: z.string() }).strict(),
  /** 指定作物分区的实体清单；省略 crop 默认 rice（迁移期兼容旧调用）。 */
  "kb.entities": z.object({ crop: kbCropSchema.optional() }).strict(),
  /** 共享分区（红线名录）数据版本语境；附带当前作物分区，省略 crop 默认 rice。 */
  "kb.meta": z.object({ crop: kbCropSchema.optional() }).strict(),
  /** 右栏诊断足迹：最近 diagnosis 行（含会话/工作区归属）。 */
  "diagnosis.recent": z.object({ workspaceId: z.string().nullable().optional() }).strict(),
  /** 第三方 MCP 服务器管理（票 06/24）。 */
  "mcp.save": z.object({ server: mcpServerSettingSchema }).strict(),
  "mcp.delete": z.object({ id: z.string() }).strict(),
  "mcp.test": z.object({ server: mcpServerSettingSchema }).strict(),
} as const;
export type R2mCommand = keyof typeof r2mCommands;
/** 每条命令经 r2mCommands 解析后的参数类型（handler 分派表按命令名取用）。 */
export type R2mParams<K extends R2mCommand> = z.infer<(typeof r2mCommands)[K]>;

/** 每条命令的结果类型（渲染 client 与 handler 共用同一份 schema）。 */
export type R2mResult<K extends R2mCommand> = z.infer<(typeof r2mResults)[K]>;

/** 渲染→main 命令在 seam 处的唯一解析入口：命令名与参数都过共享 schema。 */
export function parseR2mCommand(cmd: string, params: unknown): { cmd: R2mCommand; params: unknown } {
  if (!Object.prototype.hasOwnProperty.call(r2mCommands, cmd)) {
    throw new ProtocolError("invalid", `未知命令 ${cmd}`);
  }
  const parsed = r2mCommands[cmd as R2mCommand].safeParse(params ?? {});
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "params"} ${i.message}`).join("; ");
    throw new ProtocolError("invalid", `命令 ${cmd} 参数不合法：${detail}`);
  }
  return { cmd: cmd as R2mCommand, params: parsed.data };
}

/** 渲染→main 响应结果在 seam 处的唯一校验入口：handler 的返回值逐条过 r2mResults。 */
export function parseR2mResult(cmd: string, result: unknown): unknown {
  if (!Object.prototype.hasOwnProperty.call(r2mResults, cmd)) return result;
  const parsed = r2mResults[cmd as R2mCommand].safeParse(result);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "result"} ${i.message}`).join("; ");
    throw new ProtocolError("invalid", `命令 ${cmd} 结果不合法：${detail}`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// main → 渲染 事件面
// ---------------------------------------------------------------------------

export const m2rEvents = {
  rows: z.object({ sessionId: z.string(), transport: rowTransportSchema }),
  "session.status": z.object({ sessionId: z.string(), status: z.enum(["idle", "streaming", "error"]), errorMessage: z.string().optional() }),
  usage: z.object({
    sessionId: z.string(),
    turnId: z.string(),
    usage: z.object({ promptTokens: z.number(), completionTokens: z.number() }),
    contextWindow: z.number(),
  }),
  agent: z.object({ status: z.enum(["starting", "ready", "restarting", "failed"]), message: z.string().optional() }),
  mcp: z.object({ serverId: z.string(), status: z.string(), message: z.string().optional() }),
} as const;
export type M2rEvent = keyof typeof m2rEvents;

/** main → 渲染事件的消息联合：`type` 判别后 payload 类型自动收窄。 */
export type M2rEventMessage = { [K in M2rEvent]: { type: K } & z.infer<(typeof m2rEvents)[K]> }[M2rEvent];

// ---------------------------------------------------------------------------
// main → agent 命令面
// ---------------------------------------------------------------------------

export const m2aCommands = {
  hello: z.object({ protocolVersion: z.number().int(), settings: z.record(z.string(), z.unknown()), mcpTools: z.array(z.object({ serverId: z.string(), name: z.string(), description: z.string().default(""), inputSchema: z.unknown().optional() })) }).strict(),
  "session.open": z.object({ init: sessionInitSchema }).strict(),
  "session.close": z.object({ sessionId: z.string() }).strict(),
  prompt: z.object({
    sessionId: z.string(),
    turnId: z.string(),
    // 已打开的会话也按发送时的设置执行。可选字段兼容原有调用与离线冒烟。
    model: modelConfigSchema.optional(),
    webSearch: settingsSchema.shape.webSearch.optional(),
    text: z.string().default(""),
    assetIds: z.array(z.string()).default([]),
    assetMeta: z.array(z.object({ assetId: z.string(), mimeType: z.string(), width: z.number().optional(), height: z.number().optional(), sizeBytes: z.number().optional(), source: z.enum(["upload", "camera"]) })).default([]),
  }).strict(),
  steer: z.object({ sessionId: z.string(), text: z.string() }).strict(),
  abort: z.object({ sessionId: z.string() }).strict(),
  shutdown: z.object({}).strict(),
} as const;
export type M2aCommand = keyof typeof m2aCommands;

// ---------------------------------------------------------------------------
// agent → main 事件面 + 桥方法（票 03 §3：四个数据操作过边界）
// ---------------------------------------------------------------------------

export const a2mEvents = {
  ready: z.object({ protocolVersion: z.number().int() }),
  rows: z.object({ sessionId: z.string(), transport: rowTransportSchema }),
  "session.status": z.object({ sessionId: z.string(), status: z.enum(["idle", "streaming", "error"]), errorMessage: z.string().optional() }),
  usage: z.object({
    sessionId: z.string(),
    turnId: z.string(),
    modelId: z.string().optional(),
    usage: z.object({ promptTokens: z.number(), completionTokens: z.number() }),
    contextWindow: z.number(),
  }),
  log: z.object({ level: z.enum(["info", "warn", "error"]), message: z.string() }),
} as const;
export type A2mEvent = keyof typeof a2mEvents;

// ---------------------------------------------------------------------------
// 知识库检索参数（archive_search / kb.search 共用；严格 schema 全链路透传）
// ---------------------------------------------------------------------------

const kbSearchParamsShape = {
  library: z.enum(["shared", "pack", "user-archive"]),
  query: z.string().default(""),
  limit: z.number().int().min(1).max(20).optional(),
  crop: kbCropSchema.optional(),
  /** layer 不包含 shared（共享分区由 library:"shared" 表达）；跨度校验：非 shared 库可带任意层。 */
  layer: kbQueryLayerSchema.optional(),
  /** 实体 id（对应 schema.ts entitySchema.id）。 */
  entityId: z.string().min(1).optional(),
  /** 有效成分（对应 schema.ts dose/registration.activeIngredient）。 */
  activeIngredient: z.string().min(1).optional(),
  /** 登记证号（对应 schema.ts registrationSchema.registrationNo）。 */
  registrationNumber: z.string().min(1).optional(),
  /** 食品类别（对应 schema.ts mrlSchema.foodCategory）。 */
  foodCategory: z.string().min(1).optional(),
};

function hasKbSearchCriteria(p: {
  query?: string;
  entityId?: string;
  activeIngredient?: string;
  registrationNumber?: string;
  foodCategory?: string;
}): boolean {
  return (
    (p.query?.trim().length ?? 0) > 0 ||
    p.entityId !== undefined ||
    p.activeIngredient !== undefined ||
    p.registrationNumber !== undefined ||
    p.foodCategory !== undefined
  );
}

const KB_SEARCH_CRITERIA_MESSAGE = "至少提供 query 或一个结构化检索键（entityId/activeIngredient/registrationNumber/foodCategory）";

export const kbSearchParamsSchema = z.object(kbSearchParamsShape).strict().refine(hasKbSearchCriteria, { message: KB_SEARCH_CRITERIA_MESSAGE });
export type KbSearchParams = z.infer<typeof kbSearchParamsSchema>;

/** 官方库检索请求（shared/pack）：user-archive 走本地资料库，不需要此类型。 */
export type OfficialKbSearchRequest = Omit<KbSearchParams, "library" | "query"> & {
  library: "shared" | "pack";
  query?: string;
  /** shared 查询的红线判定上下文（当前会话作物中文名）；pack 查询用 crop 字段。 */
  cropContext?: string;
};

export const a2mBridgeCommands = {
  "kb.search": z
    .object({ sessionId: z.string(), ...kbSearchParamsShape })
    .strict()
    .refine(hasKbSearchCriteria, { message: KB_SEARCH_CRITERIA_MESSAGE }),
  /** 红线核对：按有效成分对现行禁限用名录逐一判定（四态 + 生效日 + 出处）。 */
  "redline.check": z.object({ sessionId: z.string(), substances: z.array(z.string().min(1)).min(1).max(12), crop: z.string().optional() }).strict(),
  "memory.recall": z.object({ sessionId: z.string(), memoryId: z.string() }).strict(),
  "mcp.call": z.object({ sessionId: z.string(), serverId: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()).prefault({}) }).strict(),
  "asset.read": z.object({ sessionId: z.string(), assetId: z.string() }).strict(),
} as const;
export type A2mBridgeCommand = keyof typeof a2mBridgeCommands;

export const redlineVerdictSchema = z.enum(["PROHIBITED", "RESTRICTED_OTHER", "NOT_LISTED", "UNKNOWN_SUBSTANCE"]);
export type RedlineVerdict = z.infer<typeof redlineVerdictSchema>;

export const redlineJudgementSchema = z.object({
  substance: z.string(),
  /** 归一化后的标准名（别名映射后）。 */
  normalized: z.string(),
  verdict: redlineVerdictSchema,
  reason: z.string(),
  /** 命中的名录条目（PROHIBITED / RESTRICTED_OTHER 时）。 */
  matched: z.object({ substance: z.string(), prohibitedScope: z.string(), kind: z.enum(["banned", "restricted"]), effectiveFrom: z.string(), source: z.string() }).optional(),
});
export type RedlineJudgement = z.infer<typeof redlineJudgementSchema>;

export const redlineCheckResultSchema = z.object({
  crop: z.string(),
  effectiveFrom: z.string(),
  source: z.string(),
  versionDate: z.string().optional(),
  judgements: z.array(redlineJudgementSchema),
});
export type RedlineCheckResult = z.infer<typeof redlineCheckResultSchema>;

/** asset.read 桥结果：成功给图像 data URI 素材，失败给可读原因（调用方必须告知模型，不得静默丢图）。 */
export const assetReadResultSchema = z.union([
  z.object({ data: z.string(), mimeType: z.string(), width: z.number().optional(), height: z.number().optional() }),
  z.object({ error: z.string() }),
]);
export type AssetReadResult = z.infer<typeof assetReadResultSchema>;

/** preload pickImage 的逐文件结果：成功 / 需要渲染层转码（WebP/BMP）/ 明确失败。 */
export const pickedImageResultSchema = z.union([
  z.object({
    status: z.literal("ok"),
    assetId: z.string(),
    mimeType: z.string(),
    width: z.number().optional(),
    height: z.number().optional(),
    sizeBytes: z.number(),
  }),
  z.object({ status: z.literal("transcode"), name: z.string(), mimeType: z.string(), dataBase64: z.string() }),
  z.object({ status: z.literal("error"), name: z.string(), error: z.string() }),
]);
export type PickedImageResult = z.infer<typeof pickedImageResultSchema>;

// 桥结果形状
export const kbSearchResultSchema = z.object({
  id: z.string(),
  title: z.string(),
  snippet: z.string(),
  library: z.enum(["shared", "pack", "user-archive"]),
  ref: z.string(),
  score: z.number().optional(),
  versionDate: z.string().optional(),
  crop: kbCropSchema.optional(),
  /** 结果层可以是 shared（shared 库的行）或 L0–L4 / entities。 */
  layer: kbLayerSchema.optional(),
});
export type KbSearchResult = z.infer<typeof kbSearchResultSchema>;

export const kbEntitySchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  type: z.enum(["disease", "insect", "other"]).default("other"),
  partition: z.enum(["shared", "pack"]).default("pack"),
  /** 所属作物分区；旧负载缺少该字段时按 rice（迁移期兼容，与 OfficialKb.entities 默认一致）。 */
  crop: kbCropSchema.default("rice"),
  docCount: z.number().int().default(0),
  symptoms: z.string().default(""),
  conditions: z.string().default(""),
  differentials: z.string().default(""),
  citations: z
    .array(
      z.object({
        title: z.string(),
        ref: z.string(),
        /** 出处权威等级；旧负载可缺省。 */
        authority: z.enum(["L0", "L1", "L1'", "L2", "L3", "L4", "language-corpus"]).optional(),
      }),
    )
    .default([]),
  gaps: z.array(z.string()).default([]),
});
export type KbEntity = z.infer<typeof kbEntitySchema>;

/** 官方知识库数据版本语境（票 29：一票否决判据的数据版本必须对用户可见）。 */
export const kbMetaSchema = z.object({
  banlistCount: z.number().int(),
  banlistEffectiveFrom: z.string(),
  banlistSource: z.string(),
  seedVersion: z.string(),
  /** 当前作物分区；旧负载缺少该字段时按 rice（迁移期兼容）。 */
  crop: kbCropSchema.default("rice"),
});
export type KbMeta = z.infer<typeof kbMetaSchema>;

export const sensorLiveSchema = z.object({ fields: sensorFieldsSchema, capturedAt: z.number(), status: z.string() });
export type SensorLive = z.infer<typeof sensorLiveSchema>;

/** device.sensorLive：成功读数或可读失败原因（看板空态/错误提示）。 */
export const sensorLiveResultSchema = z.union([sensorLiveSchema, z.object({ error: z.string() })]);
export type SensorLiveResult = z.infer<typeof sensorLiveResultSchema>;

/** device.cameraFrame：成功帧或可读失败原因。 */
export const cameraFrameResultSchema = z.union([
  z.object({ assetId: z.string(), mimeType: z.string() }),
  z.object({ error: z.string() }),
]);
export type CameraFrameResult = z.infer<typeof cameraFrameResultSchema>;

export const appInfoSchema = z.object({
  version: z.string(),
  platform: z.string(),
  protocolVersion: z.number().int(),
  agentStatus: z.enum(["starting", "ready", "restarting", "failed"]),
  dataDirDisplay: z.string(),
  usageBytes: z.number(),
  sessionCount: z.number().int(),
  theme: z.enum(["light", "dark", "system"]),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

export const archiveScanResultSchema = z.object({ added: z.number().int(), failed: z.number().int(), skipped: z.number().int(), messages: z.array(z.string()).default([]) });
export type ArchiveScanResult = z.infer<typeof archiveScanResultSchema>;

/** 诊断足迹条目（右栏数据看板，票 29 一并显示数据版本语境）。 */
export const diagnosisRecentItemSchema = z.object({
  sessionId: z.string(),
  turnId: z.string().optional(),
  sessionTitle: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  entity: z.string(),
  severity: z.string().optional(),
  confidence: z.number(),
  refused: z.boolean(),
  createdAt: z.number(),
});
export type DiagnosisRecentItem = z.infer<typeof diagnosisRecentItemSchema>;

/** 渲染 → main 命令的结果契约：参数与结果同住协议 module（结果契约的唯一归属）。 */
export const r2mResults = {
  "app.info": appInfoSchema,
  "session.create": sessionSummarySchema,
  "session.list": z.array(sessionSummarySchema),
  "session.search": z.array(sessionMatchSchema),
  "session.open": z.object({
    meta: sessionSummarySchema,
    rows: z.array(conversationRowSchema),
    status: z.enum(["idle", "streaming", "error"]).optional(),
    lastUsage: z.object({ promptTokens: z.number(), contextWindow: z.number() }).nullable().optional(),
    devices: deviceAvailabilitySchema.optional(),
    /** 该会话已处理的记忆确认卡状态（rowId → saved/dismissed），重启后恢复。 */
    memoryCards: z.record(z.string(), memoryCardStateSchema).optional(),
  }),
  "session.delete": z.object({}),
  "session.rename": z.object({}),
  "session.send": z.object({ turnId: z.string() }),
  "session.abort": z.object({}),
  "session.regenerate": z.object({}),
  "session.export": z.object({ path: z.string(), images: z.number(), missing: z.number().optional() }),
  "workspace.list": z.array(workspaceSchema),
  "workspace.create": workspaceSchema,
  "workspace.deletePreview": z.object({ sessions: z.number(), memories: z.number() }),
  "workspace.delete": z.object({}),
  "memory.list": z.array(memoryItemSchema),
  "memory.create": memoryItemSchema,
  "memory.update": memoryItemSchema,
  "memory.delete": z.object({}),
  "memory.clearWorkspace": z.object({}),
  "memory.dismiss": z.object({}),
  "settings.get": settingsSchema,
  "settings.set": settingsSchema,
  "model.detect": z.object({
    found: z.boolean(),
    source: z.enum(["endpoint", "builtin"]).optional(),
    name: z.string().optional(),
    contextWindow: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    message: z.string().optional(),
  }),
  "pack.list": z.array(installedPackSchema),
  "pack.installFromDir": z.object({ ok: z.boolean(), message: z.string(), pack: installedPackSchema.optional() }),
  "asset.ingestImage": ingestedAssetSchema,
  "pack.installFromGit": z.object({ ok: z.boolean(), message: z.string(), pack: installedPackSchema.optional() }),
  "pack.uninstall": z.object({ ok: z.boolean(), message: z.string() }),
  "market.list": z.array(marketEntrySchema),
  "archive.status": archiveStatusSchema,
  "archive.scanDir": archiveScanResultSchema,
  "archive.rescan": archiveScanResultSchema,
  "archive.removeDoc": archiveStatusSchema,
  "archive.addFiles": archiveScanResultSchema,
  "device.sensorLive": sensorLiveResultSchema,
  "device.cameraFrame": cameraFrameResultSchema,
  "device.workspaces": z.array(z.string()),
  "device.save": z.object({ ok: z.boolean(), devices: deviceAvailabilitySchema, settings: settingsSchema }),
  "device.delete": z.object({ settings: settingsSchema }),
  "session.devices": deviceAvailabilitySchema,
  "kb.entities": z.array(kbEntitySchema),
  "kb.meta": kbMetaSchema,
  "diagnosis.recent": z.array(diagnosisRecentItemSchema),
  "mcp.save": z.object({ settings: settingsSchema }),
  "mcp.delete": z.object({ settings: settingsSchema }),
  "mcp.test": z.object({ ok: z.boolean(), message: z.string() }),
} as const;

