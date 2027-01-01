// pnpm build 后运行 pnpm --filter @agri/desktop test:ui。真实 preload、renderer，内存 MessagePort 服务。
import electron from "electron";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import fc from "fast-check";
import { settingsSchema } from "@agri/domain";


const dist = resolve(import.meta.dirname, "../dist");
const fixture = {
  "app.info": { platform: "win32" },
  "pack.list": [{ id: "rice", name: "水稻", crop: "水稻", official: true }],
  "session.list": [{ id: "s", title: "观察", cropPackName: "水稻", cropPackId: "rice", workspaceId: null, updatedAt: 1 }],
  "session.open": { status: "idle", rows: [
    { kind: "userInput", rowId: 1, turnId: "t", createdAt: 1, text: "问题", assetIds: [] },
    { kind: "assistantText", rowId: 2, turnId: "t", createdAt: 2, text: "回答", status: "done" },
  ] },
  "kb.meta": null,
  "archive.status": { docs: [] },
};

// 由 Node 在 Electron 退出后回收 Chromium 仍占用的临时配置目录。
if (!process.versions.electron) {
  const profile = mkdtempSync(resolve(tmpdir(), "agshield-ui-"));
  try {
    const run = spawnSync(electron, [import.meta.filename, profile], { stdio: "inherit", windowsHide: true, timeout: 90000 });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow, ipcMain, MessageChannelMain } = electron;
  app.setPath("userData", process.argv[2]);
  ipcMain.on("request-service-port", ({ sender }) => {
    const { port1, port2 } = new MessageChannelMain();
    port1.on("message", ({ data: { id, cmd, params } }) => {
      if (cmd === "settings.set") Object.assign(fixture["settings.get"], params.patch);
      const result = cmd === "settings.set" ? fixture["settings.get"] : fixture[cmd] ?? [];
      port1.postMessage({ t: "res", id, ok: true, result });
    });
    port1.start();
    sender.postMessage("service-port", null, [port2]);
  });

  void app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, frame: false, webPreferences: {
      preload: resolve(dist, "preload/index.cjs"), backgroundThrottling: false, sandbox: true,
    } });
    win.webContents.on("console-message", (_, info) => { if (info.level === "error") console.error(info.message); });
    let status = 0;
    try {
      await fc.assert(fc.asyncProperty(fc.integer({ min: 1024, max: 1680 }), fc.integer({ min: 640, max: 1000 }),
        fc.constantFrom("light", "dark"), fc.integer({ min: 260, max: 640 }), async (width, height, theme, pane) => {
          fixture["settings.get"] = settingsSchema.parse({ theme });
          win.setContentSize(width, height);
          await win.loadFile(resolve(dist, "renderer/index.html"));
          await win.webContents.executeJavaScript(`localStorage.setItem('agri.ui.sideWidth', '475');localStorage.setItem('agri.ui.paneWidth', '${pane}')`);
          await win.loadFile(resolve(dist, "renderer/index.html"));
          await win.webContents.executeJavaScript(`(${checkLayout})(${JSON.stringify(theme)})`);
        }), { numRuns: 8, examples: [[1024, 640, "dark", 260], [1440, 920, "light", 640]], endOnFailure: true });
      console.log("Electron UI properties passed");
    } catch (err) {
      console.error(err);
      status = 1;
    } finally {
      win.destroy();
      app.exit(status);
    }
  });
}

async function checkLayout(theme) {
  const find = (selector) => document.querySelector(selector);
  const rect = (selector) => find(selector).getBoundingClientRect();
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  const wait = async (selector, visible = true) => {
    for (let i = 0; i < 100; i++) {
      if (Boolean(find(selector)) === visible) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error("等待界面超时 " + selector + " " + document.body.innerText.slice(0, 80));
  };
  const click = async (selector, target, visible) => {
    find(selector).click();
    await wait(target, visible);
  };
  const inside = (selector) => {
    const r = rect(selector);
    check(r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, selector + " 超出视口");
  };
  const controls = () => check(document.querySelectorAll(".win-dots").length === 1 && getComputedStyle(find(".win-dots")).position === "fixed", "320b69f 窗控唯一");
  await wait(".model-setup");
  controls();
  check(document.documentElement.dataset.theme === theme, "fe48b50 首屏主题");
  check(rect(".col-side").width === 274, "33d4fb0 重启恢复左栏宽度");
  const bar = getComputedStyle(find(".model-setup"));
  check(Number(bar.zIndex) > Number(getComputedStyle(find(".hero-field")).zIndex), "c0db234 引导条层级");
  check(bar.backgroundColor.startsWith("rgb("), "412dcb5 实底引导条");
  const hover = Array.from(document.styleSheets).flatMap((sheet) => Array.from(sheet.cssRules)).find((rule) => rule.selectorText === ".model-setup:hover");
  check(hover?.style.borderColor === "var(--border-strong)", "5774475 悬停中性边框");
  check(getComputedStyle(find(".session")).alignItems === "center" && !find(".ctxmenu"), "36d7246 会话图标及菜单初态");
  await click(".session-actions", ".ctxmenu");
  await click(".brand", ".ctxmenu", false);
  await click("[title='展开右栏工作台']", ".tab.active");
  await click(".tab.active .x", ".col-pane", false);
  await click("[title='展开右栏工作台']", ".tab.active[title='新标签页']");
  await click(".newtab button", ".tab.active[title='数据看板']");
  await click(".tab-add", ".tab:not(.active)");
  const narrow = find(".col-pane").clientWidth <= 510;
  check((getComputedStyle(find(".tab:not(.active) span:not(.ic)")).display === "none") === narrow, "1a74099 非激活标签");
  if (!narrow) check(rect(".titlebar").height === rect(".pane-head").height, "9f20198 标题栏对齐");
  await click(".pane-tb-right button", ".col-pane", false);
  await click(".ghost-add", ".flyout.open");
  await click(".flyout .selrow", ".flyout .dd.open");
  inside(".flyout .poplist");
  await click(".flyout .x", ".flyout", false);
  await click(".me-btn", ".settings.open");
  controls();
  await click(".sdd button", "body > .sdd-menu");
  inside(".sdd-menu");
  await click(".sdd-item", ".sdd-menu", false);
  await click(".s-item:last-child", ".about-mark");
  check(find(".about-mark").src.endsWith("favicon.png"), "a194252 关于页图标");
  await click(".settings-close", ".settings.open", false);
  await click(".nav-item:nth-child(2)", ".kb-view");
  controls();
  await click(".nav-item:nth-child(3)", ".market-view");
  const content = rect(".market-inner");
  const market = rect(".market-view");
  check(Math.abs(content.left + content.right - market.left - market.right) < 18, "e5b54d2 市场内容居中");
  await click(".session", "[aria-label='没帮助'] .ic");
  controls();
  await click("[aria-label='没帮助']", "[aria-label='没帮助'].on");
}
