/**
 * web_search 传输适配器（票 17 / ADR-0017）：SearXNG（默认 degoog / 自建）优先、Exa 免费 MCP 兜底。
 * 工具契约住 tools.ts；这里只负责出口、结果解析与 SSRF 简化守卫。
 */
export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  /** 来源分级（结果标注，仅提示可信度，不拦截）。 */
  source?: { grade: "official" | "reprint" | "unknown"; label: string };
}

export interface WebSearchOutcome {
  results: WebSearchHit[];
  failures: string[];
}

const DEFAULT_SEARXNG_BASE = "https://degoog.org";
const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
/** 单个出口超时（毫秒）：出口 403/无响应时快速失败，不让整轮等 3 秒以上。 */
const ENGINE_TIMEOUT_MS = 6000;
/** 出口熔断：连续失败达阈值后，在冷却期内直接跳过该出口（避免每次查询都白等）。 */
const BREAKER_THRESHOLD = 2;
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000;

interface BreakerState {
  failures: number;
  openUntil: number;
}
const breakers = new Map<string, BreakerState>();

function withTimeout(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("搜索出口超时")), ms);
  const onAbort = (): void => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** 来源分级：官方/科研一级来源 vs 转载/聚合站点；模型据此判断可信度（仅提示，不拦截）。 */
const FIRST_PARTY_HOSTS = [
  "gov.cn", "edu.cn", "ac.cn", "org.cn", "moa.gov.cn", "agri.cn", "icama.cn",
  "eppo.int", "fao.org", "ipm.ucanr.edu", "cropprotectionnetwork.org", "irri.org",
  "cnki.net", "chinagrisci.com", "openstd.samr.gov.cn", "vipplant.com",
];
const REPRINT_HINTS = ["toutiao.com", "163.com", "qq.com", "sohu.com", "sina.", "baijiahao", "zhihu.com", "douyin", "kuaishou", "xiaohongshu"];

export function gradeSource(url: string): { grade: "official" | "reprint" | "unknown"; label: string } {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { grade: "unknown", label: "来源未知" };
  }
  if (FIRST_PARTY_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) return { grade: "official", label: "官方/学术来源" };
  if (REPRINT_HINTS.some((d) => host.includes(d))) return { grade: "reprint", label: "转载/自媒体（需核对原始出处）" };
  return { grade: "unknown", label: "第三方站点" };
}

async function searxngSearch(baseUrl: string, query: string, limit: number, signal?: AbortSignal): Promise<WebSearchHit[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`搜索出口 HTTP ${res.status}`);
  const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string" && r.url.length > 0)
    .slice(0, limit)
    .map((r) => ({ title: r.title ?? r.url ?? "", url: r.url ?? "", snippet: (r.content ?? "").slice(0, 400) }));
}

/** Exa 免费 MCP 兜底：streamable-HTTP，免 key（票 26 实证 3/3）。 */
async function exaMcpSearch(query: string, limit: number, signal?: AbortSignal): Promise<WebSearchHit[]> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const call = async (body: Record<string, unknown>): Promise<unknown> => {
    const res = await fetch(EXA_MCP_URL, { method: "POST", headers, body: JSON.stringify(body), signal });
    if (!res.ok) throw new Error(`Exa MCP HTTP ${res.status}`);
    const contentType = res.headers.get("content-type") ?? "";
    const text = await res.text();
    if (contentType.includes("text/event-stream")) {
      for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        try {
          const parsed = JSON.parse(t.slice(5).trim()) as { id?: number; result?: unknown; error?: { message?: string } };
          if (parsed.error) throw new Error(parsed.error.message);
          if (parsed.result !== undefined) return parsed.result;
        } catch (e) {
          if (e instanceof SyntaxError) continue;
          throw e;
        }
      }
      throw new Error("Exa MCP SSE 无结果");
    }
    const parsed = JSON.parse(text) as { result?: unknown; error?: { message?: string }; id?: number };
    if (parsed.error) throw new Error(parsed.error.message);
    return parsed.result;
  };
  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agshield", version: "0.1.0" } } });
  await call({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => undefined);
  const tools = (await call({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })) as { tools?: Array<{ name: string }> } | undefined;
  const toolName = tools?.tools?.find((t) => /search/i.test(t.name))?.name ?? "web_search";
  const result = (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: toolName, arguments: { query, numResults: limit } } })) as
    | { content?: Array<{ type: string; text?: string }> }
    | undefined;
  const text = result?.content?.map((c) => c.text ?? "").join("\n") ?? "";
  // Exa 返回 "Title: ...\nURL: ...\nHighlights: ..." 文本块 —— 轻解析
  const out: WebSearchHit[] = [];
  const blocks = text.split(/\n(?=Title:)/g);
  for (const block of blocks) {
    const title = /Title:\s*(.+)/.exec(block)?.[1]?.trim();
    const url = /URL:\s*(\S+)/.exec(block)?.[1]?.trim();
    if (title && url) {
      // 摘要从 URL 行之后开始，避免输出里 URL 重复出现
      const afterUrl = block.slice(block.indexOf("URL:") + 4).replace(/^:\s*/, "");
      const nl = afterUrl.indexOf("\n");
      const snippet = (nl >= 0 ? afterUrl.slice(nl + 1) : "").trim();
      out.push({ title, url, snippet: snippet.slice(0, 400) });
    }
  }
  return out.slice(0, limit);
}

/** SSRF 简化守卫（票 26：~20 行）：结果 URL 只允许 http(s) 公网地址。 */
function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname;
    if (/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|::1|\[)/i.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

/** 按优先级尝试出口，返回第一个非空结果；全部失败返回 failures（不静默）。 */
/** 出口是否处于熔断冷却期；冷却结束后放行一次（半开）。 */
function breakerOpen(name: string, now: number): boolean {
  const b = breakers.get(name);
  if (!b || b.openUntil <= now) return false;
  return true;
}

function noteOutcome(name: string, ok: boolean, now: number): void {
  const prev = breakers.get(name) ?? { failures: 0, openUntil: 0 };
  if (ok) {
    breakers.delete(name);
    return;
  }
  const failures = prev.failures + 1;
  breakers.set(name, { failures, openUntil: failures >= BREAKER_THRESHOLD ? now + BREAKER_COOLDOWN_MS : 0 });
}

export async function searchWeb(
  p: { query: string; limit: number; mode: "default" | "custom"; customSearxngUrl?: string },
  signal?: AbortSignal,
): Promise<WebSearchOutcome> {
  const engines: Array<{ name: string; run: (s: AbortSignal) => Promise<WebSearchHit[]> }> = [];
  if (p.mode === "custom") {
    const baseUrl = p.customSearxngUrl?.trim();
    if (!baseUrl) return { results: [], failures: ["请在设置中填写自建 SearXNG 地址"] };
    engines.push({ name: `searxng:${baseUrl}`, run: (s) => searxngSearch(baseUrl, p.query, p.limit, s) });
  } else {
    engines.push({ name: "degoog", run: (s) => searxngSearch(DEFAULT_SEARXNG_BASE, p.query, p.limit, s) });
    engines.push({ name: "exa", run: (s) => exaMcpSearch(p.query, p.limit, s) });
  }
  const failures: string[] = [];
  const now = Date.now();
  for (const engine of engines) {
    signal?.throwIfAborted();
    if (breakerOpen(engine.name, now)) {
      // 熔断期内直接跳过，不再白等一个超时
      failures.push(`${engine.name} 熔断中（连续失败，稍后自动重试）`);
      continue;
    }
    const timeout = withTimeout(signal, ENGINE_TIMEOUT_MS);
    try {
      const results = (await engine.run(timeout.signal)).filter((r) => isPublicHttpUrl(r.url));
      if (results.length === 0) {
        noteOutcome(engine.name, false, now);
        failures.push(`${engine.name} 返回 0 条`);
        continue;
      }
      noteOutcome(engine.name, true, now);
      return { results: results.map((r) => ({ ...r, source: gradeSource(r.url) })), failures };
    } catch (err) {
      noteOutcome(engine.name, false, now);
      failures.push(err instanceof Error ? err.message : String(err));
    } finally {
      timeout.cleanup();
    }
  }
  return { results: [], failures };
}
