/**
 * 主进程入口（票 02/03）：单实例单窗口、agri-asset:// 协议、MessagePort RPC、
 * 启动顺序 = sqlite/迁移 → 窗口（并行）→ agent spawn + 握手 → 就绪。
 */
import { app, BrowserWindow, ipcMain, nativeImage, protocol, dialog, shell, MessageChannelMain } from "electron";
import path from "node:path";
import { existsSync, readFileSync, statSync, createReadStream, appendFileSync } from "node:fs";
import { Readable } from "node:stream";
import { readFile, stat } from "node:fs/promises";
import {
  KB_CROPS,
  envelopeSchema,
  parseR2mCommand,
  parseR2mResult,
  type M2rEventMessage,
  type PickedImageResult,
  type MarketEntry,
} from "@agri/domain";
import { resolveDirs, shardDir, type AppDirs } from "./paths.js";
import { getKv, openDb, openOfficialDb, openUserArchiveDb, type Db } from "./db.js";
import { loadSettings } from "./settings.js";
import { createSettingsModule } from "./settings-module.js";
import * as assets from "./assets.js";
import { McpHost } from "./mcp-host.js";
import { AgentHost } from "./agent-host.js";
import { setAgentLogPath } from "./agent-log.js";
import { initOfficialKb } from "./kb/official.js";
import { UserArchive } from "./kb/user.js";
import { createPackStore, type PackStore } from "./packs.js";
import { createSessionStore } from "./session-store.js";
import { createWorkspaceLifecycle } from "./workspace-lifecycle.js";
import { createHandlers, type MainContext } from "./handlers.js";

let win: BrowserWindow | null = null;
let extraKbDbs: Db[] = [];

// 未捕获异常兜底：写日志而不是弹崩溃对话框（票 03 fog「崩溃排查」）
process.on("uncaughtException", (err) => {
  try {
    const dirs = (globalThis as { __agriDirs?: AppDirs }).__agriDirs;
    if (dirs) appendFileSync(path.join(dirs.logs, "main.log"), `[${new Date().toISOString()}] uncaughtException: ${err.stack ?? err.message}
`, "utf8");
  } catch { /* 忽略 */ }
});
process.on("unhandledRejection", (reason) => {
  mainLog(`unhandledRejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});
// 优雅/主动退出会触发 exit（被外部 TerminateProcess 强杀则不触发：main.log 无 exit 行 + 无 before-quit 即可判定为外部终止）
process.on("exit", (code) => {
  mainLog(`process exit code=${code}`);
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
  const thumbnail = path.join(dirs.thumbs, `${sha}.jpg`);
  const preview = url.searchParams.has("thumb") && existsSync(thumbnail);
  const file = preview ? thumbnail : path.join(shardDir(dirs.assets, sha), sha);
  if (!existsSync(file)) return new Response("not found", { status: 404 });
  const stat = statSync(file);
  const row = db.raw.prepare("SELECT mime FROM asset WHERE id = ?").get(sha) as { mime: string } | undefined;
  const mime = preview ? "image/jpeg" : row?.mime ?? "application/octet-stream";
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
  // 应用图标：与左上角品牌叶子一致（assets/icon/icon-256.png）
  const iconFile = path.join(appAssetsDir(), "icon", "icon-256.png");
  win = new BrowserWindow({
    width: 1160,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: "Agshield",
    ...(existsSync(iconFile) ? { icon: nativeImage.createFromPath(iconFile) } : {}),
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
  win.webContents.on("console-message", (ev) => {
    const e = ev as unknown as { level?: unknown; message?: unknown; sourceId?: unknown; lineNumber?: unknown };
    mainLog(`renderer console[${String(e.level ?? "")}] ${String(e.message ?? "")} (${String(e.sourceId ?? "")}:${String(e.lineNumber ?? "")})`);
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    mainLog(`renderer gone: ${JSON.stringify(details)}`);
  });
  win.webContents.on("unresponsive", () => {
    mainLog("renderer unresponsive");
  });
  win.webContents.on("responsive", () => {
    mainLog("renderer responsive");
  });
  win.on("close", () => {
    mainLog("window close event");
  });
  win.on("closed", () => {
    mainLog("window closed event");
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
  const env = envelopeSchema.safeParse(data);
  if (!env.success) {
    const id = data && typeof data === "object" && "id" in data && typeof data.id === "number" ? data.id : null;
    if (id !== null) port.postMessage({ t: "res", id, ok: false, error: { code: "invalid", message: "信封不合法" } });
    return;
  }
  if (env.data.t !== "req") return;
  let cmd: string;
  let params: unknown;
  try {
    const parsed = parseR2mCommand(env.data.cmd, env.data.params);
    cmd = parsed.cmd;
    params = parsed.params;
  } catch (err) {
    port.postMessage({ t: "res", id: env.data.id, ok: false, error: { code: "invalid", message: err instanceof Error ? err.message : String(err) } });
    return;
  }
  mainLog(`cmd ${cmd}`);
  try {
    const raw = await handlers?.(cmd, params);
    const result = parseR2mResult(cmd, raw);
    port.postMessage({ t: "res", id: env.data.id, ok: true, result });
  } catch (err) {
    mainLog(`cmd ${cmd} 失败：${err instanceof Error ? err.message : String(err)}`);
    port.postMessage({ t: "res", id: env.data.id, ok: false, error: { code: "error", message: err instanceof Error ? err.message : String(err) } });
  }
}

function sendToRenderer(evt: M2rEventMessage): void {
  rendererPort?.postMessage({ t: "evt", evt });
}

// Windows 任务栏需要显式 AppUserModelID 才会使用窗口图标（Electron 文档约定）
if (process.platform === "win32") app.setAppUserModelId("com.agshield.app");

app.whenReady().then(async () => {
  const dirs = resolveDirs(app.getPath("userData"), appAssetsDir());
  (globalThis as { __agriDirs?: AppDirs }).__agriDirs = dirs;
  setAgentLogPath(path.join(dirs.logs, "agent.log"));

  // main 独占的四件（票 03 §2）：agri.db、MCP 连接、YOLO worker、资产文件
  const db = openDb(dirs);
  (globalThis as { __agriDb?: Db }).__agriDb = db;
  // 票 44：本地知识库与官方知识库替身各自独立数据库文件（物理分开）
  const officialDb = openOfficialDb(dirs);
  const archiveDb = openUserArchiveDb(dirs);
  extraKbDbs = [officialDb, archiveDb];
  assets.initAssets(dirs, db);

  const initialSettings = loadSettings(dirs.settings);

  const knowledgeDir = path.join(appAssetsDir(), "knowledge");
  const officialKb = initOfficialKb(knowledgeDir, officialDb);
  // 本地资料库的同义词扩展复用官方词库 seam（lexicon），不另读盘
  const userArchive = new UserArchive(archiveDb, initialSettings.archiveDir, () => officialKb.lexicon());
  // 票 44：旧主库本地索引不迁移；新库为空且保留了 archiveDir 时后台重扫一次
  if (initialSettings.archiveDir && !getKv(archiveDb, "archive_last_scan")) {
    void userArchive.scanDir().catch((err) => mainLog(`archive rescan failed: ${err instanceof Error ? err.message : String(err)}`));
  }
  const packs: PackStore = createPackStore(dirs, KB_CROPS.map((crop) => path.join(appAssetsDir(), "packs", crop)));
  const marketEntries: MarketEntry[] = (() => {
    try {
      const raw = JSON.parse(readFileSync(path.join(appAssetsDir(), "market.json"), "utf8")) as { entries?: MarketEntry[] };
      return raw.entries ?? [];
    } catch {
      return [] as MarketEntry[];
    }
  })();

  protocol.handle("agri-asset", (req) => serveAsset(req));

  const mcp = new McpHost(dirs, (s) => {
    mainLog(`mcp ${s.serverId}: ${s.status}${s.message ? " — " + s.message : ""}`);
    sendToRenderer({ type: "mcp", ...s });
  });
  let agentHostRef: AgentHost | null = null;
  const settingsModule = createSettingsModule({
    file: dirs.settings,
    initial: initialSettings,
    mcp,
    agentHost: () => agentHostRef,
  });
  void mcp.start(settingsModule.get().mcpServers);

  const sessionStore = createSessionStore({ db, packs });
  const agentEntry = path.resolve(import.meta.dirname, "../agent/index.js");
  const agentHost = new AgentHost(agentEntry, sessionStore, mcp, officialKb, userArchive, () => settingsModule.get(), {
    sendToRenderer,
    onAgentStatus(status, message) {
      sendToRenderer({ type: "agent", status, message });
    },
  });
  agentHostRef = agentHost;

  const workspaces = createWorkspaceLifecycle({
    store: sessionStore,
    settings: settingsModule,
    closeSession: (sid) => agentHost.closeSession(sid),
  });

  const ctx: MainContext = {
    dirs,
    db,
    settings: settingsModule,
    workspaces,
    agentHost,
    sessionStore,
    mcp,
    officialKb,
    userArchive,
    packs,
    marketEntries,
    getAppVersion: () => app.getVersion(),
  };
  const { handle } = createHandlers(ctx);
  handlers = handle;

  createWindow(dirs);
  agentHost.start();

  // preload 三件（票 02 Q6）：pickImage / onServicePort / revealUserData
  ipcMain.handle("pick-image", async () => {
    const res = await dialog.showOpenDialog({
      title: "选择图像",
      filters: [{ name: "图像", extensions: ["jpg", "jpeg", "png", "webp", "bmp"] }],
      properties: ["openFile", "multiSelections"],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const out: PickedImageResult[] = [];
    for (const file of res.filePaths.slice(0, 4)) {
      const name = path.basename(file);
      let bytes: Buffer;
      try {
        if ((await stat(file)).size > 20 * 1024 * 1024) throw new Error("图片超过 20MB");
        bytes = await readFile(file);
      } catch (err) {
        out.push({ status: "error", name, error: `读取文件失败：${err instanceof Error ? err.message : String(err)}` });
        continue;
      }
      // 按文件头识别真实格式：扩展名改名或 WebP/BMP 不能再被误标成 JPEG
      const mime = assets.sniffImageMime(bytes);
      if (mime === "application/octet-stream") {
        out.push({ status: "error", name, error: "不是可识别的图像文件（支持 PNG / JPEG / WebP / BMP）" });
        continue;
      }
      const stored = assets.storeUpload(bytes, mime);
      if (stored) {
        out.push({
          status: "ok",
          assetId: stored.id,
          mimeType: stored.mimeType,
          width: stored.width,
          height: stored.height,
          sizeBytes: stored.sizeBytes,
        });
      } else {
        // nativeImage 不解码 WebP/BMP：交给渲染层用 Chromium 解码并转成 PNG/JPEG 回传入库
        out.push({ status: "transcode", name, mimeType: mime, dataBase64: bytes.toString("base64") });
      }
    }
    if (res.filePaths.length > 4) out.push({ status: "error", name: "其余照片", error: "每次最多选择 4 张" });
    return out;
  });
  ipcMain.on("request-service-port", () => {
    mainLog("renderer 请求服务端口，开始转移 MessagePort");
    if (!win) return;
    const { port1, port2 } = new MessageChannelMain();
    rendererPort?.close();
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
    else if (cmd === "maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
    else if (cmd === "close") win.close();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(dirs);
  });
});

app.on("window-all-closed", () => {
  mainLog("window-all-closed → app.quit()");
  app.quit();
});

app.on("before-quit", (e) => {
  mainLog("before-quit");
  // 优雅退出：MCP 子进程树回收（票 03 §7）+ db 关闭
  e.preventDefault();
  try {
    const db = (globalThis as { __agriDb?: Db }).__agriDb;
    db?.close();
    for (const extra of extraKbDbs) extra.close();
  } catch {
    /* 忽略 */
  }
  app.exit(0);
});
