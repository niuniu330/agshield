/**
 * 会话装配（SessionInit）：把存储事实（SessionStore）与运行时依赖（设置 / MCP / 时钟）拼成 agent 的 session.open 载荷。
 * 存储不读设置、不连 MCP、不取时钟；装配逻辑独立成纯函数，可用假 MCP 与固定日期直接测。
 */
import { effectiveNow, resolveModelConfig, type SessionInit, type SettingsDoc } from "@agri/domain";
import type { McpHost } from "./mcp-host.js";
import { toPackInfo } from "./packs.js";
import type { SessionStore } from "./session-store.js";

export interface SessionInitDeps {
  store: Pick<SessionStore, "sessionRecord" | "workspaceGet" | "memoryBriefs" | "rows">;
  mcp: Pick<McpHost, "workspaceDevices" | "toolDeclarations">;
  getSettings(): SettingsDoc;
  now(): Date;
}

const FALLBACK_MODEL = { baseUrl: "", apiKey: "", model: "", contextWindow: 131072, maxOutputTokens: 8192 };

export function buildSessionInit(deps: SessionInitDeps, sessionId: string): SessionInit {
  const rec = deps.store.sessionRecord(sessionId);
  if (!rec) throw new Error("会话不存在");
  if (!rec.cropPack) throw new Error("作物技能包不存在（可能已被卸载）");

  const settings = deps.getSettings();
  // 注入集 = 当前工作区 × 当前会话作物（ADR-0021）；默认区没有记忆；本会话保存的记忆不回灌本会话
  const memories =
    settings.memoryEnabled && rec.workspaceId ? deps.store.memoryBriefs(rec.workspaceId, rec.cropPack.crop, sessionId) : [];

  return {
    sessionId,
    workspace: rec.workspaceId ? deps.store.workspaceGet(rec.workspaceId) : null,
    cropPack: toPackInfo(rec.cropPack),
    model: resolveModelConfig(settings) ?? FALLBACK_MODEL,
    memories,
    // 设备工具按会话所属工作区的设备配置注册（票 43）：没配/连接失败 → 不注册，默认区恒为 false
    devices: deps.mcp.workspaceDevices(rec.workspaceId),
    mcpTools: deps.mcp.toolDeclarations(),
    settings: {
      webSearchEnabled: settings.webSearch.enabled,
      memoryEnabled: settings.memoryEnabled,
      today: effectiveNow(settings, deps.now()).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" }),
    },
    history: deps.store.rows(sessionId),
  };
}
