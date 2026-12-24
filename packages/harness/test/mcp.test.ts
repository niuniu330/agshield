/** MCP stdio 传输的协议层测试：起一个真实子进程（fixtures/echo-mcp.mjs），走 initialize → tools/list → tools/call。 */
import { afterAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createMcpClient } from "../src/mcp.js";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "echo-mcp.mjs");

let client: ReturnType<typeof createMcpClient> | null = null;

afterAll(async () => {
  await client?.close();
});

describe("MCP 客户端（ADR-0014：协议零扩展）", () => {
  it("握手 + 工具清单 + 调用", async () => {
    client = createMcpClient("echo", { transport: "stdio", command: process.execPath, args: [fixture] }, { requestTimeoutMs: 10_000 });
    const tools = await client.connect();
    expect(client.status()).toBe("ready");
    expect(tools.map((t) => t.name)).toContain("echo_tool");
    const r = await client.call("echo_tool", { message: "你好" });
    expect(r.isError).toBe(false);
    expect(r.content[0]).toMatchObject({ type: "text", text: "echo: 你好" });
    expect(r.structuredContent).toEqual({ echoed: "你好" });
  }, 20_000);

  it("不存在命令的进程进入 error 态", async () => {
    const c = createMcpClient("bad", { transport: "stdio", command: "definitely-not-a-command-xyz" });
    await expect(c.connect()).rejects.toThrow();
    expect(c.status()).toBe("error");
    await c.close();
  });
});
