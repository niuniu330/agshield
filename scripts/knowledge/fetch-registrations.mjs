/**
 * ICAMA 登记/标签的缓存与在线小样本脚本。
 *
 * 模式：
 *  1) 离线：默认读取 `.cache/icama_detail_test.html` + `.cache/icama_tagview_test.bin`（前序人工样本），
 *     解析成交付用的 `.cache/parsed/icama.json`（registrations + labels）。
 *  2) 在线小样本（`--live`）：按作物检索登记列表（POST，每作物 1 页 20 条，不翻全库）、对前 N 条
 *     打开详情与标签页。所有请求都是普通匿名浏览器式请求；不绕验证码、不登录；
 *     任一请求失败 → 记录失败项并以非零退出码结束，不静默跳过。
 *
 * 用法：
 *   node scripts/knowledge/fetch-registrations.mjs                 # 离线解析缓存样本
 *   node scripts/knowledge/fetch-registrations.mjs --live --limit 3  # 在线小样本（写缓存 + 解析）
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cacheFile, DEFAULT_CACHE_DIR, parseArgs, readText, writeJson } from "./lib/util.mjs";
import { parseLabelPage, parseRegistrationDetail, toRegistrationEntries } from "./parse-icama.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) knowledge-base-source-check";
const BASE = "https://www.icama.cn/BasicdataSystem/pesticideRegistration";
const CROPS = { rice: "水稻", wheat: "小麦", maize: "玉米" };

const args = parseArgs(process.argv.slice(2));
const cacheDir = args["cache-dir"] ?? DEFAULT_CACHE_DIR;
mkdirSync(cacheDir, { recursive: true });

async function fetchText(url, init) {
  const res = await fetch(url, {
    ...init,
    headers: { "user-agent": UA, referer: `${BASE}/queryselect.do`, ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`HTTP ${res.status} ${url}`);
  if (!/<html|<!doctype/i.test(text.slice(0, 500))) throw new Error(`响应非 HTML（${url}）`);
  return text;
}

function parseListRows(html) {
  const rows = [];
  const re = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = re.exec(html))) {
    const row = m[1];
    if (!/viewpd/.test(row)) continue;
    const id = (/_viewpd\('([0-9a-f]{32})'\)/.exec(row) ?? [])[1] ?? null;
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      c[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    );
    if (!id || cells.length < 5) continue;
    rows.push({
      id,
      registrationNo: cells[0],
      productName: cells[1],
      category: cells[2],
      formulation: cells[3],
      content: cells[4],
      validUntil: cells[5] ?? null,
      registrant: cells[6] ?? null,
    });
  }
  return rows;
}

async function fetchLive(limit) {
  const liveDir = path.join(cacheDir, "icama-live");
  mkdirSync(liveDir, { recursive: true });
  const failures = [];
  const results = {};
  for (const [crop, label] of Object.entries(CROPS)) {
    // 1) 列表页（POST 表单，匿名、一页 20 条）
    let listHtml;
    try {
      const body = new URLSearchParams({ pageNo: "1", pageSize: "20", zwmc: label, fuzzy: "2" });
      listHtml = await fetchText(`${BASE}/queryselect.do`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://www.icama.cn" },
        body,
      });
      writeFileSync(path.join(liveDir, `list-${crop}.html`), listHtml);
    } catch (err) {
      failures.push({ crop, step: "list", message: err.message });
      continue;
    }
    const rows = parseListRows(listHtml).slice(0, limit);
    if (rows.length === 0) {
      // 列表页返回登录/检索壳（无 viewpd 行）→ 显式失败，不算成功；不绕过站点要求的会话/表单校验
      failures.push({
        crop,
        step: "list",
        message: `POST queryselect.do 返回 ${listHtml.length} 字节检索壳、无登记行（站点要求完整表单/会话，自动获取失败）；请人工在浏览器查询后把详情/标签页放入缓存`,
      });
      continue;
    }
    results[crop] = [];
    for (const r of rows) {
      try {
        const detailHtml = await fetchText(`${BASE}/viewpd.do?id=${r.id}`);
        writeFileSync(path.join(liveDir, `detail-${r.registrationNo}.html`), detailHtml);
        const labelHtml = await fetchText(`${BASE}/tagview.do?pdno=${encodeURIComponent(r.registrationNo)}`);
        writeFileSync(path.join(liveDir, `label-${r.registrationNo}.html`), labelHtml);
        const detail = parseRegistrationDetail(detailHtml);
        const lab = parseLabelPage(labelHtml);
        results[crop].push({ row: r, detail, label: lab });
      } catch (err) {
        failures.push({ crop, registrationNo: r.registrationNo, step: "detail/label", message: err.message });
      }
    }
  }
  const emptyCrops = Object.keys(CROPS).filter((c) => !(results[c]?.length > 0) && !failures.some((f) => f.crop === c));
  for (const c of emptyCrops) failures.push({ crop: c, step: "list", message: "列表解析为 0 行（未报错但无数据）" });
  return { results, failures };
}

function buildOfflineParsed() {
  const detailFile = cacheFile(cacheDir, "icama_detail_test.html");
  const labelFile = cacheFile(cacheDir, "icama_tagview_test.bin");
  if (!existsSync(detailFile) || !existsSync(labelFile)) {
    return { labels: [], registrations: [], failures: [{ step: "cache", message: `缺缓存：${detailFile} 或 ${labelFile}` }] };
  }
  const detail = parseRegistrationDetail(readText(detailFile));
  const label = parseLabelPage(readText(labelFile));
  if (!detail.registrationNo || !label.registrationNo || detail.registrationNo !== label.registrationNo) {
    return {
      labels: [label],
      registrations: [],
      failures: [
        {
          step: "consistency",
          message: `详情证号 ${detail.registrationNo} 与标签证号 ${label.registrationNo} 不一致，不输出登记记录`,
        },
      ],
    };
  }
  const registrations = toRegistrationEntries(detail, label, {
    clue: "rice",
    evidenceFile: "icama_detail_test.html + icama_tagview_test.bin",
  });
  return { labels: [label], registrations, failures: [] };
}

let parsed;
let extra = {};
if (args.live) {
  const limit = Number(args.limit ?? 3);
  const { results, failures } = await fetchLive(limit);
  const registrations = [];
  const labels = [];
  for (const [crop, arr] of Object.entries(results)) {
    for (const it of arr) {
      labels.push({ crop, ...it.label });
      registrations.push(
        ...toRegistrationEntries(it.detail, it.label, { clue: crop, evidenceFile: `icama-live/*-${it.row.registrationNo}.html` }),
      );
    }
  }
  parsed = { labels, registrations, failures };
  extra = { live: { cropLimit: limit, results: Object.fromEntries(Object.entries(results).map(([c, a]) => [c, a.map((x) => x.row.registrationNo)])) } };
} else {
  parsed = buildOfflineParsed();
}

const out = args.out && args.out !== true ? args.out : cacheFile(cacheDir, "parsed/icama.json");
writeJson(out, {
  generatedAt: new Date().toISOString(),
  sourceId: "ICAMA-registration",
  evidence: {
    detailSample: "icama_detail_test.html",
    labelSample: "icama_tagview_test.bin",
  },
  ...extra,
  labels: parsed.labels,
  registrations: parsed.registrations,
  failures: parsed.failures,
});
console.log(`icama registrations=${parsed.registrations.length} labels=${parsed.labels.length} failures=${parsed.failures.length}`);
for (const f of parsed.failures) console.error(`  [failure] ${f.step} ${f.crop ?? ""} ${f.registrationNo ?? ""}: ${f.message}`);
if (parsed.failures.length) process.exit(1);
