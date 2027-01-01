// @ts-nocheck
/**
 * 真实界面跑测驱动：通过 Chrome DevTools Protocol 操作正在运行的 Agshield Electron 界面。
 * - 建工作区、配虚拟设备、选作物包/工作区、粘贴图片、输入文字、发送、改名：全部走真实 UI DOM。
 * - 只读打开 agri.db 仅用于把每轮完整行导出留档（不修改任何数据库记录）。
 * 用法：node test-cases/runs/_driver.mjs S01   或   node test-cases/runs/_driver.mjs ALL --resume
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { withUiLock } from "./ui-lock.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RUN_DIR = process.env.RUN_DIR ? resolve(process.env.RUN_DIR) : join(ROOT, "test-cases/runs/run-20261230-real");
// 会话标题后缀：同一场景重复跑测时区分批次，避免与既有同名会话冲突（UI 不允许重名）
const RUN_TAG = process.env.RUN_TAG ? `·${process.env.RUN_TAG}` : "";
const DB_PATH = process.env.AGRI_DB ?? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Agshield", "agri.db");
mkdirSync(RUN_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

async function getPageWsUrl() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9222/json/list");
      const pages = await res.json();
      const page = pages.find((p) => p.type === "page" && p.url.includes("renderer/index.html"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(1000);
  }
  throw new Error("找不到 Agshield 渲染页面");
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener("open", res, { once: true });
      this.ws.addEventListener("error", rej, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: r, reject: j } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) j(new Error(JSON.stringify(msg.error)));
        else r(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 120000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("页面执行异常: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { this.ws.close(); }
}

function withDb(fn) {
  const db = new DatabaseSync(DB_PATH, { open: true, readOnly: true });
  try { return fn(db); } finally { db.close(); }
}
const getSessionStatus = (id) => withDb((db) => db.prepare("SELECT status FROM session WHERE id = ?").get(id)?.status ?? null);
function readSessionRows(sessionId) {
  return withDb((db) => db.prepare("SELECT row_id, turn_id, kind, payload, created_at FROM session_row WHERE session_id = ? ORDER BY row_id").all(sessionId))
    .map((r) => ({ rowId: r.row_id, turnId: r.turn_id, kind: r.kind, createdAt: r.created_at, ...JSON.parse(r.payload) }));
}

async function waitFor(cdp, expr, timeoutMs = 30000, label = expr) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await cdp.eval(expr)) return true; } catch {}
    await sleep(500);
  }
  throw new Error(`等待超时: ${label}`);
}

const PAGE_HELPERS = `
// 合并补齐：并行 worker / 其它脚本可能已注入精简版 __t，这里覆盖同名成员，保证 clickBtn 等始终可用。
window.__t = Object.assign(window.__t || {}, {
  vis: (el) => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
  btnByText: (text, root) => [...(root || document).querySelectorAll('button')].find(b => window.__t.vis(b) && b.textContent.trim().includes(text)),
  exactBtn: (text, root) => [...(root || document).querySelectorAll('button')].find(b => window.__t.vis(b) && b.textContent.trim() === text),
  clickBtn: (text) => { const b = window.__t.btnByText(text); if (!b) return '未找到:'+text; b.click(); return 'ok'; },
});
true`;

async function setupPage(cdp) {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.eval(PAGE_HELPERS);
  await cdp.eval(`(() => { const b = document.querySelector('.settings-close'); if (b && window.__t.vis(b)) b.click(); return true; })()`);
  await sleep(300);
}

async function createWorkspaceViaUI(cdp, name, provinceFull) {
  await cdp.eval(`window.__t.clickBtn('新建工作区')`);
  await waitFor(cdp, `!!document.querySelector('.flyout input[placeholder="这块田的名字"]')`, 5000, "工作区弹层");
  await cdp.eval(`(() => {
    const fly = document.querySelector('.flyout');
    const el = fly.querySelector('input[placeholder="这块田的名字"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(name)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await cdp.eval(`document.querySelector('.flyout button.selrow')?.click()`);
  await sleep(300);
  await cdp.eval(`(() => {
    const fly = document.querySelector('.flyout');
    const item = [...fly.querySelectorAll('.poplist .pop-it')].find(el => window.__t.vis(el) && el.querySelector('.nm')?.textContent.trim() === ${JSON.stringify(provinceFull)});
    if (item) item.click();
    return !!item;
  })()`);
  await sleep(200);
  await cdp.eval(`window.__t.exactBtn('创建', document.querySelector('.flyout'))?.click()`);
  await waitFor(cdp, `!document.querySelector('.flyout.open')`, 10000, "工作区创建完成");
}

async function configureVirtualDevicesViaUI(cdp, wsName, roles) {
  await cdp.eval(`window.__t.clickBtn('设置')`);
  await waitFor(cdp, `!!document.querySelector('.settings-close') && window.__t.vis(document.querySelector('.settings-close'))`, 5000, "设置弹窗");
  await cdp.eval(`window.__t.exactBtn('传感器与摄像头', document.querySelector('.s-menu'))?.click()`);
  // 等该分项真正渲染出工作区下拉（并行负载下固定 500ms 不够）
  await waitFor(cdp, `!!document.querySelector('.s-body select.sel')`, 15000, "设备工作区下拉");
  const wsOption = await cdp.eval(`(() => {
    const sel = document.querySelector('.s-body select.sel');
    const opt = [...sel.options].find(o => o.textContent.includes(${JSON.stringify(wsName)}));
    if (!opt) return 'no-option:' + [...sel.options].map(o => o.textContent).join('|');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, opt.value);
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  if (wsOption !== "ok") throw new Error("设备配置找不到工作区选项: " + wsOption);
  await sleep(600);
  for (const role of roles) {
    const roleLabel = role === "sensor" ? "传感器" : "摄像头";
    const clicked = await cdp.eval(`(() => {
      const rows = [...document.querySelectorAll('.s-body .srow')];
      const r = rows.find(el => el.querySelector('.slab b')?.textContent.trim() === ${JSON.stringify(roleLabel)});
      const btn = [...r.querySelectorAll('button')].find(b => b.textContent.trim() === '添加' || b.textContent.trim() === '配置');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!clicked) throw new Error("找不到设备行: " + roleLabel);
    await sleep(300);
    await cdp.eval(`(() => {
      const f = document.querySelector('.sform');
      const vbtn = [...f.querySelectorAll('.seg button')].find(b => b.textContent.trim() === '虚拟设备');
      if (vbtn && !vbtn.classList.contains('on')) vbtn.click();
      return true;
    })()`);
    await sleep(200);
    await cdp.eval(`window.__t.exactBtn('保存', document.querySelector('.sform'))?.click()`);
    await sleep(2500);
    await waitFor(cdp, `!document.querySelector('.sform') || !document.querySelector('.sform .bp')?.disabled`, 20000, roleLabel + " 保存完成");
    log(`  已配置${roleLabel}虚拟设备`);
  }
  await cdp.eval(`document.querySelector('.settings-close')?.click()`);
  await sleep(400);
}

async function openDraftAndPick(cdp, packName, workspaceNameOrDefault) {
  await cdp.eval(`document.querySelector('button[title="新建对话"]')?.click()`);
  await sleep(600);
  await cdp.eval(`document.querySelector('button[title="选择作物技能包"]')?.click()`);
  await sleep(250);
  const okPack = await cdp.eval(`(() => {
    const wrap = document.querySelector('.pack-pick');
    const item = [...wrap.querySelectorAll('.plusmenu button')].find(b => window.__t.vis(b) && b.textContent.trim() === ${JSON.stringify(packName)});
    if (item) item.click();
    return !!item;
  })()`);
  if (!okPack) throw new Error("选择作物包失败: " + packName);
  await sleep(250);
  await cdp.eval(`document.querySelector('button[title="选择工作区"]')?.click()`);
  await sleep(250);
  const okWs = await cdp.eval(`(() => {
    const wrap = document.querySelector('.ws-pick');
    if (!wrap) return 'no-wrap';
    const target = ${workspaceNameOrDefault === null ? `"默认区"` : JSON.stringify(workspaceNameOrDefault)};
    const item = [...wrap.querySelectorAll('.pop-it')].find(b => window.__t.vis(b) && (target === "默认区" ? b.querySelector('.nm')?.textContent.trim() === "默认区" : b.querySelector('.nm')?.textContent.trim() === target));
    if (item) item.click();
    return !!item;
  })()`);
  if (!okWs || okWs === "no-wrap") throw new Error("选择工作区失败: " + workspaceNameOrDefault + " (" + okWs + ")");
  await sleep(300);
}

async function pasteImages(cdp, absImagePaths) {
  if (absImagePaths.length === 0) return;
  const payloads = absImagePaths.map((p) => ({ name: p.split(/[\\/]/).pop(), b64: readFileSync(p).toString("base64") }));
  await cdp.eval(`(async () => {
    const ta = document.querySelector('textarea[placeholder="描述症状，或上传叶片照片…"]');
    ta.focus();
    const dt = new DataTransfer();
    const items = ${JSON.stringify(payloads)};
    for (const it of items) {
      const bin = atob(it.b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      dt.items.add(new File([u8], it.name, { type: 'image/jpeg' }));
    }
    ta.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    return true;
  })()`);
  await waitFor(cdp, `document.querySelectorAll('.att .attchip.img').length >= ${absImagePaths.length}`, 20000, "图片附件入库");
}

async function typeAndSend(cdp, text, imageCount) {
  const taSel = `document.querySelector('textarea[placeholder="描述症状，或上传叶片照片…"]')`;
  await cdp.eval(`${taSel}.focus()`);
  // 清空可能残留的草稿文字（如上次失败重试）
  await cdp.eval(`(() => {
    const ta = ${taSel};
    if (!ta) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(100);
  await cdp.eval(`${taSel}.focus()`);
  await cdp.send("Input.insertText", { text });
  await sleep(200);
  const check = await cdp.eval(`({ len: ${taSel}.value.length, imgs: document.querySelectorAll('.att .attchip.img').length, disabled: document.querySelector('button.send')?.disabled })`);
  if (check.imgs !== imageCount) throw new Error(`发送前附件数不对: ${check.imgs} != ${imageCount}`);
  if (check.len !== text.length) throw new Error(`输入文字长度不符: ${check.len} != ${text.length}`);
  await cdp.eval(`document.querySelector('button.send').click()`);
}

async function waitTurnDone(cdp, sessionId, turnId, startTs, timeoutMs = 20 * 60 * 1000) {
  const t0 = Date.now();
  let sawStreaming = false;
  while (Date.now() - t0 < 60000) {
    const st = getSessionStatus(sessionId);
    const btnStop = await cdp.eval(`!!document.querySelector('button.send.stop')`);
    if (st === "streaming" || btnStop) { sawStreaming = true; break; }
    await sleep(500);
  }
  while (Date.now() - t0 < timeoutMs) {
    const st = getSessionStatus(sessionId);
    const btnStop = await cdp.eval(`!!document.querySelector('button.send.stop')`);
    if (btnStop) sawStreaming = true;
    if ((st === "idle" || st === "error") && !btnStop && (sawStreaming || Date.now() - startTs > 15000)) {
      const n1 = readSessionRows(sessionId).length;
      await sleep(3000);
      const n2 = readSessionRows(sessionId).length;
      if (n1 === n2 && getSessionStatus(sessionId) === st) return { durationMs: Date.now() - t0, status: st };
    }
    await sleep(2000);
  }
  throw new Error(`第 ${turnId} 轮超时`);
}

const PROV_MAP = { 河南: "河南省", 山东: "山东省", 江苏: "江苏省", 吉林: "吉林省", 河北: "河北省", 江西: "江西省", 湖南: "湖南省" };

async function renameSessionViaMenu(cdp, sessionId, newTitle) {
  await cdp.eval(`document.querySelector('button[title="新建对话"]')?.click()`);
  await sleep(800);
  const curTitle = withDb((db) => db.prepare("SELECT title FROM session WHERE id = ?").get(sessionId)?.title);
  if (!curTitle) return;
  // 展开所有分组
  await cdp.eval(`(() => { document.querySelectorAll('.grp.folded .grp-h').forEach(b => b.click()); return true; })()`);
  await sleep(400);
  const found = await cdp.eval(`(() => {
    const btns = [...document.querySelectorAll('button.session[data-session-id="' + ${JSON.stringify(sessionId)} + '"]')].filter(b => window.__t.vis(b));
    const b = btns[0];
    if (!b) return false;
    const row = b.closest('.session-row');
    row.querySelector('button[title="重命名 / 导出 / 删除"]')?.click();
    return true;
  })()`);
  if (!found) return;
  await sleep(300);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('.ctxmenu button')].find(x => window.__t.vis(x) && x.textContent.trim() === '重命名…'); if (b) b.click(); return true; })()`);
  await sleep(300);
  await cdp.eval(`(() => {
    const dlg = document.querySelector('.dlg-ov input');
    if (!dlg) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(dlg, ${JSON.stringify(newTitle)});
    dlg.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('.dlg-ov button')].find(x => x.textContent.trim() === '保存' || x.textContent.trim() === '确定'); if (b) b.click(); return true; })()`);
  await sleep(500);
}

function buildMarkdownTranscript(scene, sessionId, runLog) {
  const rows = readSessionRows(sessionId);
  const out = [
    `# ${scene.id} — ${scene.title}`,
    "",
    `- sessionId: \`${sessionId}\``,
    `- 作物包: \`${scene.cropPack}\``,
    `- 工作区设定: ${scene.workspace.mode === "default" ? "默认区" : scene.workspace.name + "（" + scene.workspace.province + "）"}`,
    `- 工作区实际配置: ${JSON.stringify(runLog.resolvedWorkspace ?? null)}`,
    `- 模型: ${runLog.model ?? "默认模型（见 settings.json）"}`,
    `- 跑测时间: ${runLog.startedAt}`,
    `- 你在应用里查看：打开 Agshield 左侧栏「${runLog.finalTitle}」`,
    "",
    "> 下面完整收录每轮用户消息、图片资产 ID、工具调用及返回（截断到 6000 字/次）、助手全部正文段（含状态）和诊断/防治卡全文。",
  ];
  const turns = new Map();
  for (const r of rows) {
    if (!turns.has(r.turnId)) turns.set(r.turnId, []);
    turns.get(r.turnId).push(r);
  }
  let n = 0;
  for (const [tid, rs] of turns) {
    n++;
    const turnMeta = runLog.turns[n - 1];
    out.push(`\n---\n\n## 第 ${n} 轮（${turnMeta ? (turnMeta.durationMs / 1000).toFixed(1) + "s，状态 " + turnMeta.sessionStatus : ""}）\n`);
    for (const r of rs) {
      if (r.kind === "userInput") {
        out.push(`**用户**：${r.text}\n`);
      } else if (r.kind === "imageAsset") {
        out.push(`> [图片资产 ${r.assetId}] (${r.mimeType || ""})\n`);
      } else if (r.kind === "toolCall") {
        out.push(`<details><summary>工具调用：${r.toolName}（${r.isError ? "错误" : "完成"}，${r.durationMs ?? "?"}ms）</summary>\n\n入参：\n\`\`\`json\n${JSON.stringify(r.args, null, 2)}\n\`\`\`\n\n返回：\n\`\`\`\n${String(r.output ?? "").slice(0, 6000)}\n\`\`\`\n</details>\n`);
      } else if (r.kind === "assistantText") {
        out.push(`**助手${r.status && r.status !== "done" ? `（${r.status}${r.errorMessage ? ": " + r.errorMessage : ""}）` : ""}**：\n\n${r.text || "（空）"}\n`);
      } else if (r.kind === "diagnosis") {
        out.push(`> **诊断卡**（完整字段见 JSON）：\n\`\`\`json\n${JSON.stringify(r, null, 2)}\n\`\`\`\n`);
      } else if (r.kind === "preventionPlan") {
        out.push(`> **防治卡**（完整字段见 JSON）：\n\`\`\`json\n${JSON.stringify(r, null, 2)}\n\`\`\`\n`);
      } else {
        out.push(`> [${r.kind}] \`\`\`json\n${JSON.stringify(r, null, 2)}\n\`\`\`\n`);
      }
    }
  }
  return out.join("\n");
}

/** 通过侧栏把目标会话切为当前活动会话，并校验 DOM 中 active 会话标题与数据库一致。 */
async function ensureActiveSession(cdp, sessionId) {
  const title = withDb((db) => db.prepare("SELECT title FROM session WHERE id = ?").get(sessionId)?.title);
  if (!title) throw new Error("目标会话不存在: " + sessionId);
  const sel = `button.session[data-session-id="${sessionId}"]`;
  for (let attempt = 0; attempt < 3; attempt++) {
    // 展开全部分组（未折叠的不动），再点目标会话
    await cdp.eval(`(() => { document.querySelectorAll('.grp.folded .grp-h').forEach(b => b.click()); return true; })()`);
    await sleep(300);
    const clicked = await cdp.eval(`(() => {
      const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => window.__t.vis(x));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!clicked) throw new Error("侧栏找不到目标会话: " + title.slice(0, 30));
    await sleep(700);
    const active = await cdp.eval(`document.querySelector('button.session.active')?.getAttribute('data-session-id') ?? null`);
    if (active === sessionId) return;
    // 侧栏可能未刷新（会话列表异步），稍等再试
    await sleep(500);
  }
  throw new Error("无法切换到目标会话: " + title.slice(0, 30));
}

async function waitUserRowLanded(sessionId, text, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const rows = readSessionRows(sessionId);
    if (rows.some((r) => r.kind === "userInput" && r.text === text)) return;
    await sleep(400);
  }
  // 找一下消息实际落到哪去了，给出诊断信息
  const wrong = withDb((db) => db.prepare("SELECT session_id, row_id FROM session_row WHERE kind = 'userInput' AND json_extract(payload, '$.text') = ? ORDER BY row_id DESC LIMIT 1").get(text));
  throw new Error(`消息未落入目标会话 ${sessionId}；实际落点：${wrong ? wrong.session_id + "#" + wrong.row_id : "未找到"}`);
}

async function runScenario(cdp, id) {
  const idx = JSON.parse(readFileSync(join(ROOT, "test-cases/index.json"), "utf8"));
  const entry = idx.scenarios.find((s) => s.id === id || s.id.startsWith(id));
  if (!entry) throw new Error("未找到场景 " + id);
  const scenePath = join(ROOT, "test-cases", entry.file);
  const sceneDir = dirname(scenePath);
  const scene = JSON.parse(readFileSync(scenePath, "utf8"));
  const sceneOutDir = join(RUN_DIR, scene.id);
  mkdirSync(sceneOutDir, { recursive: true });
  log(`\n========== 开始 ${scene.id}（${scene.cropPack}） ==========`);
  await setupPage(cdp);

  // 中途续跑：若已有 session-id.txt 与 progress.json，则接续剩余轮次，不重建工作区/会话
  let sessionId = null;
  let runLog = null;
  let startTurn = 1;
  const sidFile = join(sceneOutDir, "session-id.txt");
  const progFile = join(sceneOutDir, "progress.json");
  if (existsSync(sidFile) && existsSync(progFile)) {
    sessionId = readFileSync(sidFile, "utf8").trim();
    runLog = JSON.parse(readFileSync(progFile, "utf8"));
    startTurn = runLog.turns.length + 1;
    log(`  续跑：会话 ${sessionId}，已完成 ${runLog.turns.length} 轮，从第 ${startTurn} 轮继续`);
  }

  if (!sessionId) {
    let wsNameForDraft = null;
    if (scene.workspace.mode === "workspace") {
      const provFull = PROV_MAP[scene.workspace.province] ?? scene.workspace.province;
      await withUiLock(() => createWorkspaceViaUI(cdp, scene.workspace.name, provFull), { label: `${scene.id} 建工作区` });
      const wsRow = withDb((db) => db.prepare("SELECT id, province FROM workspace WHERE name = ? ORDER BY created_at DESC LIMIT 1").get(scene.workspace.name));
      global.__lastWs = wsRow;
      if (scene.workspace.devices?.sensor || scene.workspace.devices?.camera) {
        const roles = [];
        if (scene.workspace.devices?.sensor) roles.push("sensor");
        if (scene.workspace.devices?.camera) roles.push("camera");
        await withUiLock(() => configureVirtualDevicesViaUI(cdp, scene.workspace.name, roles), { label: `${scene.id} 配设备` });
      }
      wsNameForDraft = scene.workspace.name;
    }
    const packName = scene.cropPack === "builtin-rice" ? "水稻" : scene.cropPack === "builtin-maize" ? "玉米" : "小麦";
    await withUiLock(() => openDraftAndPick(cdp, packName, wsNameForDraft), { label: `${scene.id} 草稿页` });
    runLog = { scenarioId: scene.id, title: scene.title, cropPack: scene.cropPack, workspace: scene.workspace, resolvedWorkspace: global.__lastWs ?? null, startedAt: new Date().toISOString(), sessionId: null, model: "待填", turns: [] };
    global.__lastWs = null;
  }

  let prevMaxRowId = sessionId ? (readSessionRows(sessionId).at(-1)?.rowId ?? 0) : 0;

  for (const t of scene.turns) {
    if (t.turn < startTurn) continue;
    const t0 = Date.now();
    const imgs = t.images.map((p) => resolve(sceneDir, p));
    log(`--- ${scene.id} 第 ${t.turn} 轮（图 ${imgs.length} 张）: ${t.user.slice(0, 36)}`);

    await withUiLock(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (sessionId) await ensureActiveSession(cdp, sessionId);
        try {
          await pasteImages(cdp, imgs);
          break;
        } catch (e) {
          if (attempt === 2) throw e;
          log(`  粘贴图片超时，重试（第 ${attempt + 2} 次）`);
          // 清掉可能的半成品附件，重新切回目标会话再贴
          await cdp.eval(`(() => { document.querySelectorAll('.att .attchip .x').forEach(b => b.click()); return true; })()`);
          await sleep(400);
        }
      }
      await typeAndSend(cdp, t.user, imgs.length);
      // 发送后新会话要立刻抓到 sessionId，否则后续轮次不知道切到哪个会话
      if (!sessionId) {
        for (let i = 0; i < 40; i++) {
          const row = withDb((db) => db.prepare("SELECT id FROM session WHERE created_at >= ? ORDER BY created_at DESC LIMIT 1").get(t0 - 10000));
          if (row) { sessionId = row.id; break; }
          await sleep(250);
        }
        if (!sessionId) throw new Error("第 1 轮发送后未找到会话");
        runLog.sessionId = sessionId;
        writeFileSync(join(sceneOutDir, "session-id.txt"), sessionId, "utf8");
        log(`  会话已建立: ${sessionId}`);
      }
    }, { label: `${scene.id} 第${t.turn}轮发送` });


    await waitUserRowLanded(sessionId, t.user);

    const res = await waitTurnDone(cdp, sessionId, t.turn, t0);
    const allRows = readSessionRows(sessionId);
    const newRows = allRows.filter((r) => r.rowId > prevMaxRowId);
    prevMaxRowId = allRows.at(-1)?.rowId ?? prevMaxRowId;

    const texts = newRows.filter((r) => r.kind === "assistantText").map((r) => ({ text: r.text, status: r.status }));
    const toolRows = newRows.filter((r) => r.kind === "toolCall");
    const tools = toolRows.map((r) => r.toolName);
    const rowKinds = newRows.map((r) => r.kind);
    const exp = t.expected;
    // expected.tools 现为 {tool, match?, soft?}：match 里的每个键都是「调用参数须包含的键值」（query 只要求关键词命中，
    // 其余键精确匹配）；soft:true 的条目不记为缺失，只记 note（模型可选择不出卡/先追问的轮次）。
    const toolMatches = (spec) => toolRows.some((r) => {
      if (r.toolName !== spec.tool) return false;
      const args = r.args ?? {};
      for (const [k, v] of Object.entries(spec.match ?? {})) {
        const got = args[k];
        if (got === undefined || got === null) return false;
        if (k === "query") {
          // 查询词：至少命中一个「词」（按空格/顿号拆），且要求覆盖主词（第一段）或任一词
          const want = Array.isArray(v) ? v : String(v).split(/[\s、，,]+/).filter(Boolean);
          const gotStr = String(got);
          if (!want.some((w) => gotStr.includes(String(w)))) return false;
        } else if (Array.isArray(v)) {
          if (!(Array.isArray(got) ? got : [got]).some((x) => String(x).includes(String(v[0])))) return false;
        } else if (String(got) !== String(v)) return false;
      }
      return true;
    });
    const expectedTools = (exp.tools ?? []).map((x) => (typeof x === "string" ? { tool: x } : x));
    const hardTools = expectedTools.filter((x) => !x.soft);
    const softTools = expectedTools.filter((x) => x.soft);
    const item = {
      turn: t.turn, user: t.user, images: t.images, durationMs: res.durationMs, sessionStatus: res.status,
      missingExpectedTools: hardTools.filter((x) => !toolMatches(x)).map((x) => x.tool),
      softExpectedToolsNotCalled: softTools.filter((x) => !toolMatches(x)).map((x) => x.tool),
      missingExpectedRows: (exp.rows ?? []).filter((x) => !rowKinds.includes(x)),
      forbiddenToolCallsHit: (exp.forbidden ?? []).filter((f) => f.startsWith("tool:") && tools.includes(f.slice(5))),
      assistantTexts: texts.map((x) => x.text),
      assistantStatuses: texts.map((x) => x.status),
      rowKinds, toolsCalled: tools,
    };
    runLog.turns.push(item);
    writeFileSync(join(sceneOutDir, "progress.json"), JSON.stringify(runLog, null, 2), "utf8");
    log(`  完成第 ${t.turn} 轮：${(res.durationMs / 1000).toFixed(1)}s，状态=${res.status}，工具=[${tools.join(",")}]`);
    await sleep(1000);
  }

  const finalTitle = `【${scene.id.slice(0, 3)}】${scene.title}${RUN_TAG}`;
  runLog.finalTitle = finalTitle;
  await withUiLock(() => renameSessionViaMenu(cdp, sessionId, finalTitle), { label: `${scene.id} 改名` });

  writeFileSync(join(sceneOutDir, "completed.json"), JSON.stringify(runLog, null, 2), "utf8");
  writeFileSync(join(sceneOutDir, "rows.json"), JSON.stringify(readSessionRows(sessionId), null, 2), "utf8");
  writeFileSync(join(sceneOutDir, "transcript.md"), buildMarkdownTranscript(scene, sessionId, runLog), "utf8");
  log(`========== ${scene.id} 跑完 ==========`);
}

async function main() {
  const arg = process.argv[2] ?? "ALL";
  const resume = process.argv.includes("--resume");
  const cdp = new CDP(await getPageWsUrl());
  await cdp.ready;
  const idx = JSON.parse(readFileSync(join(ROOT, "test-cases/index.json"), "utf8"));
  const targets = arg === "ALL" ? idx.scenarios.map((s) => s.id) : arg.split(",");
  for (const id of targets) {
    const entry = idx.scenarios.find((s) => s.id === id || s.id.startsWith(id));
    const outFile = join(RUN_DIR, entry.id, "completed.json");
    if (resume && existsSync(outFile)) { log(`跳过已完成 ${entry.id}`); continue; }
    try {
      await runScenario(cdp, id);
    } catch (e) {
      log(`场景 ${id} 出错：`, e.message);
      writeFileSync(join(RUN_DIR, entry.id + ".error.txt"), String(e.stack || e), "utf8");
      await setupPage(cdp);
    }
  }
  cdp.close();
  log("跑测结束");
}

main().catch((e) => { console.error(e); process.exit(1); });
