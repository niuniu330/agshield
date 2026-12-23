/**
 * 主进程入口（票 02/03）：单实例单窗口、agri-asset:// 协议、MessagePort RPC、
 * 启动顺序 = sqlite/迁移 → 窗口（并行）→ agent spawn + 握手 → 就绪。
 */
import { app, BrowserWindow, ipcMain, protocol, dialog, shell, MessageChannelMain } from "electron";
import path from "node:path";
import { existsSync, readFileSync, statSync, createReadStream, copyFileSync, mkdirSync, appendFileSync } from "node:fs";
import { Readable } from "node:stream";
import {
  PROTOCOL_VERSION,
  resolveModelConfig,
  type SettingsDoc,
  type MarketEntry,
  type RowDelta,
} from "@agri/domain";
import { resolveDirs, shardDir, type AppDirs } from "./paths.js";
import { openDb, type Db } from "./db.js";
import { loadSettings, saveSettings } from "./settings.js";
import * as assets from "./assets.js";
import { initYolo, detectorStatus } from "./yolo/host.js";
import { McpHost } from "./mcp-host.js";
import { AgentHost, setAgentLogPath } from "./agent-host.js";
import { initOfficialKb } from "./kb/official.js";
import { UserArchive } from "./kb/user.js";
import { createPackStore, type PackStore } from "./packs.js";
import { createHandlers, seedBuiltinDetector, type MainContext } from "./handlers.js";

let win: BrowserWindow | null = null;

// 未捕获异常兜底：写日志而不是弹崩溃对话框（票 03 fog「崩溃排查」）
process.on("uncaughtException", (err) => {
  try {
    const dirs = (globalThis as { __agriDirs?: AppDirs }).__agriDirs;
    if (dirs) appendFileSync(path.join(dirs.logs, "main.log"), `[${new Date().toISOString()}] uncaughtException: ${err.stack ?? err.message}
`, "utf8");
  } catch { /* 忽略 */ }
});
let rendererPort: Electron.MessagePortMain | null = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

// 协议注册必须在 ready 前（票 02 Q7：URL 只有内容哈希 ⇒ 路径授权漏洞整类不存在）
protocol.registerSchemesAsPrivileged([
  { scheme: "agri-asset", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

function appAssetsDir(): string {
  // dist/main/index.js → 仓库根 /assets（distmain 上溯四级）；可用 AGRI_ASSETS_DIR 覆盖
  return process.env["AGRI_ASSETS_DIR"] ?? path.resolve(import.meta.dirname, "../../../..", "assets");
}

async function serveAsset(req: Request): Promise<Response> {
  // URL 形如 agri-asset://asset.<sha256>/<sha256>（standard scheme 会补 host）
  const url = new URL(req.url);
  const sha = (url.hostname + url.pathname).replace(/[^0-9a-f]/g, "").slice(0, 64);
  if (!/^[0-9a-f]{64}$/.test(sha)) return new Response("bad asset id", { status: 400 });
  const dirs = (globalThis as { __agriDirs?: AppDirs }).__agriDirs;
  const db = (globalThis as { __agriDb?: Db }).__agriDb;
  if (!dirs || !db) return new Response("not ready", { status: 503 });
  const file = path.join(shardDir(dirs.assets, sha), sha);
  if (!existsSync(file)) return new Response("not found", { status: 404 });
  const stat = statSync(file);
  const row = db.raw.prepare("SELECT mime FROM asset WHERE id = ?").get(sha) as { mime: string } | undefined;
  const mime = row?.mime ?? "application/octet-stream";
  const range = req.headers.get("range");
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (start <= end) {
        return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
          status: 206,
          headers: {
            "content-type": mime,
            "content-range": `bytes ${start}-${end}/${stat.size}`,
            "accept-ranges": "bytes",
            "content-length": String(end - start + 1),
          },
        });
      }
    }
  }
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: { "content-type": mime, "content-length": String(stat.size), "accept-ranges": "bytes" },
  });
}

function createWindow(dirs: AppDirs): BrowserWindow {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    title: "农业诊断工作台",
    backgroundColor: "#f5f5f6",
    autoHideMenuBar: true,
    // 无边框融入（原型 win-dots 设计）：隐藏系统标题栏，内容延伸到顶，窗口控制自绘（票 02 Q6 扩展）
    titleBarStyle: "hidden",
    webPreferences: {
      preload: path.resolve(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  win.setMenuBarVisibility(false);
  const devUrl = process.env["VITE_DEV_SERVER_URL"];
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.resolve(import.meta.dirname, "../renderer/index.html"));
  }
  win.webContents.on("did-finish-load", () => {
    mainLog("renderer did-finish-load");
    // 自绘窗控的初态（ZCode 模式：订阅后拉一次，避免较晚返回的初态覆盖事件）
    try {
      win?.webContents.send("win-state", { maximized: win.isMaximized() });
    } catch {
      /* 忽略 */
    }
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    mainLog(`renderer did-fail-load code=${code} desc=${desc} url=${url}`);
  });
  win.webContents.on("console-message", (_e, level, message, line, source) => {
    mainLog(`renderer console[${level}] ${message} (${source}:${line})`);
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    mainLog(`renderer gone: ${JSON.stringify(details)}`);
  });
  win.on("closed", () => {
    win = null;
  });
  // 最大化状态广播（自绘按钮的 □/❐ 图标切换）
  const sendWinState = (): void => {
    try {
      win?.webContents.send("win-state", { maximized: win.isMaximized() });
    } catch {
      /* 窗口已关 */
    }
  };
  win.on("maximize", sendWinState);
  win.on("unmaximize", sendWinState);
  void dirs;
  return win;
}

let handlers: ReturnType<typeof createHandlers>["handle"] | null = null;

function mainLog(message: string): void {
  try {
    const dirs = (globalThis as { __agriDirs?: AppDirs }).__agriDirs;
    if (!dirs) return;
    appendFileSync(path.join(dirs.logs, "main.log"), `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {
    /* 日志失败不抛 */
  }
}

async function handlePortMessage(data: unknown, port: Electron.MessagePortMain): Promise<void> {
  const env = data as { t?: string; id?: number; cmd?: string; params?: unknown };
  if (!env || env.t !== "req" || typeof env.id !== "number" || typeof env.cmd !== "string") return;
  mainLog(`cmd ${env.cmd}`);
  try {
    const result = (await handlers?.(env.cmd, env.params)) as unknown;
    port.postMessage({ t: "res", id: env.id, ok: true, result });
  } catch (err) {
    mainLog(`cmd ${env.cmd} 失败：${err instanceof Error ? err.message : String(err)}`);
    port.postMessage({ t: "res", id: env.id, ok: false, error: { code: "error", message: err instanceof Error ? err.message : String(err) } });
  }
}

function sendToRenderer(evt: Record<string, unknown>): void {
  rendererPort?.postMessage({ t: "evt", evt });
}

app.whenReady().then(async () => {
  const dirs = resolveDirs(app.getPath("userData"), appAssetsDir());
  (globalThis as { __agriDirs?: AppDirs }).__agriDirs = dirs;
  setAgentLogPath(path.join(dirs.logs, "agent.log"));

  // main 独占的四件（票 03 §2）：agri.db、MCP 连接、YOLO worker、资产文件
  const db = openDb(dirs);
  (globalThis as { __agriDb?: Db }).__agriDb = db;
  assets.initAssets(dirs, db);

  const settingsHolder: { current: SettingsDoc } = { current: loadSettings(dirs.settings) };
  const persistSettings = () => saveSettings(dirs.settings, settingsHolder.current);

  const knowledgeDir = path.join(appAssetsDir(), "knowledge");
  const officialKb = initOfficialKb(knowledgeDir, db);
  const userArchive = new UserArchive(db, settingsHolder.current.archiveDir);
  const packs: PackStore = createPackStore(dirs, path.join(appAssetsDir(), "packs", "rice"));
  const marketEntries: MarketEntry[] = (() => {
    try {
      const raw = JSON.parse(readFileSync(path.join(appAssetsDir(), "market.json"), "utf8")) as { entries?: MarketEntry[] };
      return raw.entries ?? [];
    } catch {
      return [] as MarketEntry[];
    }
  })();

  initYolo(dirs);
  seedBuiltinDetector(dirs);

  protocol.handle("agri-asset", (req) => serveAsset(req));

  const mcp = new McpHost(dirs, (s) => {
    mainLog(`mcp ${s.serverId}: ${s.status}${s.message ? " — " + s.message : ""}`);
    sendToRenderer({ type: "mcp", ...s });
  });
  void mcp.start(settingsHolder.current.mcpServers);

  const agentEntry = path.resolve(import.meta.dirname, "../agent/index.js");
  const agentHost = new AgentHost(agentEntry, db, mcp, officialKb, userArchive, {
    sendToRenderer,
    persistRows(sessionId, deltas) {
      const upsert = db.raw.prepare(
        "INSERT INTO session_row (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, row_id) DO UPDATE SET payload=excluded.payload",
      );
      for (const d of deltas) {
        upsert.run(sessionId, d.row.rowId, d.row.turnId, d.row.kind, JSON.stringify(d.row), d.row.createdAt);
      }
      if (deltas.length > 0) {
        db.raw.prepare("UPDATE session SET updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
      }
    },
    persistUsage(sessionId, turnId, usage, model) {
      db.raw
        .prepare("INSERT INTO model_usage (session_id, turn_id, model, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(sessionId, turnId, model, usage.promptTokens, usage.completionTokens, Date.now());
    },
    setSessionStatus(sessionId, status, errorMessage) {
      db.raw.prepare("UPDATE session SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), sessionId);
      void errorMessage;
    },
    sessionContext(sessionId) {
      const row = db.raw.prepare("SELECT crop_pack_id, workspace_id FROM session WHERE id = ?").get(sessionId) as
        | { crop_pack_id: string; workspace_id: string | null }
        | undefined;
      if (!row) return undefined;
      const pack = packs.byId(row.crop_pack_id);
      return {
        workspaceId: row.workspace_id,
        crop: pack?.crop ?? "",
        detector: pack?.detector ?? null,
        mapping: pack?.detector?.classes ?? [],
        model: resolveModelConfig(settingsHolder.current)?.model ?? "",
      };
    },
    onAgentStatus(status, message) {
      sendToRenderer({ type: "agent", status, message });
    },
  });

  const ctx: MainContext = {
    dirs,
    db,
    getSettings: () => settingsHolder.current,
    setSettings: (doc) => {
      settingsHolder.current = doc;
    },
    saveSettings: persistSettings,
    agentHost,
    mcp,
    officialKb,
    userArchive,
    packs,
    marketEntries,
    getAppVersion: () => app.getVersion(),
    refreshSettings: () => settingsHolder.current,
  };
  const { handle, buildSessionInit } = createHandlers(ctx);
  agentHost.rebuildInitProvider = (sessionId) => {
    try {
      return buildSessionInit(ctx, sessionId);
    } catch {
      return null;
    }
  };
  // 装饰一层：settings 变化后重读、检测器导入后广播状态
  handlers = async (cmd, params) => {
    const result = await handle(cmd, params);
    if (cmd === "settings.set" || cmd === "memory.setEnabled" || cmd === "archive.scanDir") {
      settingsHolder.current = loadSettings(dirs.settings);
    }
    if (cmd === "detector.importFromDialog") {
      sendToRenderer({ type: "detector", status: detectorStatus(packs.builtin()?.detector ?? null) });
    }
    return result;
  };

  createWindow(dirs);
  agentHost.start();

  // preload 四件（票 02 Q6）：pickImage / onServicePort / revealUserData / appMeta
  ipcMain.handle("pick-image", async () => {
    const res = await dialog.showOpenDialog({
      title: "选择图像",
      filters: [{ name: "图像", extensions: ["jpg", "jpeg", "png", "webp", "bmp"] }],
      properties: ["openFile", "multiSelections"],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const out: Array<{ assetId: string; mimeType: string; width?: number; height?: number; sizeBytes: number; detection?: { boxes: number } }> = [];
    const pack = packs.builtin();
    const { detectAndAttach } = await import("./yolo/host.js");
    for (const file of res.filePaths.slice(0, 4)) {
      const bytes = readFileSync(file);
      const mime = file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      const stored = assets.storeAsset(bytes, mime, "upload");
      // 上传瞬间检测（票 03 §4 入口一）；结果只喂 LLM 不展示（存 payload）
      const detection = await detectAndAttach(stored.id, pack?.detector ?? null);
      const det = assets.getDetectionPayload(stored.id);
      out.push({
        assetId: stored.id,
        mimeType: stored.mimeType,
        width: stored.width,
        height: stored.height,
        sizeBytes: stored.sizeBytes,
        detection: det ? { boxes: det.boxes } : detection ? { boxes: detection.boxes.length } : undefined,
      });
    }
    return out;
  });
  ipcMain.on("request-service-port", () => {
    mainLog("renderer 请求服务端口，开始转移 MessagePort");
    if (!win) return;
    const { port1, port2 } = new MessageChannelMain();
    rendererPort = port1;
    port1.on("message", (e: Electron.MessageEvent) => void handlePortMessage(e.data, port1));
    port1.start();
    win.webContents.postMessage("service-port", null, [port2]);
    // 连接建立后全量重发当前状态（启动期发出的事件渲染层还没接）
    setTimeout(() => {
      sendToRenderer({ type: "agent", status: agentHost.status() });
      for (const s of mcp.statusList()) {
        sendToRenderer({ type: "mcp", ...s });
      }
      sendToRenderer({ type: "detector", status: detectorStatus(packs.builtin()?.detector ?? null) });
    }, 50);
  });
  ipcMain.handle("reveal-user-data", () => {
    void shell.openPath(app.getPath("userData"));
    return {};
  });
  // 无边框窗口的系统控制（原型 win-dots：最小化/最大化还原/关闭）
  ipcMain.on("win-control", (_e, cmd: string) => {
    if (!win) return;
    if (cmd === "minimize") win.minimize();
    else if (cmd === "maximize") (win.isMaximized() ? win.unmaximize() : win.maximize());
    else if (cmd === "close") win.close();
  });
  ipcMain.handle("app-meta", () => ({
    version: app.getVersion(),
    platform: process.platform,
    protocolVersion: PROTOCOL_VERSION,
    dataDir: app.getPath("userData"),
  }));

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(dirs);
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("before-quit", (e) => {
  // 优雅退出：MCP 子进程树回收（票 03 §7）+ db 关闭
  e.preventDefault();
  try {
    const db = (globalThis as { __agriDb?: Db }).__agriDb;
    db?.close();
  } catch {
    /* 忽略 */
  }
  app.exit(0);
});
