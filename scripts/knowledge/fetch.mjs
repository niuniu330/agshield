/**
 * 下载/缓存工具。只写 `.scratch/official-knowledge-base/.cache/`（ADR-0019：官方原文不进仓）。
 *
 * 设计约束：
 *  - 使用 Node 内置 fetch，无第三方依赖；不处理验证码，不模拟登录，不改 UA 规避反爬。
 *  - 任一目标失败（网络错误 / 非 200 / 响应不是预期的 HTML/PDF）→ 明确列出失败项并以非零退出码结束。
 *  - 已存在缓存文件默认跳过（`--refresh` 强制重下），避免覆盖前序任务已核验的原件。
 *  - 人工临时缓存：任何脚本都不要求文件由本脚本下载；把原件放到 .cache（按 source.cacheFiles 命名）即可解析。
 *
 * 用法：
 *   node scripts/knowledge/fetch.mjs                # 只检查/补齐 DOWNLOADABLE 中缺失的 HTML（不覆盖已有缓存）
 *   node scripts/knowledge/fetch.mjs --refresh      # 强制重下
 *   node scripts/knowledge/fetch.mjs --probe icama  # 探测某源的匿名可达性
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_CACHE_DIR, parseArgs, sha256 } from "./lib/util.mjs";
import { DOWNLOADABLE, SOURCE_BY_ID } from "./sources.mjs";

const UA = "Mozilla/5.0 (knowledge-base-source-check; non-browser fetch)";
const args = parseArgs(process.argv.slice(2));
const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
mkdirSync(cacheDir, { recursive: true });

function targetCacheName(item) {
  const source = SOURCE_BY_ID[item.id];
  if (source) {
    const preferred = source.cacheFiles?.[0];
    if (preferred) return preferred;
  }
  return `${item.id}.html`;
}

function looksLikeHtml(text) {
  const head = text.slice(0, 2000).toLowerCase();
  return head.includes("<!doctype html") || head.includes("<html") || head.includes("<script");
}

async function fetchOne(item) {
  const name = targetCacheName(item);
  const file = `${cacheDir}/${name}`;
  const { existsSync } = await import("node:fs");
  if (!args.refresh && existsSync(file)) {
    return { id: item.id, url: item.url, file: name, ok: true, skipped: "cached" };
  }
  try {
    const res = await fetch(item.url, {
      method: "GET",
      redirect: "follow",
      headers: { "user-agent": UA, accept: item.accept === "pdf" ? "application/pdf,*/*" : "text/html,*/*" },
      signal: AbortSignal.timeout(30_000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString("utf8");
    const html = item.accept !== "pdf" && looksLikeHtml(text);
    if (res.status !== 200) {
      return {
        id: item.id,
        url: item.url,
        file: name,
        ok: false,
        error: `HTTP ${res.status}（${res.statusText || "non-200"}）；未写入缓存`,
      };
    }
    if (item.accept !== "pdf" && !html) {
      return {
        id: item.id,
        url: item.url,
        file: name,
        ok: false,
        error: `响应非 HTML（${buf.length} 字节，开头 ${JSON.stringify(text.slice(0, 60))}），疑为反爬/跳转页；未写入缓存`,
      };
    }
    writeFileSync(file, buf);
    return { id: item.id, url: item.url, file: name, ok: true, bytes: buf.length, sha256: sha256(buf) };
  } catch (err) {
    return {
      id: item.id,
      url: item.url,
      file: name,
      ok: false,
      error: `网络/超时错误：${err?.name === "TimeoutError" ? "30s 超时" : (err?.message ?? String(err))}；未写入缓存`,
    };
  }
}

if (args.probe) {
  const target = DOWNLOADABLE.find((d) => d.id.toLowerCase().includes(String(args.probe).toLowerCase()));
  if (!target) {
    console.error(`未找到探测目标「${args.probe}」；可选：${DOWNLOADABLE.map((d) => d.id).join(", ")}`);
    process.exit(2);
  }
  const r = await fetchOne(target);
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}

const results = [];
for (const item of DOWNLOADABLE) {
  if (item.probeOnly && !args.probe) continue;
  results.push(await fetchOne(item));
}
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? (r.skipped ? "SKIP" : "OK  ") : "FAIL"} ${r.id} -> ${r.file}${r.error ? ` (${r.error})` : ""}`);
}
if (failed.length > 0) {
  console.error(`\n${failed.length} 个源自动获取失败。不绕过限制：请人工从官方页面下载原件放入临时缓存目录：\n  ${cacheDir}`);
  for (const f of failed) console.error(`  - ${f.id}: ${f.url} → 放置为 ${f.file}`);
  process.exit(1);
}
