/** 设置 module：落盘 + MCP / 设备 / 会话副作用的唯一归属。 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { settingsSchema, type McpServerSetting } from "@agri/domain";
import { createSettingsModule } from "../src/main/settings-module.js";

const device = (workspaceId: string, id: "sensor" | "camera", over: Partial<McpServerSetting> = {}): McpServerSetting => ({
  id,
  name: id === "sensor" ? "传感器 MCP" : "摄像头 MCP",
  kind: "device",
  workspaceId,
  transport: "stdio",
  args: [],
  env: {},
  headers: {},
  timeoutMs: 15000,
  exposure: "direct",
  enabled: true,
  ...over,
});

const generic = (id: string, over: Partial<McpServerSetting> = {}): McpServerSetting => ({
  id,
  name: id,
  kind: "generic",
  workspaceId: null,
  transport: "stdio",
  command: "node",
  args: [],
  env: {},
  headers: {},
  timeoutMs: 30000,
  exposure: "direct",
  enabled: true,
  ...over,
});

function makeModule(initial = settingsSchema.parse({})) {
  const tmp = mkdtempSync(path.join(tmpdir(), "agri-settings-module-"));
  const file = path.join(tmp, "settings.json");
  const calls: string[] = [];
  const mcp = {
    syncDevices: (configs: McpServerSetting[]) => calls.push(`sync:${configs.length}`),
    resetDevice: (ws: string, role: string) => calls.push(`reset:${ws}:${role}`),
    ensureWorkspaceDevices: async (ws: string | null) => {
      calls.push(`ensure:${ws ?? "null"}`);
      return { sensor: false, camera: false };
    },
    upsertGeneric: (s: McpServerSetting) => calls.push(`upsert:${s.id}`),
    remove: (id: string) => calls.push(`remove:${id}`),
  };
  const agentHost = {
    refreshOpenSessions: async () => {
      calls.push("refreshOpen");
    },
    refreshWorkspaceSessions: async (ws: string) => {
      calls.push(`refreshWs:${ws}`);
    },
  };
  const module = createSettingsModule({ file, initial, mcp: mcp as never, agentHost: () => agentHost as never });
  return { module, calls, file };
}

describe("settings module", () => {
  it("update 落盘并同步通用 MCP 增删", async () => {
    const { module, calls, file } = makeModule();
    const next = await module.update({ theme: "dark", mcpServers: [generic("u_weather")] });
    expect(next.theme).toBe("dark");
    expect(calls).toContain("upsert:u_weather");
    expect(calls).toContain("sync:1");
    expect(JSON.parse(readFileSync(file, "utf8")).theme).toBe("dark");

    calls.length = 0;
    await module.update({ mcpServers: [] });
    expect(calls).toContain("remove:u_weather");
    expect(calls).toContain("sync:0");
  });

  it("设备配置增删触发 syncDevices / reset+ensure / 工作区会话重开", async () => {
    const { module, calls } = makeModule();
    await module.update({ mcpServers: [device("w1", "sensor")] });
    expect(calls).toEqual(expect.arrayContaining(["sync:1", "reset:w1:sensor", "ensure:w1", "refreshWs:w1"]));

    calls.length = 0;
    await module.update({ mcpServers: [] });
    expect(calls).toContain("sync:0");
    expect(calls).toContain("refreshWs:w1");
    expect(calls.some((c) => c.startsWith("reset:"))).toBe(false);
    expect(calls.some((c) => c.startsWith("ensure:"))).toBe(false);
  });

  it("记忆开关 / 情境日期变化才重开已打开会话；相同值不触发", async () => {
    const { module, calls } = makeModule();
    await module.update({ memoryEnabled: false });
    expect(calls).toEqual(["refreshOpen"]);
    await module.update({ memoryEnabled: false });
    expect(calls).toEqual(["refreshOpen"]);
    await module.update({ simulatedToday: "2026-08-06" });
    expect(calls).toEqual(["refreshOpen", "refreshOpen"]);
  });

  it("saveDeviceRow 同工作区同角色只保留一行；removeDeviceRow / removeWorkspaceDeviceRows 精准回收", async () => {
    const { module, calls } = makeModule();
    await module.saveDeviceRow(device("w1", "sensor", { enabled: true }));
    await module.saveDeviceRow(device("w1", "sensor", { enabled: false }));
    expect(module.get().mcpServers).toHaveLength(1);
    expect(module.get().mcpServers[0]).toMatchObject({ id: "sensor", workspaceId: "w1", enabled: false });
    await module.saveDeviceRow(device("w1", "camera"));
    await module.saveDeviceRow(device("w2", "sensor"));
    await module.removeDeviceRow("w1", "sensor");
    expect(module.get().mcpServers.map((s) => `${s.workspaceId}:${s.id}`)).toEqual(["w1:camera", "w2:sensor"]);
    calls.length = 0;
    await module.removeWorkspaceDeviceRows("w1");
    expect(module.get().mcpServers.map((s) => `${s.workspaceId}:${s.id}`)).toEqual(["w2:sensor"]);
    expect(calls).toEqual(["sync:1", "refreshWs:w1"]);
  });

  it("saveGenericRow / removeGenericRow 按 id 替换与删除，不碰设备行", async () => {
    const { module, calls } = makeModule();
    await module.saveDeviceRow(device("w1", "sensor"));
    await module.saveGenericRow(generic("u_weather"));
    await module.saveGenericRow(generic("u_weather", { url: "http://new", transport: "http", command: undefined }));
    expect(module.get().mcpServers.map((s) => `${s.kind}:${s.id}`)).toEqual(["device:sensor", "generic:u_weather"]);
    expect(module.get().mcpServers.find((s) => s.id === "u_weather")).toMatchObject({ url: "http://new", transport: "http" });
    calls.length = 0;
    await module.removeGenericRow("u_weather");
    expect(module.get().mcpServers.map((s) => s.id)).toEqual(["sensor"]);
    expect(calls.some((c) => c === "remove:u_weather")).toBe(true);
  });
});
