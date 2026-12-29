/**
 * 渲染↔main 命令处理器（票 04 命令表的实现）。
 * 分派表按 r2mCommands 的类型逐条声明：参数经 parseR2mCommand 在 seam 处校验，handler 内不再手写断言。
 * 唯一 SQL 归属在 SessionStore（工作区 / 记忆 / 会话）；这里只做命令路由与跨模块编排。
 */
import { dialog } from "electron";
import path from "node:path";
import { createMcpClient } from "@agri/harness";
import {
  parseR2mCommand,
  patchSettings,
  resolveModelConfig,
  deviceName,
  type MarketEntry,
  type McpServerSetting,
  type R2mCommand,
  type R2mParams,
  type R2mResult,
  type SettingsDoc,
  type SettingsPatch,
} from "@agri/domain";
import type { Db } from "./db.js";
import * as assets from "./assets.js";
import type { AppDirs } from "./paths.js";
import { settingToMcpConfig, type McpHost } from "./mcp-host.js";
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

type R2mHandlers = {
  [K in R2mCommand]: (p: R2mParams<K>) => Promise<R2mResult<K>> | R2mResult<K>;
};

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

  const persistSettings = (patch: SettingsPatch): SettingsDoc => {
    const prev = ctx.getSettings();
    const next = patchSettings(prev, patch);
    ctx.setSettings(next);
    ctx.saveSettings();
    // 记忆开关是全局的且工具/注入清单在会话打开时装配：切换后重开空闲会话立即生效（流式中的等本轮结束）
    if (next.memoryEnabled !== prev.memoryEnabled) void ctx.agentHost.refreshOpenSessions().catch(() => undefined);
    return next;
  };

  const handlers: R2mHandlers = {
    "app.info": () => ({
      version: ctx.getAppVersion(),
      platform: process.platform,
      protocolVersion: 1,
      agentStatus: ctx.agentHost.status(),
      dataDirDisplay: ctx.dirs.root,
      usageBytes: assets.usageBytes(),
      sessionCount: ctx.sessionStore.sessionCount(),
      theme: ctx.getSettings().theme,
    }),

    "asset.ingestImage": (p) => {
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
    },

    // ------------------------------------------------------------------
    // 会话
    // ------------------------------------------------------------------
    "session.create": (p) => ctx.sessionStore.create({ ...p, modelSnapshot: resolveModelConfig(ctx.getSettings()) ?? null }),
    "session.list": () => ctx.sessionStore.list(),
    "session.open": async (p) => {
      await ctx.agentHost.openSession(p.id);
      const usage = ctx.sessionStore.lastUsage(p.id);
      const fallbackWindow = resolveModelConfig(ctx.getSettings())?.contextWindow ?? 131072;
      return {
        meta: ctx.sessionStore.meta(p.id),
        rows: ctx.sessionStore.rows(p.id),
        status: ctx.sessionStore.getStatus(p.id),
        lastUsage: usage ? { promptTokens: usage.promptTokens, contextWindow: usage.contextWindow ?? fallbackWindow } : null,
        devices: ctx.mcp.workspaceDevices(ctx.sessionStore.workspaceIdOf(p.id)),
        memoryCards: ctx.sessionStore.memoryCards(p.id),
      };
    },
    "session.delete": async (p) => {
      // 关闭失败（如 agent 进程已崩溃）不阻塞本地数据删除
      await ctx.agentHost.closeSession(p.id).catch(() => undefined);
      ctx.sessionStore.delete(p.id);
      return {};
    },
    "session.rename": (p) => {
      ctx.sessionStore.rename(p.id, p.title);
      return {};
    },
    "session.send": async (p) => {
      if (!ctx.agentHost.isReady()) throw new Error("诊断服务尚未就绪，请稍候");
      // 幂等确保 agent 内运行时存在；prompt 收到 agent 确认后才视为发送成功，失败可由 UI 恢复草稿
      await ctx.agentHost.openSession(p.sessionId);
      const turnId = newSessionTurnId();
      await ctx.agentHost.prompt(p.sessionId, {
        turnId,
        text: p.text,
        assetIds: p.assetIds,
        assetMeta: assetMetaFor(p.assetIds),
      });
      ctx.sessionStore.autoTitle(p.sessionId, p.text);
      return { turnId };
    },
    "session.abort": async (p) => {
      await ctx.agentHost.abort(p.sessionId);
      return {};
    },
    "session.regenerate": async (p) => {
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
        turnId: newSessionTurnId(),
        text: target.text,
        assetIds: target.assetIds,
        assetMeta: assetMetaFor(target.assetIds),
      });
      return {};
    },
    "session.export": async (p) => {
      const rows = ctx.sessionStore.rows(p.id);
      const meta = ctx.sessionStore.meta(p.id);
      return await exportSession(ctx, p.id, meta.title, rows);
    },

    // ------------------------------------------------------------------
    // 工作区（ADR-0020：不可变；删除连带删）
    // ------------------------------------------------------------------
    "workspace.list": () => ctx.sessionStore.workspaceList(),
    "workspace.create": (p) => ctx.sessionStore.workspaceCreate(p),
    "workspace.deletePreview": (p) => ctx.sessionStore.workspaceDeletePreview(p.id),
    "workspace.delete": async (p) => {
      if (!ctx.sessionStore.workspaceExists(p.id)) throw new Error("工作区不存在或已删除");
      for (const sid of ctx.sessionStore.workspaceSessionIds(p.id)) {
        // 关闭运行时失败（agent 未就绪/崩溃）不阻塞本地数据删除，与会话删除一致
        await ctx.agentHost.closeSession(sid).catch(() => undefined);
      }
      // 票 43：删除工作区连带删设备配置；先回收设备连接再落库
      const next = persistSettings({
        mcpServers: ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.id)),
      });
      ctx.mcp.syncDevices(next.mcpServers);
      ctx.sessionStore.deleteWorkspace(p.id);
      return {};
    },

    // ------------------------------------------------------------------
    // 记忆（ADR-0021：宿主介导写入）
    // ------------------------------------------------------------------
    "memory.list": (p) => ctx.sessionStore.memoryList(p.workspaceId),
    "memory.create": (p) => ctx.sessionStore.memoryCreate(p),
    "memory.update": (p) => ctx.sessionStore.memoryUpdate(p),
    "memory.delete": (p) => {
      ctx.sessionStore.memoryDelete(p.id);
      return {};
    },
    "memory.clearWorkspace": (p) => {
      ctx.sessionStore.memoryClearWorkspace(p.workspaceId);
      return {};
    },
    "memory.dismiss": (p) => {
      ctx.sessionStore.memoryCardSet(p.sessionId, p.rowId, "dismissed");
      return {};
    },

    // ------------------------------------------------------------------
    // 设置
    // ------------------------------------------------------------------
    "settings.get": () => ctx.getSettings(),
    "settings.set": (p) => persistSettings(p.patch),
    "model.test": async (p) => {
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
    },

    // ------------------------------------------------------------------
    // 技能包与市场
    // ------------------------------------------------------------------
    "pack.list": () => ctx.packs.list(),
    "pack.installFromDir": async () => {
      const res = await dialog.showOpenDialog({ title: "选择技能包目录（含 pack.json）", properties: ["openDirectory"] });
      if (res.canceled || res.filePaths.length === 0) return { ok: false, message: "已取消" };
      const dir = res.filePaths[0];
      if (!dir) return { ok: false, message: "已取消" };
      return ctx.packs.installFromDir(dir);
    },
    "pack.installFromGit": async (p) => await ctx.packs.installFromGit(p.url),
    "pack.uninstall": (p) => ctx.packs.uninstall(p.id),
    "market.list": () => ctx.marketEntries,

    // ------------------------------------------------------------------
    // 本地知识库（ADR-0013）
    // ------------------------------------------------------------------
    "archive.status": () => ctx.userArchive.status(),
    "archive.scanDir": async () => {
      const res = await dialog.showOpenDialog({ title: "选择要索引的资料目录", properties: ["openDirectory"] });
      if (res.canceled || res.filePaths.length === 0) return { added: 0, failed: 0, skipped: 0, messages: ["已取消"] };
      const dir = res.filePaths[0];
      if (!dir) return { added: 0, failed: 0, skipped: 0, messages: ["已取消"] };
      ctx.userArchive.setDir(dir);
      persistSettings({ archiveDir: dir });
      return await ctx.userArchive.scanDir();
    },
    "archive.rescan": async () => await ctx.userArchive.scanDir(),
    "archive.addFiles": async () => {
      const res = await dialog.showOpenDialog({
        title: "选择要索引的资料文件",
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "资料文档", extensions: ["docx", "pdf", "txt", "md"] }],
      });
      if (res.canceled || res.filePaths.length === 0) return { added: 0, failed: 0, skipped: 0, messages: ["已取消"] };
      let added = 0;
      let failed = 0;
      const messages: string[] = [];
      for (const file of res.filePaths) {
        const r = await ctx.userArchive.addFile(file);
        if (r.ok) added += 1;
        else {
          failed += 1;
          messages.push(`${path.basename(file)}：${r.message}`);
        }
      }
      return { added, failed, skipped: 0, messages };
    },
    "archive.removeDoc": (p) => {
      ctx.userArchive.removeDoc(p.docId);
      return ctx.userArchive.status();
    },

    // ------------------------------------------------------------------
    // 设备（票 43：按所选工作区解析；默认区没有设备）
    // ------------------------------------------------------------------
    "device.sensorLive": async (p) => await ctx.mcp.sensorLive(p.workspaceId),
    "device.cameraFrame": async (p) => await ctx.mcp.cameraFrame(p.workspaceId),
    "device.workspaces": () =>
      // 看板选择器只列已配置传感器的工作区（默认区没有设备，不在列表里）
      ctx
        .getSettings()
        .mcpServers.filter((s) => s.kind === "device" && s.id === "sensor" && s.enabled)
        .map((s) => s.workspaceId)
        .filter((id): id is string => Boolean(id))
        .filter((id, i, arr) => arr.indexOf(id) === i),
    "device.save": async (p) => {
      if (!ctx.sessionStore.workspaceExists(p.workspaceId)) throw new Error("工作区不存在");
      if (p.transport === "http" && !p.url?.trim()) throw new Error("请填写设备端点 URL");
      const server: McpServerSetting = {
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
      };
      const servers = [...ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.workspaceId && s.id === p.role)), server];
      const next = persistSettings({ mcpServers: servers });
      ctx.mcp.syncDevices(next.mcpServers);
      // 保存/重连都重置该角色连接（含失败态），再立刻试连一次把结果反馈给 UI（不写进提示词）
      ctx.mcp.resetDevice(p.workspaceId, p.role);
      if (server.enabled) await ctx.mcp.ensureWorkspaceDevices(p.workspaceId);
      // 工具在会话启动时注册：重开该工作区已打开的会话，让新设备进工具面与系统提示词
      await ctx.agentHost.refreshWorkspaceSessions(p.workspaceId);
      return { ok: true, devices: ctx.mcp.workspaceDevices(p.workspaceId), settings: next };
    },
    "device.delete": async (p) => {
      const next = persistSettings({
        mcpServers: ctx.getSettings().mcpServers.filter((s) => !(s.kind === "device" && s.workspaceId === p.workspaceId && s.id === p.role)),
      });
      ctx.mcp.syncDevices(next.mcpServers);
      await ctx.agentHost.refreshWorkspaceSessions(p.workspaceId);
      return { settings: next };
    },
    "session.devices": (p) => ctx.mcp.workspaceDevices(ctx.sessionStore.workspaceIdOf(p.sessionId)),

    // ------------------------------------------------------------------
    // 官方知识库（作物分区）
    // ------------------------------------------------------------------
    "kb.entities": (p) => {
      // 省略 crop 时按 rice（迁移期兼容旧调用），不跨作物混返回。
      const crop = p.crop ?? "rice";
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
    },
    "kb.meta": (p) => {
      const crop = p.crop ?? "rice";
      const ban = ctx.officialKb.banlist();
      return {
        banlistCount: ban.entries.length,
        banlistEffectiveFrom: ban.effectiveFrom,
        banlistSource: ban.source,
        seedVersion: ctx.officialKb.seedVersion(),
        crop,
      };
    },

    // ------------------------------------------------------------------
    // 诊断足迹（右栏数据看板，票 29：诊断数据版本语境可见）
    // ------------------------------------------------------------------
    "diagnosis.recent": () => ctx.sessionStore.recentDiagnoses(12),

    // ------------------------------------------------------------------
    // 第三方 MCP 服务器（票 06/24）
    // ------------------------------------------------------------------
    "mcp.save": (p) => {
      const servers = ctx.getSettings().mcpServers.filter((s) => s.id !== p.server.id);
      servers.push(p.server);
      const next = persistSettings({ mcpServers: servers });
      if (p.server.enabled) ctx.mcp.upsertGeneric(p.server);
      else ctx.mcp.remove(p.server.id);
      return { settings: next };
    },
    "mcp.delete": (p) => {
      const next = persistSettings({ mcpServers: ctx.getSettings().mcpServers.filter((s) => s.id !== p.id) });
      ctx.mcp.remove(p.id);
      return { settings: next };
    },
    "mcp.test": async (p) => {
      // 临时客户端：连上拿工具数即断开（不改常驻状态）
      const client = createMcpClient("probe", settingToMcpConfig(p.server), { requestTimeoutMs: Math.max(p.server.timeoutMs, 8000) });
      try {
        const tools = await client.connect();
        return { ok: true, message: `连接成功 · ${tools.length} 个工具` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      } finally {
        await client.close();
      }
    },
  };

  async function handle(cmd: string, params: unknown): Promise<unknown> {
    // 唯一校验 seam：生产（index.ts）与直接调 handler 的测试走同一条解析路径
    const parsed = parseR2mCommand(cmd, params);
    const fn = handlers[parsed.cmd] as (p: unknown) => Promise<unknown> | unknown;
    return await fn(parsed.params);
  }

  return { handle };
}

/** 每回合的 turnId（时间戳 + 随机后缀，避免同毫秒内并发碰撞）。 */
function newSessionTurnId(): string {
  return `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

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
