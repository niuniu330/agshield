#!/usr/bin/env node
// MCP 协议测试夹具：最小 stdio server（initialize / tools/list / tools/call）
import readline from "node:readline";

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(req) {
  if (req.method === "initialize") {
    send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "0.0.1" } } });
    return;
  }
  if (req.method === "notifications/initialized") return;
  if (req.method === "tools/list") {
    send({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "echo_tool", description: "echo back", inputSchema: { type: "object", properties: { message: { type: "string" } } } }] } });
    return;
  }
  if (req.method === "tools/call") {
    const message = req.params?.arguments?.message ?? "";
    send({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: `echo: ${message}` }], structuredContent: { echoed: message }, isError: false } });
    return;
  }
  if (req.id !== undefined) send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "nope" } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  try {
    handle(JSON.parse(t));
  } catch {}
});
