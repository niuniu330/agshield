#!/usr/bin/env node
// 虚拟传感器 MCP server（ADR-0014：数据是假的，协议路径是真的）。
// 运行方式：由 main 以 ELECTRON_RUN_AS_NODE spawn；NDJSON stdio JSON-RPC 2.0（MCP）。
// 六字段（票 22）：空气温湿度、叶面湿度、光照、土壤温湿度 —— 仅数值+单位，无农业语义加工。
import readline from "node:readline";

const state = {
  airTempC: 26.8,
  airHumidityPct: 72.5,
  leafWetnessPct: 18.3,
  lightUmol: 842,
  soilTempC: 24.1,
  soilHumidityPct: 58.0,
};

const jitter = [0.5, 1.6, 1.4, 22, 0.4, 1.2];

function readSensor() {
  const keys = Object.keys(state);
  keys.forEach((k, i) => {
    const j = jitter[i] ?? 1;
    state[k] = Math.round((state[k] + (Math.random() - 0.5) * j * 2) * 10) / 10;
  });
  return { ...state, capturedAt: Date.now() };
}

const tools = [
  {
    name: "get_current_reading",
    description: "读取田间环境当前读数（空气温度℃、空气湿度%、叶面湿度%、光照 μmol/m²/s、土壤温度℃、土壤湿度%）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

let sessionId = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(req) {
  if (req.method === "initialize") {
    sessionId = `virtual-sensor-${Date.now()}`;
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "virtual-sensor", version: "0.1.0" },
      },
    });
    return;
  }
  if (req.method === "notifications/initialized") return;
  if (req.method === "tools/list") {
    send({ jsonrpc: "2.0", id: req.id, result: { tools } });
    return;
  }
  if (req.method === "tools/call") {
    const reading = readSensor();
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: JSON.stringify(reading) }],
        structuredContent: reading,
        isError: false,
      },
    });
    return;
  }
  if (req.id !== undefined) {
    send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  try {
    handle(JSON.parse(t));
  } catch {
    // 非 JSON 行忽略
  }
});
process.on("SIGTERM", () => process.exit(0));
