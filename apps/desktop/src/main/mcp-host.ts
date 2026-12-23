/**
 * MCP 宿主（票 03：连接永远住 main —— 摄像头快照要与 YOLO 串接，工具声明下发给 agent）。
 * 出厂两个虚拟设备进程（ADR-0014：数据假、协议路径真）；第三方服务器走设置（票 06/24）。
 */
import { createMcpClient, type McpClient, type McpContentPart, type McpToolDeclaration, type McpServerConfig } from "@agri/harness";
import { nativeImage } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as assets from "./assets.js";
import { detectAndAttach } from "./yolo/host.js";
import type { AppDirs } from "./paths.js";
import type { PackDetectorMeta, DetectorClassMapping, McpServerSetting } from "@agri/domain";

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

  /** agent 的 mcp.call 桥实现（camera.get_current_frame 在这里增强：帧→资产→YOLO→说明文本）。 */
  async call(serverId: string, tool: string, args: Record<string, unknown>, detector?: PackDetectorMeta | null, mapping?: DetectorClassMapping[]): Promise<{ content: McpContentPart[]; isError: boolean }> {
    const client = this.clients.get(serverId);
    if (!client) return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 不存在` }], isError: true };
    if (client.status() !== "ready") {
      return { content: [{ type: "text", text: `MCP 服务器 ${serverId} 未就绪（${client.status()}）` }], isError: true };
    }
    const result = await client.call(tool, args);
    if (serverId === "camera" && tool === "get_current_frame" && !result.isError) {
      return await this.enhanceCameraFrame(result, detector, mapping);
    }
    return result;
  }

  private async enhanceCameraFrame(result: { content: McpContentPart[]; isError: boolean }, detector?: PackDetectorMeta | null, mapping?: DetectorClassMapping[]): Promise<{ content: McpContentPart[]; isError: boolean }> {
    const img = result.content.find((c) => c.type === "image" && c.data);
    if (!img?.data) return result;
    const bytes = Buffer.from(img.data, "base64");
    const stored = assets.storeAsset(bytes, img.mimeType ?? "image/jpeg", "camera");
    const detection = await detectAndAttach(stored.id, detector, (r) => describeWithMapping(r, mapping));
    const note = detection ? detectionText(detection) : "（检测器未安装或加载失败，本帧未做本地检测）";
    return {
      content: [{ type: "text", text: `asset:${stored.id}\n${note}` }],
      isError: false,
    };
  }

  /** 右栏实时看板直接读传感器（不进会话，ADR-0010 两条通路）。 */
  async sensorLive(): Promise<{ fields: Record<string, number>; capturedAt: number; status: string } | { error: string }> {
    const client = this.clients.get("sensor");
    if (!client || client.status() !== "ready") return { error: "传感器 MCP 未就绪" };
    try {
      const r = await client.call("get_current_reading", {});
      const text = r.content.find((c) => c.type === "text")?.text ?? "{}";
      const parsed = JSON.parse(text) as Record<string, number>;
      const { capturedAt: _c, ...fields } = parsed;
      return { fields, capturedAt: parsed.capturedAt ?? Date.now(), status: "ready" };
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

import type { DetectionResult } from "./yolo/host.js";

/** 类别映射（matchesRecommended 才翻译；健康类映射到占位，ADR-0012/GLOSSARY）。 */
function describeWithMapping(r: DetectionResult, mapping?: DetectorClassMapping[]): string {
  if (r.boxes.length === 0) return "本地检测器未检出目标（阈值 0.3 以上无框）。";
  const zh = (classId: number): string => {
    if (!mapping) return r.classes[classId] ?? `class_${classId}`;
    const m = mapping.find((c) => c.classId === classId);
    if (!m) return r.classes[classId] ?? `class_${classId}`;
    return m.zh ?? m.name;
  };
  const lines = r.boxes.slice(0, 12).map((b) => {
    const [x, y, bw, bh] = b.box;
    return `- ${zh(b.classId)}（原始类 ${b.className}）置信 ${b.conf}，位置约 x=${x}, y=${y}, w=${bw}, h=${bh}（原图坐标）`;
  });
  return `本地检测器检出 ${r.boxes.length} 个目标：\n${lines.join("\n")}\n注意：该检测器仅在近景单叶照片上可靠，田间整株照可能高置信度误报——请结合图像自行校验。`;
}

function detectionText(r: DetectionResult): string {
  if (r.boxes.length === 0) return "本地检测器未检出目标（阈值 0.3 以上无框）。";
  return `本地检测器检出 ${r.boxes.length} 个目标（原始类别输出）。注意：仅在近景单叶照片上可靠，田间整株照可能高置信度误报——请结合图像自行校验。`;
}
