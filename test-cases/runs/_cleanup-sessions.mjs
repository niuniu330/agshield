// @ts-nocheck
/**
 * 清理指定会话（走真实 UI：会话菜单 → 删除 → 确认弹窗）。
 * 用法：node test-cases/runs/_cleanup-sessions.mjs "会话标题片段1,片段2"
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";

const DB_PATH = process.env.AGRI_DB ?? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Agshield", "agri.db");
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
          reject(new Error("CDP 超时"));
        }
      }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("页面执行异常: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result?.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

const titles = (process.argv[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (titles.length === 0) {
  console.error("用法：node _cleanup-sessions.mjs '标题片段1,片段2'");
  process.exit(1);
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const targetIds = [];
for (const frag of titles) {
  const rows = db.prepare("SELECT id, title, status FROM session WHERE title LIKE ? ORDER BY created_at DESC").all(`%${frag}%`);
  for (const r of rows) {
    log("待删除会话", r.id, JSON.stringify(r.title), r.status);
    targetIds.push(r);
  }
}
db.close();

const cdp = new CDP(await getPageWsUrl());
await cdp.ready;
await cdp.eval(`
window.__t = window.__t || {
  vis: (el) => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
  btnByText: (text, root) => [...(root || document).querySelectorAll('button')].find(b => window.__t.vis(b) && b.textContent.trim().includes(text)),
  exactBtn: (text, root) => [...(root || document).querySelectorAll('button')].find(b => window.__t.vis(b) && b.textContent.trim() === text),
};
true`);

for (const t of targetIds) {
  await cdp.eval(`document.querySelector('button[title="新建对话"]')?.click()`);
  await sleep(700);
  await cdp.eval(`(() => { document.querySelectorAll('.grp.folded .grp-h').forEach(b => b.click()); return true; })()`);
  await sleep(300);
  const opened = await cdp.eval(`(() => {
    const btns = [...document.querySelectorAll('button.session')].filter(b => window.__t.vis(b));
    const b = btns.find(x => x.textContent.includes(${JSON.stringify(t.title.slice(0, 8))}));
    if (!b) return false;
    const row = b.closest('.session-row');
    row.querySelector('button[title="重命名 / 导出 / 删除"]')?.click();
    return true;
  })()`);
  if (!opened) {
    log("未找到会话按钮，跳过", t.id);
    continue;
  }
  await sleep(300);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('.ctxmenu button')].find(x => window.__t.vis(x) && x.textContent.trim() === '删除…'); if (b) b.click(); return true; })()`);
  await sleep(400);
  const confirmed = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('.dlg-ov button')].find(x => window.__t.vis(x) && (x.textContent.trim() === '删除' || x.textContent.trim() === '确定'));
    if (b) { b.click(); return true; }
    return false;
  })()`);
  log("已删除", t.id, confirmed ? "(确认)" : "(未出现确认按钮)");
  await sleep(600);
}
cdp.close();
log("清理结束");
