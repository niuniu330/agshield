/**
 * MCP 宿主（票 03/06/24/43）：连接永远住 main；摄像头快照存为资产，工具声明下发给 agent。
 *
 * 两类服务器：
 * - 通用 MCP（第三方）：全局 `settings.mcpServers`（kind=generic），启用了就连接并下发工具。
 * - 设备 MCP（传感器 / 摄像头，票 43）：配置按工作区（哪块田）挂在 `settings.mcpServers`（kind=device, workspaceId）；
 *   新建工作区默认空；应用自带的两个虚拟进程只是设备页里可选的配置项（stdio 命令留空 = 用虚拟进程）。
 *   不随应用全局启动，按当前会话/看板所选工作区的设备配置懒加载并缓存连接。
 */
import {
  createMcpClient,
  type McpCallResult,
  type McpClient,
  type McpContentPart,
  type McpToolDeclaration,
  type McpServerConfig,
} from "@agri/harness";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import * as assets from "./assets.js";
import type { AppDirs } from "./paths.js";
import {
  deviceClientKey,
  sensorFieldsSchema,
  type CameraFrameResult,
  type DeviceAvailability,
  type DeviceRole,
  type McpServerSetting,
  type SensorLiveResult,
} from "@agri/domain";

export interface McpToolEntry {
  serverId: string;
  name: string;
  description: string;
  inputSchema?: unknown;
}

export interface McpStatusEvent {
  serverId: string;
  status: string;
  message?: string;
}

/** 设备角色显示名（日志 / UI 用）。 */
export const DEVICE_ROLE_LABEL: Record<DeviceRole, string> = { sensor: "传感器", camera: "摄像头" };

/** 设置结构 → harness 传输配置。 */
export function settingToMcpConfig(s: McpServerSetting): McpServerConfig {
  if (s.transport === "http") {
    return { transport: "http", url: s.url ?? "", headers: s.headers };
  }
  return { transport: "stdio", command: s.command ?? "", args: s.args, env: s.env };
}

type Clients = {
  /** 第三方通用 MCP（键 = settings.mcpServers[].id）。 */
  generic: Map<string, McpClient>;
  /** 设备 MCP（键 = deviceClientKey(workspaceId, role)）。 */
  devices: Map<string, McpClient>;
  exposure: Map<string, "direct" | "hidden">;
};

export class McpHost {
  private clients: Clients = { generic: new Map(), devices: new Map(), exposure: new Map() };
  private onStatus: (s: McpStatusEvent) => void;
  private dirs: AppDirs;
  /** 当前设备配置（按工作区查询）；session-store/handlers 通过 getSettings 提供最新值。 */
  private deviceConfigs: McpServerSetting[] = [];
  /**
   * 连接中的 Promise 缓存：同一设备被看板轮询与多个会话同时使用时只起一个进程。
   */
  private connecting = new Map<string, Promise<void>>();
  /** 因工作区删除/配置变更而主动关闭的设备键，禁止懒加载重连。 */
  private revoked = new Set<string>();

  constructor(dirs: AppDirs, onStatus: (s: McpStatusEvent) => void) {
    this.dirs = dirs;
    this.onStatus = onStatus;
  }

  /** 启动通用 MCP（第三方）并记下当前设备配置；设备不在启动时连接（按需懒加载，票 43）。 */
  async start(custom: McpServerSetting[] = []): Promise<void> {
    this.ensureFrame();
    this.deviceConfigs = custom.filter((s) => s.kind === "device");
    for (const c of custom) {
      if (c.kind === "generic" && c.enabled) this.upsertGeneric(c);
    }
  }

  /** 设置保存后同步设备配置：关掉已删除/停用的设备连接，新增的留待按需连接。 */
  syncDevices(configs: McpServerSetting[]): void {
    const next = configs.filter((s) => s.kind === "device");
    const nextKeys = new Set(next.map((s) => deviceClientKey(s.workspaceId ?? "", s.id as DeviceRole)));
    // 重新添加/重新启用的设备解除封禁（否则删除后再配置将永远不连接）
    for (const s of next) {
      if (s.enabled) this.revoked.delete(deviceClientKey(s.workspaceId ?? "", s.id as DeviceRole));
    }
    // 关闭不再存在的设备连接（删除工作区 / 删除配置）
    for (const [key, client] of this.clients.devices) {
      if (!nextKeys.has(key)) {
        void client.close();
        this.clients.devices.delete(key);
        this.revoked.add(key);
        this.onStatus({ serverId: key, status: "closed" });
      }
    }
    // 配置内容变更（命令/传输/停用）→ 断开旧连接，下次按需重连
    for (const s of next) {
      const key = deviceClientKey(s.workspaceId ?? "", s.id as DeviceRole);
      const existing = this.clients.devices.get(key);
      const prev = this.deviceConfigs.find((x) => deviceClientKey(x.workspaceId ?? "", x.id as DeviceRole) === key);
      if (existing && (!s.enabled || JSON.stringify(prev) !== JSON.stringify(s))) {
        void existing.close();
        this.clients.devices.delete(key);
        if (!s.enabled) this.revoked.add(key);
        else this.revoked.delete(key);
        this.onStatus({ serverId: key, status: s.enabled ? "connecting" : "closed" });
      }
    }
    this.deviceConfigs = next;
  }

  /** 设备配置（按工作区 + 角色）。 */
  deviceConfig(workspaceId: string, role: DeviceRole): McpServerSetting | undefined {
    return this.deviceConfigs.find((s) => s.kind === "device" && s.workspaceId === workspaceId && s.id === role);
  }

  /** 设备传输配置：stdio 且未写 command → 应用自带虚拟进程（票 24 出厂虚拟进程仍是可选项）。 */
  private deviceTransport(s: McpServerSetting): McpServerConfig {
    if (s.transport === "http") {
      return { transport: "http", url: s.url ?? "", headers: s.headers };
    }
    if (s.command && s.command.trim()) {
      return { transport: "stdio", command: s.command.trim(), args: s.args, env: s.env };
    }
    const role = s.id as DeviceRole;
    const runNode = (script: string, extraEnv: Record<string, string> = {}) => ({
      transport: "stdio" as const,
      command: process.execPath,
      args: [path.join(this.dirs.appAssets, "mcp", script)],
      env: { ELECTRON_RUN_AS_NODE: "1", ...extraEnv },
    });
    if (role === "sensor") return runNode("virtual-sensor.mjs");
    return runNode("virtual-camera.mjs", { AGRI_CAMERA_FRAME: this.dirs.frame });
  }

  /**
   * 按工作区触发设备懒加载（票 43）：配置存在且已启用才连接；重复调用共享同一连接 Promise。
   * 返回该工作区可用设备（配了且连接成功才算 true；没配/连接失败 → false，不注册工具、不进提示词）。
   */
  async ensureWorkspaceDevices(workspaceId: string | null, opts: { waitMs?: number } = {}): Promise<DeviceAvailability> {
    if (!workspaceId) return { sensor: false, camera: false };
    const roles: DeviceRole[] = ["sensor", "camera"];
    const all = Promise.all(roles.map((role) => this.ensureDevice(workspaceId, role)));
    // 打开会话不能被慢/坏设备的握手长时间阻塞：等一小会儿，超时按"未连接成功"处理（不注册工具）
    const waitMs = opts.waitMs ?? 0;
    if (waitMs > 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, waitMs);
      try {
        await Promise.race([all, promise]);
      } finally {
        clearTimeout(timer);
      }
    } else {
      await all;
    }
    return {
      sensor: this.isDeviceReady(workspaceId, "sensor"),
      camera: this.isDeviceReady(workspaceId, "camera"),
    };
  }

  /** 显式重试：回收已有连接（含失败态），下次 ensure 按最新配置重新连接。 */
  resetDevice(workspaceId: string, role: DeviceRole): void {
    const key = deviceClientKey(workspaceId, role);
    const existing = this.clients.devices.get(key);
    if (existing) {
      void existing.close();
      this.clients.devices.delete(key);
    }
    this.revoked.delete(key);
    this.connecting.delete(key);
  }

  /** 某工作区当前已连接就绪的设备（不触发连接）。 */
  workspaceDevices(workspaceId: string | null): DeviceAvailability {
    if (!workspaceId) return { sensor: false, camera: false };
    return { sensor: this.isDeviceReady(workspaceId, "sensor"), camera: this.isDeviceReady(workspaceId, "camera") };
  }

  private isDeviceReady(workspaceId: string, role: DeviceRole): boolean {
    const s = this.deviceConfig(workspaceId, role);
    if (!s || !s.enabled) return false;
    return this.clients.devices.get(deviceClientKey(workspaceId, role))?.status() === "ready";
  }

  /** 连接单个工作区设备（幂等：已就绪直接返回；连接中复用 Promise）。 */
  private ensureDevice(workspaceId: string, role: DeviceRole): Promise<void> {
    const key = deviceClientKey(workspaceId, role);
    const s = this.deviceConfig(workspaceId, role);
    if (!s || !s.enabled || this.revoked.has(key)) return Promise.resolve();
    const existing = this.clients.devices.get(key);
    if (existing && existing.status() === "ready") return Promise.resolve();
    if (existing && existing.status() === "connecting") {
      return this.connecting.get(key) ?? Promise.resolve();
    }
    const inflight = this.connecting.get(key);
    if (inflight) return inflight;
    // 已失败（error）不随看板轮询反复重连：只在显式重试/保存配置时重置后重连
    if (existing && existing.status() === "error") return Promise.resolve();
    // 旧的失败/已关闭连接不复用：先回收再按最新配置新建，避免残留子进程与状态
    if (existing) {
      void existing.close();
      this.clients.devices.delete(key);
    }
    const client = createMcpClient(key, this.deviceTransport(s), { requestTimeoutMs: s.timeoutMs });
    this.clients.devices.set(key, client);
    const p = client
      .connect()
      .then(() => {
        this.onStatus({ serverId: key, status: "ready" });
      })
      .catch((err: unknown) => {
        this.onStatus({
          serverId: key,
          status: "error",
          message: `${err instanceof Error ? err.message : String(err)}${client.lastError() ? ` | ${client.lastError()}` : ""}`,
        });
      })
      .finally(() => {
        this.connecting.delete(key);
      });
    this.connecting.set(key, p);
    return p;
  }

  private watchGeneric(id: string, client: McpClient): void {
    client
      .connect()
      .then(() => this.onStatus({ serverId: id, status: "ready" }))
      .catch((err: unknown) =>
        this.onStatus({
          serverId: id,
          status: "error",
          message: `${err instanceof Error ? err.message : String(err)}${client.lastError() ? ` | ${client.lastError()}` : ""}`,
        }),
      );
  }

  /** 新增 / 更新第三方通用服务器（存在则断开重连）。 */
  upsertGeneric(s: McpServerSetting): void {
    const old = this.clients.generic.get(s.id);
    if (old) {
      void old.close();
      this.clients.generic.delete(s.id);
    }
    this.clients.exposure.set(s.id, s.exposure);
    const client = createMcpClient(s.id, settingToMcpConfig(s), { requestTimeoutMs: s.timeoutMs });
    this.clients.generic.set(s.id, client);
    this.watchGeneric(s.id, client);
  }

  /** 删除/停用第三方通用服务器。 */
  remove(id: string): void {
    const client = this.clients.generic.get(id);
    if (client) {
      void client.close();
      this.clients.generic.delete(id);
      this.clients.exposure.delete(id);
      this.onStatus({ serverId: id, status: "closed" });
    }
  }

  /** 当前各 server 状态（渲染层连接后全量同步用）。 */
  statusList(): McpStatusEvent[] {
    const out: McpStatusEvent[] = [];
    for (const [serverId, client] of this.clients.generic) {
      out.push({ serverId, status: client.status(), message: client.lastError() });
    }
    for (const [serverId, client] of this.clients.devices) {
      out.push({ serverId, status: client.status(), message: client.lastError() });
    }
    return out;
  }

  /**
   * 下发给 agent 的工具声明（票 06/43）：
   * - 通用 MCP：direct 注入、hidden 不下发；
   * - 设备 MCP：固定 serverId `sensor` / `camera`（与 domain 工具约定一致），只取当前会话所属工作区的设备。
   */
  toolDeclarations(): McpToolEntry[] {
    const out: McpToolEntry[] = [];
    for (const [serverId, client] of this.clients.generic) {
      if (client.status() !== "ready") continue;
      if (this.clients.exposure.get(serverId) === "hidden") continue;
      for (const t of client.tools() as McpToolDeclaration[]) {
        out.push({ serverId, name: t.name, description: t.description, inputSchema: t.inputSchema });
      }
    }
    // 设备工具（get_sensor_data / get_camera_snapshot）由 domain 固定封装消费，不下发设备 MCP 原生工具名；
    // 是否注册由 sessionInit.devices 控制（票 43）
    return out;
  }

  /**
   * agent 的 mcp.call 桥实现（摄像头帧 → 资产放 structuredContent）。
   * 设备工具固定 serverId = sensor / camera，按调用方传入的工作区解析配置（票 43）。
   */
  async call(
    serverId: string,
    tool: string,
    args: Record<string, unknown>,
    opts: { workspaceId?: string | null } = {},
  ): Promise<{ content: McpContentPart[]; isError: boolean; structuredContent?: unknown }> {
    if (serverId === "sensor" || serverId === "camera") {
      const role = serverId as DeviceRole;
      const workspaceId = opts.workspaceId ?? null;
      if (!workspaceId) return { content: [{ type: "text", text: "本会话不属于任何工作区（默认区），没有设备配置" }], isError: true };
      const s = this.deviceConfig(workspaceId, role);
      if (!s || !s.enabled) return { content: [{ type: "text", text: `${DEVICE_ROLE_LABEL[role]} MCP 未配置（所属工作区未启用设备）` }], isError: true };
      await this.ensureDevice(workspaceId, role);
      const key = deviceClientKey(workspaceId, role);
      const client = this.clients.devices.get(key);
      if (!client || client.status() !== "ready") {
        return { content: [{ type: "text", text: `${DEVICE_ROLE_LABEL[role]} MCP 未就绪（${client?.status() ?? "connecting"}）` }], isError: true };
      }
      const result = await client.call(tool, args);
      if (role === "camera" && tool === "get_current_frame" && !result.isError) {
        return this.enhanceCameraFrame(result);
      }
      return result;
    }
    const client = this.clients.generic.get(serverId);
    if (!client) return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 不存在` }], isError: true };
    if (client.status() !== "ready") {
      return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 未就绪（${client.status()}）` }], isError: true };
    }
    return client.call(tool, args);
  }

  private enhanceCameraFrame(result: McpCallResult): {
    content: McpContentPart[];
    isError: boolean;
    structuredContent?: unknown;
  } {
    const img = result.content.find((c) => c.type === "image" && c.data);
    if (!img?.data) return result;
    const bytes = Buffer.from(img.data, "base64");
    const stored = assets.storeAsset(bytes, img.mimeType ?? "image/jpeg", "camera");
    return {
      content: [{ type: "text", text: "已抓取摄像头帧" }],
      isError: false,
      structuredContent: { assetId: stored.id, capturedAt: Date.now() },
    };
  }

  /** 右栏抓帧入口（handler 消费结构化 assetId，不再解析字符串约定；按工作区解析设备）。 */
  async cameraFrame(workspaceId: string | null = null): Promise<CameraFrameResult> {
    if (!workspaceId) return { error: "当前会话不属于任何工作区（默认区），没有设备配置" };
    const availability = await this.ensureWorkspaceDevices(workspaceId);
    if (!availability.camera) {
      const s = this.deviceConfig(workspaceId, "camera");
      if (!s) return { error: "该工作区尚未配置摄像头" };
      const key = deviceClientKey(workspaceId, "camera");
      const st = this.clients.devices.get(key)?.lastError() || this.clients.devices.get(key)?.status() || "未就绪";
      return { error: `摄像头 MCP 未就绪：${st}` };
    }
    const r = await this.call("camera", "get_current_frame", {}, { workspaceId });
    if (r.isError) return { error: r.content.find((c) => c.type === "text")?.text ?? "摄像头未返回帧" };
    const structured = r.structuredContent;
    const assetId = structured && typeof structured === "object" && "assetId" in structured && typeof structured.assetId === "string" ? structured.assetId : "";
    if (!assetId) return { error: "摄像头未返回帧" };
    return { assetId, mimeType: assets.assetMeta(assetId)?.mime ?? "image/jpeg" };
  }

  /** 右栏实时看板直接读传感器（不进会话，ADR-0010 两条通路；按所选工作区解析设备）。 */
  async sensorLive(workspaceId: string | null = null): Promise<SensorLiveResult> {
    if (!workspaceId) return { error: "当前会话不属于任何工作区（默认区），没有设备配置" };
    const availability = await this.ensureWorkspaceDevices(workspaceId);
    if (!availability.sensor) {
      const s = this.deviceConfig(workspaceId, "sensor");
      if (!s) return { error: "该工作区尚未配置传感器" };
      const key = deviceClientKey(workspaceId, "sensor");
      const client = this.clients.devices.get(key);
      return { error: `传感器 MCP 未就绪：${client?.lastError() || client?.status() || "未就绪"}` };
    }
    const client = this.clients.devices.get(deviceClientKey(workspaceId, "sensor"));
    if (!client) return { error: "传感器 MCP 未就绪" };
    try {
      const r = await client.call("get_current_reading", {});
      const text = r.content.find((c) => c.type === "text")?.text ?? "{}";
      let raw: unknown = r.structuredContent;
      if (!raw) {
        try {
          raw = JSON.parse(text) as unknown;
        } catch {
          raw = null;
        }
      }
      const parsed = sensorFieldsSchema.safeParse(raw);
      if (!parsed.success) return { error: "传感器返回格式无法解析" };
      const capturedAt = raw && typeof raw === "object" && "capturedAt" in raw && typeof raw.capturedAt === "number" ? raw.capturedAt : Date.now();
      return { fields: parsed.data, capturedAt, status: "ready" };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  async close(): Promise<void> {
    for (const client of this.clients.generic.values()) await client.close();
    for (const client of this.clients.devices.values()) await client.close();
    this.clients.generic.clear();
    this.clients.devices.clear();
    this.connecting.clear();
  }

  /** 预置帧：首次启动/缺失时拷贝仓库自带测试图（assets/mock/camera-frame.png）。 */
  private ensureFrame(): void {
    if (existsSync(this.dirs.frame)) return;
    const bundled = path.join(this.dirs.appAssets, "mock", "camera-frame.png");
    if (existsSync(bundled)) copyFileSync(bundled, this.dirs.frame);
  }
}
