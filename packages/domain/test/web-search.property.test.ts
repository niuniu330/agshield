import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { searchWeb } from "../src/web-search.js";

it("4ff04f7 · efd1291 · 自建搜索仅调用指定出口，连续超时后熔断，冷却后恢复", async () => {
  vi.useFakeTimers();
  try {
    await fc.assert(fc.asyncProperty(fc.uuid(), fc.integer({ min: 0, max: 290000 }), async (id, wait) => {
      const base = "https://" + id + ".example";
      const p = { query: id, limit: 1, mode: "custom" as const, customSearxngUrl: base };
      const requests: string[] = [];
      vi.stubGlobal("fetch", async (url: string, { signal }: { signal: AbortSignal }) => {
        requests.push(url);
        if (requests.length <= 2) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        return Response.json({ results: [{ url: "https://www.gov.cn/" }] });
      });
      for (let i = 0; i < 2; i++) {
        const run = searchWeb(p);
        await vi.advanceTimersByTimeAsync(6000);
        expect((await run).failures).toEqual(["搜索出口超时"]);
      }
      await vi.advanceTimersByTimeAsync(wait);
      expect((await searchWeb(p)).failures[0]).toContain("熔断");
      expect(requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(300000);
      expect((await searchWeb(p)).results[0]?.source?.grade).toBe("official");
      expect(requests).toEqual(Array(3).fill(base + "/search?q=" + id + "&format=json"));
      expect(vi.getTimerCount()).toBe(0);
    }), { numRuns: 16 });
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("8353406 · 默认出口无结果时 Exa 兜底，摘要去掉 URL 行并按主机分级", async () => {
  try {
    await fc.assert(fc.asyncProperty(fc.uuid(), fc.boolean(), async (id, sse) => {
      const url = "https://www.gov.cn/" + id;
      vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
        if (!options.body) return Response.json({ results: [] });
        const result = { content: [{ type: "text", text: "Title: T\nURL: " + url + "\nHighlights: " + id }] };
        return sse ? new Response("data: " + JSON.stringify({ result }), { headers: { "Content-Type": "text/event-stream" } }) : Response.json({ result });
      });
      const { results } = await searchWeb({ query: id, limit: 1, mode: "default" });
      expect(results).toMatchObject([{ title: "T", url, snippet: "Highlights: " + id, source: { grade: "official" } }]);
    }), { numRuns: 12 });
  } finally {
    vi.unstubAllGlobals();
  }
});
