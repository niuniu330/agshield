/**
 * e2e 冒烟（ADR-0018：只留一条）：agent 进程能启动 + 一轮对话往返（faux provider，零网络）。
 * 验证：握手 → hello res → session.open res → prompt res（立即回执） → 行投影 → diagnosis 行落出。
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

let exitCode = 1;
const fail = (msg) => {
  console.error("SMOKE FAIL:", msg);
  child.kill();
  process.exit(1);
};

const timeout = setTimeout(() => fail("smoke 超时（60s）：可能缺少命令回执 res 或回合未产出"), 60_000);

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + "\n");
}

const init = {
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
        body: "信息收集→排除非病害→鉴别→防治决策→时序→拒答。",
        references: [],
      },
    ],
    builtin: true,
  },
  model: { baseUrl: "http://localhost:9", apiKey: "", model: "faux", contextWindow: 128000, maxOutputTokens: 4096 },
  memories: [],
  mcpTools: [],
  settings: { webSearchEnabled: false, memoryEnabled: true, today: "2026年11月21日 星期五" },
  history: [],
};

let promptAcked = false;
let diagnosisRow = null;
const ackIds = new Set();

function maybePass() {
  if (!(promptAcked && diagnosisRow)) return;
  for (const id of [1, 2, 3]) if (!ackIds.has(id)) return;
  clearTimeout(timeout);
  exitCode = 0;
  process.stdout.write(
    `smoke: diagnosis 行已产出 → ${diagnosisRow.card.entity} 置信 ${diagnosisRow.card.confidence}\nsmoke: hello / session.open / prompt 回执均已确认\n`,
    () => {
      child.kill();
      process.exit(0);
    },
  );
}

const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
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
  if (env.t === "res") {
    if (!env.ok) fail(`命令 id=${env.id} 回执失败：${env.error?.message ?? "unknown"}`);
    ackIds.add(env.id);
    if (env.id === 1) {
      send({ t: "req", id: 2, cmd: "session.open", params: { init } });
    } else if (env.id === 2) {
      send({
        t: "req",
        id: 3,
        cmd: "prompt",
        params: { sessionId: "smoke", turnId: "t1", text: "叶子发黄卷曲，叶背有褐色小点，是什么病？", assetIds: [], assetMeta: [] },
      });
    } else if (env.id === 3) {
      promptAcked = true;
    }
    maybePass();
    return;
  }
  if (env.t === "evt") {
    const evt = env.evt;
    if (evt.type === "ready") {
      console.log("smoke: agent ready（协议版本", evt.protocolVersion, "）");
      send({ t: "req", id: 1, cmd: "hello", params: { protocolVersion: 1, settings: {}, mcpTools: [] } });
      return;
    }
    if (evt.type === "rows") {
      const rows = evt.transport?.mode === "deltas" ? evt.transport.deltas.map((d) => d.row) : evt.transport?.rows ?? [];
      const diagnosis = rows.find((r) => r.kind === "diagnosis");
      if (diagnosis) {
        diagnosisRow = diagnosis;
        maybePass();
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
