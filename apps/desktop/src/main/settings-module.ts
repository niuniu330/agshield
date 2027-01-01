/**
 * 设置 module（main）：当前 SettingsDoc 的唯一持有者与唯一写入入口。
 * - update(patch)：应用 patch → 落盘（失败保持原文档）→ 同步派生子系统；
 * - 副作用收口：MCP 通用服务器增删改、设备配置同步/重连、已打开会话重开（记忆开关、情境日期、设备变更）；
 * - handlers 只调用 update()，不再各自编排 persist + sync + refresh。
 */
import { patchSettings, type DeviceRole, type McpServerSetting, type SettingsDoc, type SettingsPatch } from "@agri/domain";
import type { AgentHost } from "./agent-host.js";
import type { McpHost } from "./mcp-host.js";
import { saveSettings } from "./settings.js";

export interface SettingsModuleDeps {
  file: string;
  initial: SettingsDoc;
  mcp: Pick<McpHost, "syncDevices" | "resetDevice" | "ensureWorkspaceDevices" | "upsertGeneric" | "remove">;
  /** index.ts 中 agentHost 在 settings module 之后构造，按需取用。 */
  agentHost?: () => Pick<AgentHost, "refreshOpenSessions" | "refreshWorkspaceSessions"> | null;
}

export interface SettingsModule {
  get(): SettingsDoc;
  /** 应用 patch：先落盘（失败则保持原文档），再同步 MCP 连接 / 设备 / 已打开会话。 */
  update(patch: SettingsPatch): Promise<SettingsDoc>;
  /** 写入/替换某工作区某角色的设备配置行（同工作区同角色只保留一行）。 */
  saveDeviceRow(server: McpServerSetting): Promise<SettingsDoc>;
  /** 删除某工作区某角色的设备配置行。 */
  removeDeviceRow(workspaceId: string, role: DeviceRole): Promise<SettingsDoc>;
  /** 删除某工作区的全部设备配置行（工作区删除连带清理）。 */
  removeWorkspaceDeviceRows(workspaceId: string): Promise<SettingsDoc>;
  /** 写入/替换第三方通用 MCP 行（按 id 唯一）。 */
  saveGenericRow(server: McpServerSetting): Promise<SettingsDoc>;
  /** 删除第三方通用 MCP 行。 */
  removeGenericRow(id: string): Promise<SettingsDoc>;
}

function serverKey(s: McpServerSetting): string {
  return `${s.kind}:${s.workspaceId ?? ""}:${s.id}`;
}

function isDeviceRole(id: string): id is DeviceRole {
  return id === "sensor" || id === "camera";
}

export function createSettingsModule(deps: SettingsModuleDeps): SettingsModule {
  const { file, mcp } = deps;
  let current = deps.initial;

  const reconcile = async (prev: SettingsDoc, next: SettingsDoc): Promise<void> => {
    const prevServers = new Map(prev.mcpServers.map((s) => [serverKey(s), s]));
    const nextServers = new Map(next.mcpServers.map((s) => [serverKey(s), s]));

    if (JSON.stringify(prev.mcpServers) !== JSON.stringify(next.mcpServers)) {
      // 第三方通用 MCP：删除/停用 → 断开；新增/启用/配置变化 → 重连
      for (const [key, p] of prevServers) {
        if (p.kind !== "generic") continue;
        const n = nextServers.get(key);
        if (!n || !n.enabled) mcp.remove(p.id);
      }
      for (const [key, n] of nextServers) {
        if (n.kind !== "generic" || !n.enabled) continue;
        const p = prevServers.get(key);
        if (!p || !p.enabled || JSON.stringify(p) !== JSON.stringify(n)) mcp.upsertGeneric(n);
      }

      // 设备 MCP：syncDevices 负责关闭被删 / 停用 / 改配置的连接
      mcp.syncDevices(next.mcpServers);

      // 受影响的设备工作区：配置增删改 / 启停变化 → 重连该角色并按需重开会话
      const affected = new Map<string, Set<DeviceRole>>();
      const mark = (s: McpServerSetting | undefined): void => {
        if (!s || s.kind !== "device" || !s.workspaceId || !isDeviceRole(s.id)) return;
        const roles = affected.get(s.workspaceId) ?? new Set<DeviceRole>();
        roles.add(s.id);
        affected.set(s.workspaceId, roles);
      };
      for (const [key, p] of prevServers) {
        if (p.kind !== "device") continue;
        const n = nextServers.get(key);
        if (!n || JSON.stringify(p) !== JSON.stringify(n)) mark(p);
      }
      for (const [key, n] of nextServers) {
        if (n.kind !== "device") continue;
        const p = prevServers.get(key);
        if (!p || JSON.stringify(p) !== JSON.stringify(n)) mark(n);
      }
      for (const [workspaceId, roles] of affected) {
        let reconnect = false;
        for (const role of roles) {
          const nextServer = next.mcpServers.find((s) => s.kind === "device" && s.workspaceId === workspaceId && s.id === role);
          if (nextServer?.enabled) {
            mcp.resetDevice(workspaceId, role);
            reconnect = true;
          }
        }
        if (reconnect) await mcp.ensureWorkspaceDevices(workspaceId).catch(() => undefined);
        await deps.agentHost?.()?.refreshWorkspaceSessions(workspaceId).catch(() => undefined);
      }
    }

    // 记忆开关 / 情境日期写进 SessionInit（注入清单、工具面、提示词日期）：变化后重开空闲会话
    if (prev.memoryEnabled !== next.memoryEnabled || prev.simulatedToday !== next.simulatedToday) {
      await deps.agentHost?.()?.refreshOpenSessions().catch(() => undefined);
    }
  };

  const replaceRows = async (filter: (s: McpServerSetting) => boolean, rows: McpServerSetting[] = []): Promise<SettingsDoc> => {
    const kept = current.mcpServers.filter((s) => !filter(s));
    const prev = current;
    const next = patchSettings(prev, { mcpServers: [...kept, ...rows] });
    saveSettings(file, next);
    current = next;
    await reconcile(prev, next);
    return next;
  };

  return {
    get: () => current,
    async update(patch) {
      const prev = current;
      const next = patchSettings(prev, patch);
      saveSettings(file, next);
      current = next;
      await reconcile(prev, next);
      return next;
    },
    saveDeviceRow(server) {
      return replaceRows(
        (s) => s.kind === "device" && s.workspaceId === server.workspaceId && s.id === server.id,
        [server],
      );
    },
    removeDeviceRow(workspaceId, role) {
      return replaceRows((s) => s.kind === "device" && s.workspaceId === workspaceId && s.id === role);
    },
    removeWorkspaceDeviceRows(workspaceId) {
      return replaceRows((s) => s.kind === "device" && s.workspaceId === workspaceId);
    },
    saveGenericRow(server) {
      return replaceRows((s) => s.id === server.id, [server]);
    },
    removeGenericRow(id) {
      return replaceRows((s) => s.id === id);
    },
  };
}
