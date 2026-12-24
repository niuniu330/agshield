#!/usr/bin/env node
// 虚拟摄像头 MCP server（ADR-0014：预置帧；摄像头 v1 走 mock）。
// 帧文件路径经 AGRI_CAMERA_FRAME 注入（main 启动时生成/指定）。
// 仅返回当前帧：base64 内联、不落盘（帧落资产由宿主完成）。
import { readFileSync, existsSync } from "node:fs";
import readline from "node:readline";

const tools = [
  {
    name: "get_current_frame",
    description: "获取摄像头当前帧（JPEG，base64 内联）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function frame() {
  const path = process.env.AGRI_CAMERA_FRAME ?? "";
  if (path && existsSync(path)) {
    const data = readFileSync(path).toString("base64");
    const mimeType = path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    return { type: "image", data, mimeType };
  }
  return { type: "text", text: "（虚拟摄像头未找到帧文件）" };
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(req) {
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "virtual-camera", version: "0.1.0" },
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
    send({ jsonrpc: "2.0", id: req.id, result: { content: [frame()], isError: false } });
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
