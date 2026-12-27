/**
 * 渲染↔main 命令处理器（票 04 命令表的实现）。
 */
import { dialog, shell } from "electron";
import {
  PROVINCES,
  r2mCommands,
  resolveModelConfig,
  type ArchiveStatus,
  type ArchiveScanResult,
  type AppInfo,
  type MarketEntry,
  type MemoryItem,
  type SettingsDoc,
  type Workspace,
  type McpServerSetting,
  type KbMeta,
} from "@agri/domain";
import type { Db } from "./db.js";
import { newId } from "./db.js";
import { patchSettings } from "./settings.js";
import * as assets from "./assets.js";
import type { AppDirs } from "./paths.js";
import type { McpHost } from "./mcp-host.js";
import type { AgentHost } from "./agent-host.js";
import type { SessionStore } from "./session-store.js";
import type { OfficialKb } from "./kb/official.js";
import type { UserArchive } from "./kb/user.js";
import type { PackStore } from "./packs.js";
import { exportSession } from "./exporter.js";

export interface MainContext {
  dirs: AppDirs;
  db: Db;
  getSettings(): SettingsDoc;
  setSettings(doc: SettingsDoc): void;
  saveSettings(): void;
  agentHost: AgentHost;
  sessionStore: SessionStore;
  mcp: McpHost;
  officialKb: OfficialKb;
  userArchive: UserArchive;
  packs: PackStore;
  marketEntries: MarketEntry[];
  getAppVersion(): string;
}

export function createHandlers(ctx: MainContext) {
  const assetMetaFor = (assetIds: string[]): Array<Record<string, unknown>> =>
    assetIds.map((assetId) => {
      const meta = assets.assetMeta(assetId);
      return {
        assetId,
        mimeType: meta?.mime ?? "image/jpeg",
        width: meta?.width,
        height: meta?.height,
        sizeBytes: meta?.bytes,
        source: "upload",
      };
    });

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
      case "asset.ingestImage": {
        const p = params as { dataBase64: string; mimeType?: string; name?: string };
        const bytes = Buffer.from(p.dataBase64, "base64");
        if (bytes.length === 0) throw new Error("转码结果为空");
        const mime = assets.sniffImageMime(bytes);
        if (mime === "application/octet-stream") throw new Error("转码结果不是可识别的图像");
        if (!assets.isNativeDecodable(bytes)) throw new Error(`当前环境无法解码 ${mime} 图像，请转为 PNG/JPEG 后重试`);
        const stored = assets.storeAsset(bytes, mime, "upload");
        return {
          assetId: stored.id,
          mimeType: stored.mimeType,
          width: stored.width,
          height: stored.height,
          sizeBytes: stored.sizeBytes,
        };
      }

      // ------------------------------------------------------------------
      // 会话
      // ------------------------------------------------------------------
      case "session.create": {
        return ctx.sessionStore.create(params as { workspaceId: string | null; cropPackId: string });
      }
      case "session.list": {
        return ctx.sessionStore.list();
      }
      case "session.open": {
        const p = params as { id: string };
        await ctx.agentHost.openSession(p.id);
        const status = ctx.sessionStore.getStatus(p.id);
        const lastU = ctx.db.raw
          .prepare("SELECT prompt_tokens FROM model_usage WHERE session_id = ? ORDER BY id DESC LIMIT 1")
          .get(p.id) as { prompt_tokens: number } | undefined;
        const snap = ctx.db.raw.prepare("SELECT model_snapshot FROM session WHERE id = ?").get(p.id) as
          | { model_snapshot: string | null }
          | undefined;
        let contextWindow = resolveModelConfig(ctx.getSettings())?.contextWindow ?? 131072;
        if (snap?.model_snapshot) {
          try {
            const parsed = JSON.parse(snap.model_snapshot) as { contextWindow?: unknown };
            if (typeof parsed.contextWindow === "number" && parsed.contextWindow > 0) contextWindow = parsed.contextWindow;
          } catch {
            /* 快照损坏时用当前设置兜底 */
          }
        }
        return {
          meta: ctx.sessionStore.meta(p.id),
          rows: ctx.sessionStore.rows(p.id),
          status,
          lastUsage: lastU ? { promptTokens: lastU.prompt_tokens, contextWindow } : null,
          devices: ctx.mcp.workspaceDevices(ctx.sessionStore.workspaceIdOf(p.id)),
        };
      }
      case "session.delete": {
        const p = params as { id: string };
        // 关闭失败（如 agent 进程已崩溃）不阻塞本地数据删除
        await ctx.agentHost.closeSession(p.id).catch(() => undefined);
        ctx.sessionStore.delete(p.id);
        return {};
      }
      case "session.rename": {
        const p = params as { id: string; title: string };
        ctx.sessionStore.rename(p.id, p.title);
        return {};
      }
      case "session.send": {
        const p = params as { sessionId: string; text: string; assetIds: string[] };
        if (!ctx.agentHost.isReady()) throw new Error("诊断服务尚未就绪，请稍候");
        // 幂等确保 agent 内运行时存在；prompt 收到 agent 确认后才视为发送成功，失败可由 UI 恢复草稿
        await ctx.agentHost.openSession(p.sessionId);
        await ctx.agentHost.prompt(p.sessionId, {
          turnId: newId("t"),
          text: p.text,
          assetIds: p.assetIds,
          assetMeta: assetMetaFor(p.assetIds),
        });
        ctx.sessionStore.autoTitle(p.sessionId, p.text);
        return {};
      }
      case "session.abort": {
        await ctx.agentHost.abort((params as { sessionId: string }).sessionId);
        return {};
      }
      case "session.regenerate": {
        const p = params as { sessionId: string; turnId: string };
        if (!ctx.agentHost.isReady()) throw new Error("诊断服务尚未就绪，请稍候");
        if (ctx.sessionStore.getStatus(p.sessionId) === "streaming") {
          throw new Error("当前会话正在生成，请先停止或等待完成");
        }
        const target = ctx.sessionStore.rows(p.sessionId).find((r) => r.turnId === p.turnId && r.kind === "userInput");
        if (!target || target.kind !== "userInput") throw new Error("找不到可重新生成的用户消息");
        // 关掉旧运行时 → 截断该回合及之后的行 → 重开（从截断后的历史重建上下文并推送快照）→ 用原消息重新提问
        await ctx.agentHost.closeSession(p.sessionId);
        ctx.sessionStore.truncateFromTurn(p.sessionId, p.turnId);
        await ctx.agentHost.openSession(p.sessionId);
        await ctx.agentHost.prompt(p.sessionId, {
          turnId: newId("t"),
          text: target.text,
          assetIds: target.assetIds,
          assetMeta: assetMetaFor(target.assetIds),
        });
        return {};
      }
      case "session.export": {
        const p = params as { id: string };
        const rows = ctx.sessionStore.rows(p.id);
        const meta = ctx.sessionStore.meta(p.id);
        return await exportSession(ctx, p.id, meta.title, rows);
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
        // 与实际删除范围一致：工作区记忆 + 以该工作区会话为来源的记忆
        const memories = (
          ctx.db.raw
            .prepare("SELECT COUNT(*) AS c FROM memory WHERE workspace_id = ? OR source_session_id IN (SELECT id FROM session WHERE workspace_id = ?)")
            .get(p.id, p.id) as { c: number }
        ).c;
        return { sessions, memories };
      }
      case "workspace.delete": {
        const p = params as { id: string };
        const exists = ctx.db.raw.prepare("SELECT 1 AS ok FROM workspace WHERE id = ?").get(p.id) as { ok: number } | undefined;
        if (!exists) throw new Error("工作区不存在或已删除");
        for (const sid of ctx.sessionStore.workspaceSessionIds(p.id)) {
          // 关闭运行时失败（agent 未就绪/崩溃）不阻塞本地数据删除，与会话删除一致
          await ctx.agentHost.closeSession(sid).catch(() => undefined);
        }
        // 票 43：删除工作区连带删设备配置；先回收设备连接再落库
        const next = patchSettings(ctx.getSettings(), { mcpServers: ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.id)) });
        ctx.setSettings(next);
        ctx.saveSettings();
        ctx.mcp.syncDevices(next.mcpServers);
        ctx.sessionStore.deleteWorkspace(p.id);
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
        if (!p.workspaceId) throw new Error("默认区不保存长期记忆（记忆按工作区隔离）");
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
          return { ok: false, latencyMs: Date.now() - started, message: describeFetchError(err) };
        }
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
      // 设备（票 43：按所选工作区解析；默认区没有设备）
      // ------------------------------------------------------------------
      case "device.sensorLive": {
        const p = params as { workspaceId: string | null };
        return await ctx.mcp.sensorLive(p.workspaceId);
      }
      case "device.cameraFrame": {
        const p = params as { workspaceId: string | null };
        return await ctx.mcp.cameraFrame(p.workspaceId);
      }
      case "device.workspaces": {
        // 看板选择器只列已配置传感器的工作区（默认区没有设备，不在列表里）
        return ctx.getSettings().mcpServers
          .filter((s) => s.kind === "device" && s.id === "sensor" && s.enabled)
          .map((s) => s.workspaceId)
          .filter((id): id is string => Boolean(id))
          .filter((id, i, arr) => arr.indexOf(id) === i);
      }
      case "device.save": {
        const p = params as {
          workspaceId: string;
          role: "sensor" | "camera";
          transport: "stdio" | "http";
          command?: string;
          args: string[];
          env: Record<string, string>;
          url?: string;
          headers: Record<string, string>;
          timeoutMs: number;
          enabled: boolean;
        };
        const ws = ctx.db.raw.prepare("SELECT 1 AS ok FROM workspace WHERE id = ?").get(p.workspaceId) as { ok: number } | undefined;
        if (!ws) throw new Error("工作区不存在");
        if (p.transport === "http" && !p.url?.trim()) throw new Error("请填写设备端点 URL");
        const server: McpServerSetting = {
          id: p.role,
          name: p.role === "sensor" ? "传感器 MCP" : "摄像头 MCP",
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
        };
        const servers = [...ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.workspaceId && s.id === p.role)), server];
        const next = patchSettings(ctx.getSettings(), { mcpServers: servers });
        ctx.setSettings(next);
        ctx.saveSettings();
        ctx.mcp.syncDevices(next.mcpServers);
        // 保存/重连都重置该角色连接（含失败态），再立刻试连一次把结果反馈给 UI（不写进提示词）
        ctx.mcp.resetDevice(p.workspaceId, p.role);
        if (server.enabled) await ctx.mcp.ensureWorkspaceDevices(p.workspaceId);
        // 工具在会话启动时注册：重开该工作区已打开的会话，让新设备进工具面与系统提示词
        await ctx.agentHost.refreshWorkspaceSessions(p.workspaceId);
        return { ok: true, devices: ctx.mcp.workspaceDevices(p.workspaceId) };
      }
      case "device.delete": {
        const p = params as { workspaceId: string; role: "sensor" | "camera" };
        const next = patchSettings(ctx.getSettings(), {
          mcpServers: ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.workspaceId && s.id === p.role)),
        });
        ctx.setSettings(next);
        ctx.saveSettings();
        ctx.mcp.syncDevices(next.mcpServers);
        await ctx.agentHost.refreshWorkspaceSessions(p.workspaceId);
        return {};
      }
      case "session.devices": {
        const p = params as { sessionId: string };
        return ctx.mcp.workspaceDevices(ctx.sessionStore.workspaceIdOf(p.sessionId));
      }
      case "kb.entities": {
        // 再过命令 schema：省略 params/crop 时按 rice（迁移期兼容旧调用），不跨作物混返回。
        const crop = r2mCommands["kb.entities"].parse(params ?? {}).crop ?? "rice";
        return ctx.officialKb.entities(crop).map((e) => ({
          id: e.id,
          name: e.name,
          aliases: e.aliases,
          type: e.type,
          partition: "pack" as const,
          crop: e.crop,
          docCount: 1,
          symptoms: e.symptoms,
          conditions: e.conditions,
          differentials: e.differentials,
          citations: e.citations,
          gaps: e.gaps,
        }));
      }
      case "kb.meta": {
        const crop = r2mCommands["kb.meta"].parse(params ?? {}).crop ?? "rice";
        const ban = ctx.officialKb.banlist();
        return {
          banlistCount: ban.entries.length,
          banlistEffectiveFrom: ban.effectiveFrom,
          banlistSource: ban.source,
          seedVersion: ctx.officialKb.seedVersion(),
          crop,
        } satisfies KbMeta;
      }

      // ------------------------------------------------------------------
      // 诊断足迹（右栏数据看板，票 29：诊断数据版本语境可见）
      // ------------------------------------------------------------------
      case "diagnosis.recent": {
        return ctx.sessionStore.recentDiagnoses(12);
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
        if (server.enabled) ctx.mcp.upsertGeneric(server);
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

  return { handle };
}

type MemoryRow = { id: string; workspace_id: string | null; crop: string; created_at: number; title: string; brief: string; body: string; source_session_id: string | null };

/** fetch 失败原因可读化：undici 只抛 "fetch failed"，真正的 ECONNREFUSED / ENOTFOUND / 超时在 cause 里。 */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === "TimeoutError" || err.name === "AbortError") return "请求超时（20 秒内无响应）";
  const cause: unknown = "cause" in err ? err.cause : undefined;
  const code = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
  const causeMsg = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  if (code === "ECONNREFUSED") return `连接被拒绝（${code}）：目标地址没有服务在监听`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `域名解析失败（${code}）：请检查 Base URL`;
  if (code === "ECONNRESET") return `连接被重置（${code}）`;
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return `连接超时（${code}）`;
  if (code === "CERT_HAS_EXPIRED" || code === "DEPTH_ZERO_SELF_SIGNED_CERT" || /certificate/i.test(causeMsg)) return `TLS 证书校验失败${code ? `（${code}）` : ""}`;
  const detail = [code, causeMsg].filter(Boolean).join("：");
  return detail ? `${err.message}（${detail}）` : err.message;
}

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
