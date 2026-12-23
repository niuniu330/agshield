/**
 * e2e 冒烟（ADR-0018：只留一条）：agent 进程能启动 + 一轮对话往返（faux provider，零网络）。
 * 验证：握手 → session.open → prompt → 行投影 → diagnosis 行落出。
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const agentEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/agent/index.js");

const child = spawn(process.execPath, [agentEntry], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", AGRI_FAUX_STREAM: "1" },
  stdio: ["pipe", "pipe", "pipe"],
});

let stdoutBuf = "";
let exitCode = 1;
const fail = (msg) => {
  console.error("SMOKE FAIL:", msg);
  child.kill();
  process.exit(1);
};

const timeout = setTimeout(() => fail("smoke 超时（60s）"), 60_000);

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + "\n");
}

const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  stdoutBuf += line + "\n";
  let env;
  try {
    env = JSON.parse(line.trim());
  } catch {
    return;
  }
  if (env.t === "req") {
    // agent → main 的桥请求：冒烟环境直接回空结果（工具失败路径顺带被覆盖）
    send({ t: "res", id: env.id, ok: true, result: [] });
    return;
  }
  if (env.t === "evt") {
    const evt = env.evt;
    if (evt.type === "ready") {
      console.log("smoke: agent ready（协议版本", evt.protocolVersion, "）");
      send({ t: "req", id: 1, cmd: "hello", params: { protocolVersion: 1, settings: {}, mcpTools: [] } });
      send({
        t: "req",
        id: 2,
        cmd: "session.open",
        params: {
          init: {
            sessionId: "smoke",
            workspace: null,
            cropPack: {
              id: "builtin-rice",
              name: "水稻",
              crop: "水稻",
              version: "1.0.0",
              official: true,
              libraries: ["shared", "pack", "user-archive"],
              skills: [
                {
                  name: "rice-diagnosis",
                  description: "方法论",
                  body: "观察→鉴别→确诊→开方。",
                  references: [],
                },
              ],
              detector: null,
              builtin: true,
            },
            model: { baseUrl: "http://localhost:9", apiKey: "", model: "faux", contextWindow: 128000, maxOutputTokens: 4096 },
            memories: [],
            detector: { available: false },
            mcpTools: [],
            settings: { webSearchEnabled: false, consultConfirmation: false, memoryEnabled: true, today: "2026年11月21日 星期五" },
            history: [],
          },
        },
      });
      send({
        t: "req",
        id: 3,
        cmd: "prompt",
        params: { sessionId: "smoke", turnId: "t1", text: "叶子发黄卷曲，叶背有褐色小点，是什么病？", assetIds: [], assetMeta: [], detectionHints: [] },
      });
      return;
    }
    if (evt.type === "rows") {
      const rows = evt.transport?.mode === "deltas" ? evt.transport.deltas.map((d) => d.row) : evt.transport?.rows ?? [];
      const diagnosis = rows.find((r) => r.kind === "diagnosis");
      if (diagnosis) {
        console.log("smoke: diagnosis 行已产出 →", diagnosis.card.entity, "置信", diagnosis.card.confidence);
        clearTimeout(timeout);
        exitCode = 0;
        child.kill();
        process.exit(0);
      }
    }
  }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => process.stderr.write(`[agent] ${d}`));
child.on("exit", () => {
  clearTimeout(timeout);
  if (exitCode !== 0) fail("agent 进程在产出 diagnosis 行前退出");
});

// 桥请求在冒烟里不可达（faux 脚本的 archive_search 需要桥）——
// faux 脚本第 1 步是 archive_search 工具调用，桥未就绪会拒绝：这是预期，
// 工具失败 → 错误结果回灌 → faux 第 2 步仍然产出 diagnosis（工具失败路径顺带被覆盖）。
