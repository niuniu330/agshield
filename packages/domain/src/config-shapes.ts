/**
 * MCP / 设备配置形状的唯一归属（协议 schemas 的深 module）：
 * - 通用 MCP 服务器表单草稿（半结构化输入）↔ McpServerSetting 的互转；
 * - 设备配置写入入参（{ workspaceId, role, transport, command?, url? }）→ device.save 参数。
 *
 * 这些形状散落会漂移：表单解析 env/headers/args 的规则、设备默认值、表单回填的分隔符。
 * 全部收在这里（并在 protocol.test 里测形状与往返），renderer 只做展示。
 */
import { z } from "zod";
import { deviceRoleSchema, mcpServerSettingSchema, type DeviceRole, type DeviceSaveParams, type McpServerSetting } from "./protocol.js";

// ---------------------------------------------------------------------------
// 通用 MCP 服务器表单草稿
// ---------------------------------------------------------------------------

/** 表单草稿（UI 文本字段）；id 为 null 表示新建。 */
export const mcpFormDraftSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  transport: z.enum(["stdio", "http"]),
  /** 空格分隔。 */
  args: z.string(),
  /** "KEY=VALUE; KEY2=VALUE2" 文本。 */
  env: z.string(),
  /** "Key: Value; Key2: Value2" 文本（仅保留 authorization）。 */
  cred: z.string(),
  command: z.string(),
  url: z.string(),
  timeoutMs: z.number().int().min(1000).max(120000),
  exposure: z.enum(["direct", "hidden"]),
  enabled: z.boolean(),
});
export type McpFormDraft = z.infer<typeof mcpFormDraftSchema>;

/** 通用 MCP 服务器新建草稿。 */
export function emptyMcpFormDraft(): McpFormDraft {
  return {
    id: null,
    name: "",
    transport: "stdio",
    command: "",
    args: "",
    env: "",
    url: "",
    cred: "",
    timeoutMs: 30000,
    exposure: "direct",
    enabled: true,
  };
}

/** 已保存的通用 MCP 服务器 → 表单草稿（供编辑回填）。 */
export function settingToMcpForm(s: McpServerSetting): McpFormDraft {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command ?? "",
    args: s.args.join(" "),
    env: Object.entries(s.env)
      .map(([k, v]) => `${k}=${v}`)
      .join("; "),
    url: s.url ?? "",
    cred: Object.entries(s.headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; "),
    timeoutMs: s.timeoutMs,
    exposure: s.exposure,
    enabled: s.enabled,
  };
}

/** 解析 "K=V; K2=V2" 文本（丢弃无等号片段，键值 trim）。 */
export function parseKeyValuePairs(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(";")) {
    const item = raw.trim();
    const at = item.indexOf(sep);
    if (at < 0) continue;
    const key = item.slice(0, at).trim();
    if (!key) continue;
    out[key] = item.slice(at + 1).trim();
  }
  return out;
}

/** 表单草稿 → 服务器设置；id 为空时生成 u_<base36 时间戳>，名称空时用「未命名服务器」。 */
export function mcpFormToSetting(f: McpFormDraft): McpServerSetting {
  return mcpServerSettingSchema.parse({
    id: f.id ?? `u_${Date.now().toString(36)}`,
    name: f.name.trim() || "未命名服务器",
    kind: "generic",
    workspaceId: null,
    transport: f.transport,
    command: f.transport === "stdio" ? f.command.trim() || undefined : undefined,
    args: f.transport === "stdio" && f.args.trim() ? f.args.trim().split(/\s+/) : [],
    env: f.transport === "stdio" ? parseKeyValuePairs(f.env, "=") : {},
    url: f.transport === "http" ? f.url.trim() || undefined : undefined,
    headers:
      f.transport === "http"
        ? Object.fromEntries(
            Object.entries(parseKeyValuePairs(f.cred, ":")).filter(([k]) => k.toLowerCase() === "authorization"),
          )
        : {},
    timeoutMs: f.timeoutMs,
    exposure: f.exposure,
    enabled: f.enabled,
  }) as McpServerSetting;
}

// ---------------------------------------------------------------------------
// 设备配置写入
// ---------------------------------------------------------------------------

/** 设备配置写入入参（按角色——设备 id 固定 sensor/camera；transport 由组件换算后传入）。 */
export const deviceConfigInputSchema = z
  .object({
    workspaceId: z.string().min(1),
    role: deviceRoleSchema,
    transport: z.enum(["stdio", "http"]),
    command: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();
export type DeviceConfigInput = z.infer<typeof deviceConfigInputSchema>;

/**
 * 设备配置写入入参 → device.save 参数：
 * - transport 为 stdio 时只带 command，为 http 时只带 url；
 * - 默认值（args/env/headers/timeoutMs=15000/enabled）与协议 schema 对齐。
 */
export function deviceSaveParams(input: DeviceConfigInput) {
  return {
    workspaceId: input.workspaceId,
    role: input.role,
    transport: input.transport,
    command: input.transport === "stdio" ? input.command?.trim() || undefined : undefined,
    args: [],
    env: {},
    url: input.transport === "http" ? input.url?.trim() || undefined : undefined,
    headers: {},
    timeoutMs: 15000,
    enabled: true,
  };
}

/** 设备配置的展示名（协议里的 name 字段由角色决定）。 */
export function deviceName(role: DeviceRole): string {
  return role === "sensor" ? "传感器 MCP" : "摄像头 MCP";
}

/** device.save 参数 → MCP 配置行（设备 id 固定 sensor/camera；transport 决定保留 command 还是 url）。 */
export function deviceServerSetting(p: DeviceSaveParams): McpServerSetting {
  return mcpServerSettingSchema.parse({
    id: p.role,
    name: deviceName(p.role),
    kind: "device",
    workspaceId: p.workspaceId,
    transport: p.transport,
    command: p.transport === "stdio" ? p.command?.trim() || undefined : undefined,
    args: p.args,
    env: p.env,
    url: p.transport === "http" ? p.url?.trim() : undefined,
    headers: p.headers,
    timeoutMs: p.timeoutMs,
    exposure: "direct",
    enabled: p.enabled,
  }) as McpServerSetting;
}

/** 已有设备配置 → device.save 参数（启停切换用；保留 args/env/headers/timeoutMs）。 */
export function deviceSaveParamsFromSetting(s: McpServerSetting, enabled = s.enabled): DeviceSaveParams {
  if (!s.workspaceId || (s.id !== "sensor" && s.id !== "camera")) {
    throw new Error("设备配置缺少工作区或角色");
  }
  return {
    workspaceId: s.workspaceId,
    role: s.id,
    transport: s.transport,
    command: s.transport === "stdio" ? s.command?.trim() || undefined : undefined,
    args: s.args,
    env: s.env,
    url: s.transport === "http" ? s.url?.trim() || undefined : undefined,
    headers: s.headers,
    timeoutMs: s.timeoutMs,
    enabled,
  };
}
