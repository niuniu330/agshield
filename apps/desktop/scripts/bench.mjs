// pnpm build 后在 apps/desktop 执行 node scripts/bench.mjs。使用临时库。
import { createServer } from "vite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { createProjection, trimContextMessages } from "@agri/domain";
import { agentLoop } from "@agri/harness";

function measure(name, run) {
  const result = run();
  const times = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    let n = 0;
    do {
      run();
      n++;
    } while (performance.now() - start < 80);
    times.push((performance.now() - start) / n);
  }
  const digest = createHash("sha256").update(JSON.stringify(result)).digest("hex").slice(0, 16);
  console.log(name, times.sort((a, b) => a - b)[4].toFixed(4), "ms/batch", digest);
}

// 含工具调用和结果的长会话。只计入发送前的裁剪，单独校验边界与保留消息。
for (const turns of [8, 128, 1024]) {
  const history = Array.from({ length: turns }, (_, i) => {
    const id = "tool_" + i;
    return [
      { role: "user", content: [{ type: "text", text: "问题" + i }], timestamp: i },
      { role: "assistant", content: [{ type: "toolCall", name: "search", id, arguments: { query: "问题" + i } }], timestamp: i },
      { role: "toolResult", toolCallId: id, toolName: "search", content: [{ type: "text", text: "结果".repeat(1000) }], timestamp: i },
      { role: "assistant", content: [{ type: "text", text: "回答" + i }], timestamp: i },
    ];
  }).flat();
  measure("context " + turns, () => {
    const { messages, dropped } = trimContextMessages(history, { contextWindow: 8192, maxOutputTokens: 2048 });
    return [dropped, messages.slice(1)];
  });
}

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
const root = mkdtempSync(resolve(tmpdir(), "agshield-bench-"));
try {
  const { openOfficialDb } = await vite.ssrLoadModule("/src/main/db.ts");
  const { initOfficialKb } = await vite.ssrLoadModule("/src/main/kb/official.ts");
  const { createKnowledgeRetrieval } = await vite.ssrLoadModule("/src/main/kb/search.ts");
  const db = openOfficialDb({ officialKbDb: resolve(root, "official-kb.db") });
  try {
    const start = performance.now();
    const officialKb = initOfficialKb(resolve("../../assets/knowledge"), db);
    console.log("cold init", (performance.now() - start).toFixed(2), "ms", officialKb.seedVersion());
    const kb = createKnowledgeRetrieval({ officialKb, packForSession: (crop) => ({ official: true, crop }) });
    const search = (params) => kb.searchFromBridge({ sessionId: "rice", library: "pack", ...params });
    measure("layered", () => [
      search({ layer: "L1", query: "缺钾 赤枯 叶尖发黄发褐 非病害排除" }),
      search({ layer: "L2", query: "褐飞虱 白背飞虱 灰飞虱 若虫 茎基部 鉴别" }),
      search({ sessionId: "maize", layer: "L2", query: "草地贪夜蛾 玉米螟 鉴别 虫粪 排孔" }),
      search({ sessionId: "maize", layer: "L4", query: "南方锈病 大斑病 防治时机 推荐药剂 通用名" }),
    ]);
    measure("text", () => [
      search({ query: "稻瘟病" }), search({ query: "飞虱" }),
      search({ sessionId: "wheat", query: "条锈 症状" }), search({ library: "shared", query: "禁限用农药名录" }),
    ]);
    measure("structured", () => [
      search({ entityId: "rice-blast" }), search({ library: "shared", activeIngredient: "甲胺磷" }),
      search({ sessionId: "maize", activeIngredient: "敌敌畏", foodCategory: "玉米" }),
      search({ sessionId: "wheat", activeIngredient: "丙环唑", foodCategory: "小麦" }),
    ]);
    measure("category", () => search({ sessionId: "maize", foodCategory: "玉米" }));
  } finally {
    db.close();
  }
} finally {
  await vite.close();
  rmSync(root, { recursive: true, force: true });
}

// 无网络假 provider，计入 agent 循环、事件消费、行投影与收尾。计时不包括模型推理。
async function streamTurn(size) {
  const fragment = "示例片段";
  const projection = createProjection();
  projection.beginPrompt({ turnId: "t", text: "test", at: 1, assetIds: [], assetMeta: [] });
  const { stream, result } = agentLoop(
    [{ role: "user", content: [{ type: "text", text: "test" }], timestamp: 1 }],
    { systemPrompt: "", messages: [], tools: [] },
    { model: { id: "faux", api: "openai-completions", baseUrl: "", contextWindow: 128000, maxOutputTokens: 65536 } },
    undefined,
    async function* () {
      yield { type: "start" };
      for (let i = 0; i < size; i++) yield { type: "text_delta", text: fragment };
      const content = [{ type: "text", text: fragment.repeat(size) }];
      yield { type: "done", message: { role: "assistant", content, stopReason: "stop", timestamp: 1 } };
    },
  );
  for await (const event of stream) projection.onEvent(event);
  await result;
  projection.drainDeltas();
  const answer = projection.snapshot().at(-1);
  if (answer.status !== "done" || answer.text !== fragment.repeat(size)) throw new Error("流式投影不一致");
}

for (const size of [128, 2048, 8192]) {
  await streamTurn(size);
  const times = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    await streamTurn(size);
    times.push(performance.now() - start);
  }
  console.log("stream", size, times.sort((a, b) => a - b)[4].toFixed(4), "ms/turn");
}
