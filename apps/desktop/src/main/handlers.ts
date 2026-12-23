/**
 * 渲染↔main 命令处理器（票 04 命令表的实现）。
 */
import { app, dialog, shell } from "electron";
import path from "node:path";
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import {
  PROVINCES,
  sessionSummarySchema,
  resolveModelConfig,
  type ArchiveStatus,
  type ArchiveScanResult,
  type AppInfo,
  type DetectorStatus,
  type DiagnosisRecentItem,
  type InstalledPack,
  type MarketEntry,
  type MemoryItem,
  type ModelConfig,
  type PackInfo,
  type SessionInit,
  type SessionSummary,
  type SettingsDoc,
  type Workspace,
  type DetectorClassMapping,
  type ConversationRow,
  type McpServerSetting,
} from "@agri/domain";
import type { Db } from "./db.js";
import { isSafeId, newId } from "./db.js";
import { patchSettings } from "./settings.js";
import * as assets from "./assets.js";
import type { AppDirs } from "./paths.js";
import type { McpHost } from "./mcp-host.js";
import type { AgentHost } from "./agent-host.js";
import { loadRows } from "./agent-host.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { PackStore } from "./packs.js";
import { toPackInfo } from "./packs.js";
import { detectorStatus } from "./yolo/host.js";
import { exportSession } from "./exporter.js";

export interface MainContext {
  dirs: AppDirs;
  db: Db;
  getSettings(): SettingsDoc;
  setSettings(doc: SettingsDoc): void;
  saveSettings(): void;
  agentHost: AgentHost;
  mcp: McpHost;
  officialKb: OfficialKb;
  userArchive: UserArchive;
  packs: PackStore;
  marketEntries: MarketEntry[];
  getAppVersion(): string;
  refreshSettings(): SettingsDoc;
}

export function createHandlers(ctx: MainContext) {
  async function handle(cmd: string, params: unknown): Promise<unknown> {
    switch (cmd) {
      case "app.info": {
        return {
          version: ctx.getAppVersion(),
          platform: process.platform,
          protocolVersion: 1,
          agentStatus: ctx.agentHost.status(),
          dataDirDisplay: ctx.dirs.root,
          usageBytes: assets.usageBytes(),
          sessionCount: (ctx.db.raw.prepare("SELECT COUNT(*) AS c FROM session").get() as { c: number }).c,
          theme: ctx.getSettings().theme,
        } satisfies AppInfo;
      }
      case "app.revealUserData": {
        void shell.openPath(ctx.dirs.root);
        return {};
      }

      // ------------------------------------------------------------------
      // 会话
      // ------------------------------------------------------------------
      case "session.create": {
        const p = params as { workspaceId: string | null; cropPackId: string };
        const pack = ctx.packs.byId(p.cropPackId);
        if (!pack) throw new Error("作物技能包不存在");
        if (p.workspaceId && !isSafeId(p.workspaceId)) throw new Error("非法工作区 id");
        const id = newId("s");
        const now = Date.now();
        ctx.db.raw
          .prepare("INSERT INTO session (id, workspace_id, crop_pack_id, title, created_at, updated_at, model_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(id, p.workspaceId, p.cropPackId, "新会话", now, now, JSON.stringify(resolveModelConfig(ctx.getSettings())));
        return { id };
      }
      case "session.list": {
        const rows = ctx.db.raw
          .prepare(
            `SELECT s.id, s.title, s.workspace_id, s.crop_pack_id, s.created_at, s.updated_at, w.name AS workspace_name
             FROM session s LEFT JOIN workspace w ON w.id = s.workspace_id ORDER BY s.updated_at DESC`,
          )
          .all() as Array<{ id: string; title: string; workspace_id: string | null; crop_pack_id: string; created_at: number; updated_at: number; workspace_name: string | null }>;
        return rows.map((r) =>
          sessionSummarySchema.parse({
            id: r.id,
            title: r.title,
            workspaceId: r.workspace_id,
            workspaceName: r.workspace_name,
            cropPackId: r.crop_pack_id,
            cropPackName: ctx.packs.byId(r.crop_pack_id)?.name,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          }),
        ) satisfies SessionSummary[];
      }
      case "session.open": {
        const p = params as { id: string };
        const init = buildSessionInit(ctx, p.id);
        const meta = sessionMeta(ctx, p.id);
        const rows = loadRows(ctx.db, p.id);
        await ctx.agentHost.openSession(init);
        return { meta, rows };
      }
      case "session.delete": {
        const p = params as { id: string };
        await ctx.agentHost.closeSession(p.id);
        ctx.db.raw.prepare("DELETE FROM session_row WHERE session_id = ?").run(p.id);
        ctx.db.raw.prepare("DELETE FROM asset_ref WHERE session_id = ?").run(p.id);
        ctx.db.raw.prepare("DELETE FROM model_usage WHERE session_id = ?").run(p.id);
        ctx.db.raw.prepare("DELETE FROM memory WHERE source_session_id = ?").run(p.id);
        ctx.db.raw.prepare("DELETE FROM session WHERE id = ?").run(p.id);
        return {};
      }
      case "session.rename": {
        const p = params as { id: string; title: string };
        ctx.db.raw.prepare("UPDATE session SET title = ? WHERE id = ?").run(p.title, p.id);
        return {};
      }
      case "session.send": {
        const p = params as { sessionId: string; text: string; assetIds: string[] };
        if (!ctx.agentHost.isReady()) throw new Error("诊断服务尚未就绪，请稍候");
        const detectionHints: Array<{ assetId: string; text: string }> = [];
        const assetMeta: Array<Record<string, unknown>> = [];
        for (const assetId of p.assetIds) {
          const meta = assets.assetMeta(assetId);
          const det = assets.getDetectionPayload(assetId);
          if (det) detectionHints.push({ assetId, text: det.text });
          assetMeta.push({
            assetId,
            mimeType: meta?.mime ?? "image/jpeg",
            width: meta?.width,
            height: meta?.height,
            sizeBytes: meta?.bytes,
            source: "upload",
            detector: det ? { id: det.detectorId, matchesRecommended: det.matchesRecommended, classes: det.classes, boxes: det.boxes } : undefined,
          });
        }
        await ctx.agentHost.prompt(p.sessionId, {
          turnId: newId("t"),
          text: p.text,
          assetIds: p.assetIds,
          assetMeta,
          detectionHints,
        });
        return {};
      }
      case "session.abort": {
        await ctx.agentHost.abort((params as { sessionId: string }).sessionId);
        return {};
      }
      case "session.export": {
        const p = params as { id: string };
        const rows = loadRows(ctx.db, p.id);
        const meta = sessionMeta(ctx, p.id);
        const result = await exportSession(ctx, p.id, meta.title, rows);
        return result;
      }
      case "session.consultDecide": {
        const p = params as { sessionId: string; toolCallId: string; approved: boolean };
        await ctx.agentHost.confirmDecision(p.sessionId, p.toolCallId, p.approved);
        return {};
      }

      // ------------------------------------------------------------------
      // 工作区（ADR-0020：不可变；删除连带删）
      // ------------------------------------------------------------------
      case "workspace.list": {
        const rows = ctx.db.raw
          .prepare(
            `SELECT w.id, w.name, w.province, w.address, w.created_at,
             (SELECT COUNT(*) FROM session s WHERE s.workspace_id = w.id) AS session_count,
             (SELECT COUNT(*) FROM memory m WHERE m.workspace_id = w.id) AS memory_count
             FROM workspace w ORDER BY w.created_at DESC`,
          )
          .all() as Array<{ id: string; name: string; province: string; address: string | null; created_at: number; session_count: number; memory_count: number }>;
        return rows.map((r) => ({ id: r.id, name: r.name, province: r.province, address: r.address ?? undefined, createdAt: r.created_at, sessionCount: r.session_count, memoryCount: r.memory_count }) satisfies Workspace);
      }
      case "workspace.create": {
        const p = params as { name: string; province: string; address?: string };
        if (!PROVINCES.includes(p.province as (typeof PROVINCES)[number])) throw new Error("省份不在枚举内");
        if (!p.name.trim()) throw new Error("名称不能为空");
        const id = newId("w");
        ctx.db.raw.prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)").run(id, p.name.trim(), p.province, p.address ?? null, Date.now());
        return { id };
      }
      case "workspace.deletePreview": {
        const p = params as { id: string };
        const sessions = (ctx.db.raw.prepare("SELECT COUNT(*) AS c FROM session WHERE workspace_id = ?").get(p.id) as { c: number }).c;
        const memories = (ctx.db.raw.prepare("SELECT COUNT(*) AS c FROM memory WHERE workspace_id = ?").get(p.id) as { c: number }).c;
        return { sessions, memories };
      }
      case "workspace.delete": {
        const p = params as { id: string };
        const sessions = ctx.db.raw.prepare("SELECT id FROM session WHERE workspace_id = ?").all(p.id) as Array<{ id: string }>;
        for (const s of sessions) {
          await ctx.agentHost.closeSession(s.id);
          ctx.db.raw.prepare("DELETE FROM session_row WHERE session_id = ?").run(s.id);
          ctx.db.raw.prepare("DELETE FROM asset_ref WHERE session_id = ?").run(s.id);
          ctx.db.raw.prepare("DELETE FROM model_usage WHERE session_id = ?").run(s.id);
          ctx.db.raw.prepare("DELETE FROM session WHERE id = ?").run(s.id);
        }
        ctx.db.raw.prepare("DELETE FROM memory WHERE workspace_id = ?").run(p.id);
        ctx.db.raw.prepare("DELETE FROM workspace WHERE id = ?").run(p.id);
        return {};
      }

      // ------------------------------------------------------------------
      // 记忆（ADR-0021：宿主介导写入）
      // ------------------------------------------------------------------
      case "memory.list": {
        const p = params as { workspaceId: string | null };
        const rows = p.workspaceId
          ? (ctx.db.raw.prepare("SELECT * FROM memory WHERE workspace_id = ? ORDER BY created_at DESC").all(p.workspaceId) as MemoryRow[])
          : (ctx.db.raw.prepare("SELECT * FROM memory ORDER BY created_at DESC").all() as MemoryRow[]);
        return rows.map(toMemoryItem);
      }
      case "memory.create": {
        const p = params as { workspaceId: string | null; crop: string; title: string; brief: string; body: unknown; sourceSessionId?: string };
        const id = newId("m");
        ctx.db.raw
          .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, p.workspaceId, p.crop, Date.now(), p.title, p.brief, JSON.stringify(p.body ?? {}), p.sourceSessionId ?? null);
        const row = ctx.db.raw.prepare("SELECT * FROM memory WHERE id = ?").get(id) as MemoryRow;
        return toMemoryItem(row);
      }
      case "memory.delete": {
        ctx.db.raw.prepare("DELETE FROM memory WHERE id = ?").run((params as { id: string }).id);
        return {};
      }
      case "memory.setEnabled": {
        const p = params as { enabled: boolean };
        const doc1 = structuredClone(ctx.getSettings());
        doc1.memoryEnabled = p.enabled;
        ctx.setSettings(doc1);
        ctx.saveSettings();
        return {};
      }

      // ------------------------------------------------------------------
      // 设置
      // ------------------------------------------------------------------
      case "settings.get":
        return ctx.getSettings();
      case "settings.set": {
        const p = params as { patch: Record<string, unknown> };
        const next = patchSettings(ctx.getSettings(), p.patch);
        ctx.setSettings(next);
        ctx.saveSettings();
        return next;
      }
      case "model.test": {
        const p = params as { baseUrl: string; apiKey: string; model: string };
        const started = Date.now();
        try {
          const res = await fetch(`${p.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", ...(p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {}) },
            body: JSON.stringify({ model: p.model, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
            signal: AbortSignal.timeout(20_000),
          });
          const latency = Date.now() - started;
          if (!res.ok) {
            const text = await res.text();
            return { ok: false, latencyMs: latency, message: `HTTP ${res.status}：${text.slice(0, 200)}` };
          }
          return { ok: true, latencyMs: latency, message: "连接成功" };
        } catch (err) {
          return { ok: false, latencyMs: Date.now() - started, message: err instanceof Error ? err.message : String(err) };
        }
      }

      // ------------------------------------------------------------------
      // 检测器（票 15：宿主设置界面行为，不是 agent 工具）
      // ------------------------------------------------------------------
      case "detector.importFromDialog": {
        const rec = ctx.packs.builtin()?.detector ?? null;
        const res = await dialog.showOpenDialog({
          title: "导入检测器 ONNX 文件",
          filters: [{ name: "ONNX 模型", extensions: ["onnx"] }],
          properties: ["openFile"],
        });
        if (res.canceled || res.filePaths.length === 0) {
          return currentDetectorStatus(ctx, rec);
        }
        const src = res.filePaths[0];
        if (!src) return currentDetectorStatus(ctx, rec);
        const bytes = readFileSync(src);
        const { createHash } = await import("node:crypto");
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const dest = path.join(ctx.dirs.detectors, `${sha256.slice(0, 12)}.onnx`);
        copyFileSync(src, dest);
        // 元数据旁挂（导入的未知模型：通用默认值，形状不符加载时 fail loud，ADR-0012）
        writeFileSync(dest.replace(/\.onnx$/, ".json"), JSON.stringify({ id: `imported-${sha256.slice(0, 8)}`, note: "用户导入（通用默认值：640 输入）" }));
        return currentDetectorStatus(ctx, rec);
      }

      // ------------------------------------------------------------------
      // 技能包与市场
      // ------------------------------------------------------------------
      case "pack.list": {
        return ctx.packs.list();
      }
      case "pack.installFromDir": {
        const res = await dialog.showOpenDialog({ title: "选择技能包目录（含 pack.json）", properties: ["openDirectory"] });
        if (res.canceled || res.filePaths.length === 0) return { ok: false, message: "已取消" };
        const dir = res.filePaths[0];
        if (!dir) return { ok: false, message: "已取消" };
        return ctx.packs.installFromDir(dir);
      }
      case "pack.installFromGit": {
        const p = params as { url: string };
        return await ctx.packs.installFromGit(p.url);
      }
      case "pack.uninstall": {
        return ctx.packs.uninstall((params as { id: string }).id);
      }
      case "market.list":
        return ctx.marketEntries;

      // ------------------------------------------------------------------
      // 本地知识库（ADR-0013）
      // ------------------------------------------------------------------
      case "archive.status":
        return ctx.userArchive.status() satisfies ArchiveStatus;
      case "archive.scanDir": {
        const res = await dialog.showOpenDialog({ title: "选择要索引的资料目录", properties: ["openDirectory"] });
        if (res.canceled || res.filePaths.length === 0) return { added: 0, failed: 0, skipped: 0, messages: ["已取消"] };
        const dir = res.filePaths[0];
        if (!dir) return { added: 0, failed: 0, skipped: 0, messages: ["已取消"] };
        ctx.userArchive.setDir(dir);
        const doc2 = structuredClone(ctx.getSettings());
        doc2.archiveDir = dir;
        ctx.setSettings(doc2);
        ctx.saveSettings();
        const r = ctx.userArchive.scanDir();
        return r satisfies ArchiveScanResult;
      }
      case "archive.rescan": {
        return ctx.userArchive.scanDir() satisfies ArchiveScanResult;
      }
      case "archive.removeDoc": {
        ctx.userArchive.removeDoc((params as { docId: string }).docId);
        return ctx.userArchive.status();
      }

      // ------------------------------------------------------------------
      // 设备
      // ------------------------------------------------------------------
      case "device.sensorLive":
        return await ctx.mcp.sensorLive();
      case "device.cameraFrame": {
        const pack = ctx.packs.builtin();
        const r = await ctx.mcp.call("camera", "get_current_frame", {}, pack?.detector ?? null, pack?.detector?.classes ?? []);
        const text = r.content.find((c) => c.type === "text")?.text ?? "";
        const assetId = /^asset:(\S+)/.exec(text)?.[1];
        if (!assetId) return { error: "摄像头未返回帧" };
        return { assetId, mimeType: "image/jpeg" };
      }
      case "kb.entities": {
        return ctx.officialKb.entities().map((e) => ({
          id: e.id,
          name: e.name,
          aliases: e.aliases,
          type: e.type,
          partition: "pack" as const,
          docCount: 1,
        }));
      }

      // ------------------------------------------------------------------
      // 诊断足迹（右栏数据看板，票 29：诊断数据版本语境可见）
      // ------------------------------------------------------------------
      case "diagnosis.recent": {
        const rows = ctx.db.raw
          .prepare(
            `SELECT r.session_id, s.title AS session_title, s.workspace_id, w.name AS workspace_name, r.payload, r.created_at
             FROM session_row r JOIN session s ON s.id = r.session_id LEFT JOIN workspace w ON w.id = s.workspace_id
             WHERE r.kind = 'diagnosis' ORDER BY r.created_at DESC LIMIT 24`,
          )
          .all() as Array<{ session_id: string; session_title: string; workspace_id: string | null; workspace_name: string | null; payload: string; created_at: number }>;
        const out: DiagnosisRecentItem[] = [];
        for (const r of rows) {
          try {
            const card = (JSON.parse(r.payload) as { card?: { entity?: string; severity?: string; confidence?: number; refused?: boolean } }).card;
            if (!card?.entity) continue;
            out.push({
              sessionId: r.session_id,
              sessionTitle: r.session_title,
              workspaceId: r.workspace_id,
              workspaceName: r.workspace_name,
              entity: card.entity,
              severity: card.severity,
              confidence: card.confidence ?? 0,
              refused: card.refused ?? false,
              createdAt: r.created_at,
            });
          } catch {
            /* 坏 payload 跳过 */
          }
        }
        return out.slice(0, 12);
      }

      // ------------------------------------------------------------------
      // 第三方 MCP 服务器（票 06/24）
      // ------------------------------------------------------------------
      case "mcp.save": {
        const { server } = params as { server: McpServerSetting };
        const servers = ctx.getSettings().mcpServers.filter((s) => s.id !== server.id);
        servers.push(server);
        const next = patchSettings(ctx.getSettings(), { mcpServers: servers });
        ctx.setSettings(next);
        ctx.saveSettings();
        if (server.enabled) ctx.mcp.upsert(server);
        else ctx.mcp.remove(server.id);
        return {};
      }
      case "mcp.delete": {
        const { id } = params as { id: string };
        const next = patchSettings(ctx.getSettings(), { mcpServers: ctx.getSettings().mcpServers.filter((s) => s.id !== id) });
        ctx.setSettings(next);
        ctx.saveSettings();
        ctx.mcp.remove(id);
        return {};
      }
      case "mcp.test": {
        const { server } = params as { server: McpServerSetting };
        // 临时客户端：连上拿工具数即断开（不改常驻状态）
        const { createMcpClient } = await import("@agri/harness");
        const { settingToMcpConfig } = await import("./mcp-host.js");
        const client = createMcpClient("probe", settingToMcpConfig(server), { requestTimeoutMs: Math.max(server.timeoutMs, 8000) });
        try {
          const tools = await client.connect();
          return { ok: true, message: `连接成功 · ${tools.length} 个工具` };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        } finally {
          await client.close();
        }
      }

      default:
        throw new Error(`未知命令 ${cmd}`);
    }
  }

  // 会话初始化构建（session.open + agent 崩溃重启重开共用）
  function buildSessionInit(context: MainContext, sessionId: string): SessionInit {
    const session = context.db.raw
      .prepare("SELECT id, workspace_id, crop_pack_id, title, created_at, updated_at, model_snapshot FROM session WHERE id = ?")
      .get(sessionId) as { id: string; workspace_id: string | null; crop_pack_id: string; title: string; created_at: number; updated_at: number; model_snapshot: string | null } | undefined;
    if (!session) throw new Error("会话不存在");
    const pack = context.packs.byId(session.crop_pack_id);
    if (!pack) throw new Error("作物技能包不存在（可能已被卸载）");
    let workspace: SessionInit["workspace"] = null;
    if (session.workspace_id) {
      const w = context.db.raw.prepare("SELECT id, name, province, address FROM workspace WHERE id = ?").get(session.workspace_id) as
        | { id: string; name: string; province: string; address: string | null }
        | undefined;
      if (w) workspace = { id: w.id, name: w.name, province: w.province, address: w.address ?? undefined };
    }
    // 注入集 = 当前工作区 × 当前会话作物（ADR-0021）；默认区没有记忆
    const memories = context.getSettings().memoryEnabled && session.workspace_id
      ? (
          context.db.raw
            .prepare("SELECT id, title, brief, created_at FROM memory WHERE workspace_id = ? AND crop = ? ORDER BY created_at DESC")
            .all(session.workspace_id, pack.crop) as Array<{ id: string; title: string; brief: string; created_at: number }>
        ).map((m) => ({ id: m.id, title: m.title, brief: m.brief, createdAt: m.created_at }))
      : [];
    const detector = detectorStatus(pack.detector);
    return {
      sessionId,
      workspace,
      cropPack: toPackInfo(pack),
      model: (resolveModelConfig(context.getSettings()) ?? {
        baseUrl: "",
        apiKey: "",
        model: "",
        contextWindow: 131072,
        maxOutputTokens: 8192,
      }) satisfies ModelConfig,
      memories,
      detector: {
        available: detector.available,
        matchesRecommended: detector.matchesRecommended,
        classes: detector.classes,
        mapping: pack.detector?.classes ?? [],
        inputSize: pack.detector?.inputSize ?? 640,
      },
      mcpTools: context.mcp.toolDeclarations(),
      settings: {
        webSearchEnabled: context.getSettings().webSearch.enabled,
        consultConfirmation: context.getSettings().consultConfirmation,
        memoryEnabled: context.getSettings().memoryEnabled,
        today: new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" }),
      },
      history: loadRows(context.db, sessionId),
    };
  }

  function sessionMeta(context: MainContext, id: string): SessionSummary {
    const r = context.db.raw
      .prepare(
        `SELECT s.id, s.title, s.workspace_id, s.crop_pack_id, s.created_at, s.updated_at, w.name AS workspace_name
         FROM session s LEFT JOIN workspace w ON w.id = s.workspace_id WHERE s.id = ?`,
      )
      .get(id) as { id: string; title: string; workspace_id: string | null; crop_pack_id: string; created_at: number; updated_at: number; workspace_name: string | null };
    return sessionSummarySchema.parse({
      id: r.id,
      title: r.title,
      workspaceId: r.workspace_id,
      workspaceName: r.workspace_name,
      cropPackId: r.crop_pack_id,
      cropPackName: context.packs.byId(r.crop_pack_id)?.name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });
  }

  return { handle, buildSessionInit };
}

type MemoryRow = { id: string; workspace_id: string | null; crop: string; created_at: number; title: string; brief: string; body: string; source_session_id: string | null };

function toMemoryItem(r: MemoryRow): MemoryItem {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    crop: r.crop,
    createdAt: r.created_at,
    title: r.title,
    brief: r.brief,
    body: safeParse(r.body) as MemoryItem["body"],
    sourceSessionId: r.source_session_id ?? undefined,
  };
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return {};
  }
}

export function currentDetectorStatus(ctx: MainContext, rec: { id: string; sha256: string; downloadUrl: string; license: string; inputSize?: number; opset?: number } | null): DetectorStatus {
  const st = detectorStatus(
    rec
      ? { id: rec.id, sha256: rec.sha256, downloadUrl: rec.downloadUrl, license: rec.license, inputSize: rec.inputSize ?? 640, opset: rec.opset ?? 12, classes: [] }
      : null,
  );
  return { ...st, inputSize: rec?.inputSize, opset: rec?.opset };
}

/** 首次启动：把随仓开发副本 best.onnx 复制进 detectors（经用户确认的交付安排；正式用户走导入/下载地址）。 */
export function seedBuiltinDetector(dirs: AppDirs): void {
  const src = path.join(dirs.appAssets, "detectors", "best.onnx");
  const dest = path.join(dirs.detectors, "best.onnx");
  if (existsSync(dest)) return;
  if (!existsSync(src)) return;
  try {
    mkdirSync(dirs.detectors, { recursive: true });
    copyFileSync(src, dest);
    const meta = path.join(dirs.appAssets, "packs", "rice", "detector.json");
    if (existsSync(meta)) copyFileSync(meta, path.join(dirs.detectors, "best.json"));
  } catch {
    /* 复制失败不致命 */
  }
}

export type { ConversationRow };
