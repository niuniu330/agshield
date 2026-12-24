/**
 * MCP 宿主（票 03：连接永远住 main —— 摄像头快照存为资产，工具声明下发给 agent）。
 * 出厂两个虚拟设备进程（ADR-0014：数据假、协议路径真）；第三方服务器走设置（票 06/24）。
 */
import { createMcpClient, type McpClient, type McpContentPart, type McpToolDeclaration, type McpServerConfig } from "@agri/harness";
import { nativeImage } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as assets from "./assets.js";
import type { AppDirs } from "./paths.js";
import { sensorFieldsSchema, type McpServerSetting } from "@agri/domain";

export interface McpToolEntry {
  serverId: string;
  name: string;
  description: string;
  inputSchema?: unknown;
}

/** 设置结构 → harness 传输配置。 */
export function settingToMcpConfig(s: McpServerSetting): McpServerConfig {
  if (s.transport === "http") {
    return { transport: "http", url: s.url ?? "", headers: s.headers };
  }
  return { transport: "stdio", command: s.command ?? "", args: s.args, env: s.env };
}

export class McpHost {
  private clients = new Map<string, McpClient>();
  /** 每个第三方 server 的暴露策略（hidden = 工具保留登记但不下发，票 06）。 */
  private exposure = new Map<string, "direct" | "hidden">();
  private onStatus: (s: { serverId: string; status: string; message?: string }) => void;
  private dirs: AppDirs;

  constructor(dirs: AppDirs, onStatus: (s: { serverId: string; status: string; message?: string }) => void) {
    this.dirs = dirs;
    this.onStatus = onStatus;
  }

  async start(custom: McpServerSetting[] = []): Promise<void> {
    this.ensureFrame();
    const runNode = (script: string, extraEnv: Record<string, string> = {}) => ({
      transport: "stdio" as const,
      command: process.execPath,
      args: [script],
      env: { ELECTRON_RUN_AS_NODE: "1", ...extraEnv },
    });
    const sensor = createMcpClient("sensor", runNode(path.join(this.dirs.appAssets, "mcp", "virtual-sensor.mjs")), { requestTimeoutMs: 15_000 });
    const camera = createMcpClient("camera", runNode(path.join(this.dirs.appAssets, "mcp", "virtual-camera.mjs"), { AGRI_CAMERA_FRAME: this.dirs.frame }), { requestTimeoutMs: 15_000 });
    this.clients.set("sensor", sensor);
    this.clients.set("camera", camera);
    for (const [id, client] of this.clients) {
      this.watch(id, client);
    }
    for (const c of custom) {
      if (c.enabled) this.upsert(c);
    }
  }

  private watch(id: string, client: McpClient): void {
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

  /** 新增 / 更新第三方服务器（存在则断开重连）。 */
  upsert(s: McpServerSetting): void {
    const old = this.clients.get(s.id);
    if (old) {
      void old.close();
      this.clients.delete(s.id);
    }
    this.exposure.set(s.id, s.exposure);
    const client = createMcpClient(s.id, settingToMcpConfig(s), { requestTimeoutMs: s.timeoutMs });
    this.clients.set(s.id, client);
    this.watch(s.id, client);
  }

  remove(id: string): void {
    const client = this.clients.get(id);
    if (client) {
      void client.close();
      this.clients.delete(id);
      this.exposure.delete(id);
      this.onStatus({ serverId: id, status: "closed" });
    }
  }

  /** 当前各 server 状态（渲染层连接后全量同步用）。 */
  statusList(): Array<{ serverId: string; status: string; message?: string }> {
    const out: Array<{ serverId: string; status: string; message?: string }> = [];
    for (const [serverId, client] of this.clients) {
      out.push({ serverId, status: client.status(), message: client.lastError() });
    }
    return out;
  }

  /** 下发给 agent 的工具声明（exposure direct / hidden 两档，hidden 不下发）。 */
  toolDeclarations(): McpToolEntry[] {
    const out: McpToolEntry[] = [];
    for (const [serverId, client] of this.clients) {
      if (client.status() !== "ready") continue;
      if (this.exposure.get(serverId) === "hidden") continue;
      for (const t of client.tools() as McpToolDeclaration[]) {
        out.push({ serverId, name: t.name, description: t.description, inputSchema: t.inputSchema });
      }
    }
    return out;
  }

  /** agent 的 mcp.call 桥实现（camera.get_current_frame 在这里增强：帧 → 资产，结果放 structuredContent）。 */
  async call(
    serverId: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<{ content: McpContentPart[]; isError: boolean; structuredContent?: unknown }> {
    const client = this.clients.get(serverId);
    if (!client) return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 不存在` }], isError: true };
    if (client.status() !== "ready") {
      return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 未就绪（${client.status()}）` }], isError: true };
    }
    const result = await client.call(tool, args);
    if (serverId === "camera" && tool === "get_current_frame" && !result.isError) {
      return this.enhanceCameraFrame(result);
    }
    return result;
  }

  private enhanceCameraFrame(result: { content: McpContentPart[]; isError: boolean }): {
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

  /** 右栏抓帧入口（handler 消费结构化 assetId，不再解析字符串约定）。 */
  async cameraFrame(): Promise<{ assetId: string; mimeType: string } | { error: string }> {
    const r = await this.call("camera", "get_current_frame", {});
    if (r.isError) return { error: r.content.find((c) => c.type === "text")?.text ?? "摄像头未返回帧" };
    const structured = r.structuredContent;
    const assetId = structured && typeof structured === "object" && "assetId" in structured && typeof structured.assetId === "string" ? structured.assetId : "";
    if (!assetId) return { error: "摄像头未返回帧" };
    return { assetId, mimeType: "image/jpeg" };
  }

  /** 右栏实时看板直接读传感器（不进会话，ADR-0010 两条通路）。 */
  async sensorLive(): Promise<{ fields: Record<string, number>; capturedAt: number; status: string } | { error: string }> {
    const client = this.clients.get("sensor");
    if (!client || client.status() !== "ready") return { error: "传感器 MCP 未就绪" };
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
    for (const client of this.clients.values()) {
      await client.close();
    }
    this.clients.clear();
  }

  /** 首次启动生成预置帧（纯 nativeImage 合成，无外部素材）。 */
  private ensureFrame(): void {
    if (existsSync(this.dirs.frame)) return;
    const width = 640;
    const height = 480;
    const buf = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        // 稻田色渐变 + 两个深色斑块（模拟植株），仅作占位
        const g = 90 + Math.round(60 * Math.sin(x / 64) * Math.cos(y / 48));
        const r = 40 + Math.round(30 * Math.cos(x / 90));
        const b = 30;
        let rr = r;
        let gg = g;
        let bb = b;
        const d1 = Math.hypot(x - 210, y - 180);
        const d2 = Math.hypot(x - 460, y - 320);
        if (d1 < 46 || d2 < 34) {
          rr = 60;
          gg = 110;
          bb = 40;
        }
        buf[i] = Math.max(0, Math.min(255, bb));
        buf[i + 1] = Math.max(0, Math.min(255, gg));
        buf[i + 2] = Math.max(0, Math.min(255, rr));
        buf[i + 3] = 255;
      }
    }
    const img = nativeImage.createFromBitmap(buf, { width, height });
    writeFileSync(this.dirs.frame, img.toJPEG(80));
  }
}

