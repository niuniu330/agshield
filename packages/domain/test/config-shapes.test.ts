/** config-shapes：MCP 表单草稿 ↔ 设置、设备写入默认值与形状唯一归属的回归。 */
import { describe, expect, it } from "vitest";
import {
  deviceSaveParams,
  emptyMcpFormDraft,
  mcpFormToSetting,
  parseKeyValuePairs,
  settingToMcpForm,
} from "../src/config-shapes.js";

describe("MCP 表单草稿 ↔ McpServerSetting", () => {
  it("新建草稿填名保存：id 生成 u_ 前缀、args/env 解析、headers 仅保留 authorization", () => {
    const setting = mcpFormToSetting({
      ...emptyMcpFormDraft(),
      name: "  天气  ",
      transport: "http",
      url: " https://example.com/mcp ",
      cred: "Authorization: Bearer abc; X-Other: 1",
    });
    expect(setting.id).toMatch(/^u_/);
    expect(setting.name).toBe("天气");
    expect(setting.kind).toBe("generic");
    expect(setting.workspaceId).toBeNull();
    expect(setting.url).toBe("https://example.com/mcp");
    expect(setting.headers).toEqual({ Authorization: "Bearer abc" });
  });

  it("stdio 传输只带 command/args/env，不带 url/headers；http 传输只带 url/headers", () => {
    const stdio = mcpFormToSetting({
      ...emptyMcpFormDraft(),
      name: "s",
      transport: "stdio",
      command: " node ",
      args: "a.mjs --flag",
      env: "KEY=V; KEY2= V2 ;bad",
      url: "https://ignored.example",
    });
    expect(stdio.command).toBe("node");
    expect(stdio.args).toEqual(["a.mjs", "--flag"]);
    expect(stdio.env).toEqual({ KEY: "V", KEY2: "V2" });
    expect(stdio.url).toBeUndefined();
    expect(stdio.headers).toEqual({});

    const http = mcpFormToSetting({ ...emptyMcpFormDraft(), name: "h", transport: "http", command: "ignored", args: "x", env: "A=B", url: "https://h" });
    expect(http.command).toBeUndefined();
    expect(http.args).toEqual([]);
    expect(http.env).toEqual({});
    expect(http.url).toBe("https://h");
  });

  it("回填与再保存往返保持关键字段（id/name/transport/timeout/exposure/enabled/url）", () => {
    const original = mcpFormToSetting({
      ...emptyMcpFormDraft(),
      id: "u_fixed",
      name: "回填",
      transport: "http",
      url: "https://h/mcp",
      timeoutMs: 45000,
      exposure: "hidden",
      enabled: false,
      cred: "Authorization: Bearer t",
    });
    const roundTrip = mcpFormToSetting(settingToMcpForm(original));
    expect(roundTrip).toEqual(original);
  });

  it("parseKeyValuePairs 丢弃无分隔符片段并 trim", () => {
    expect(parseKeyValuePairs(" A = 1 ; ; B=2;noval", "=")).toEqual({ A: "1", B: "2" });
  });
});

describe("设备配置写入", () => {
  it("stdio 只保留 command，http 只保留 url，默认值与协议 schema 一致", () => {
    expect(deviceSaveParams({ workspaceId: "w1", role: "sensor", transport: "stdio", command: " node ", url: "https://x" })).toEqual({
      workspaceId: "w1",
      role: "sensor",
      transport: "stdio",
      command: "node",
      args: [],
      env: {},
      url: undefined,
      headers: {},
      timeoutMs: 15000,
      enabled: true,
    });
    const http = deviceSaveParams({ workspaceId: "w1", role: "camera", transport: "http", url: " https://cam ", command: "ignored" });
    expect(http.command).toBeUndefined();
    expect(http.url).toBe("https://cam");
  });
});
