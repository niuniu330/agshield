/**
 * 设备 MCP 按工作区配置（票 43）：
 * - 没配置的工作区（含默认区）不连接任何设备、不注册工具；
 * - 配了虚拟设备的工作区按需连接，能读到六字段；只配了传感器的摄像头仍不可用；
 * - 删除工作区/配置后连接回收，不再可用。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServerSetting } from "@agri/domain";

vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), resize: () => ({ toJPEG: () => Buffer.from([0xff, 0xd8, 0xff]) }), toJPEG: () => Buffer.from([0xff, 0xd8, 0xff]) }) },
}));

import { openDb, type Db } from "../src/main/db.js";
import { McpHost } from "../src/main/mcp-host.js";
import * as assets from "../src/main/assets.js";
import { resolveDirs } from "../src/main/paths.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-mcp-host-test-"));
const dirs = resolveDirs(tmp, path.join(root, "assets"));
const db: Db = openDb(dirs);
assets.initAssets(dirs, db);

const deviceConfig = (workspaceId: string, id: "sensor" | "camera"): McpServerSetting => ({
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
});

const events: Array<{ serverId: string; status: string }> = [];
const host = new McpHost(dirs, (e) => events.push(e));

afterAll(async () => {
  await host.close();
  db.close();
});

describe("McpHost 设备按工作区解析（票 43）", () => {
  it("没配置的工作区与默认区都不连接、无可用设备；配了才连接", async () => {
    await host.start([]);
    expect(await host.ensureWorkspaceDevices(null)).toEqual({ sensor: false, camera: false });
    expect(await host.ensureWorkspaceDevices("w_empty")).toEqual({ sensor: false, camera: false });
    expect(host.statusList()).toEqual([]);

    host.syncDevices([deviceConfig("w1", "sensor")]);
    const devices = await host.ensureWorkspaceDevices("w1");
    expect(devices).toEqual({ sensor: true, camera: false });
    // 另一个工作区不受影响
    expect(host.workspaceDevices("w2")).toEqual({ sensor: false, camera: false });

    const r = await host.call("sensor", "get_current_reading", {}, { workspaceId: "w1" });
    expect(r.isError).toBe(false);
    const fields = r.structuredContent as Record<string, unknown>;
    expect(typeof fields.airTempC).toBe("number");
    expect(typeof fields.soilHumidityPct).toBe("number");
  });

  it("默认区调用设备直接报错（不读任何田的设备）", async () => {
    const r = await host.call("sensor", "get_current_reading", {}, { workspaceId: null });
    expect(r.isError).toBe(true);
    expect(r.content.map((c) => c.text ?? "").join("")).toContain("默认区");
    const live = await host.sensorLive(null);
    expect("error" in live ? live.error : "").toContain("默认区");
  });

  it("删除工作区设备配置后连接回收，设备不可用", async () => {
    host.syncDevices([]);
    expect(host.workspaceDevices("w1")).toEqual({ sensor: false, camera: false });
    expect(await host.ensureWorkspaceDevices("w1")).toEqual({ sensor: false, camera: false });
    const r = await host.call("sensor", "get_current_reading", {}, { workspaceId: "w1" });
    expect(r.isError).toBe(true);
  });

  it("配置了摄像头时抓帧落资产并返回 assetId", async () => {
    host.syncDevices([deviceConfig("w1", "camera")]);
    const devices = await host.ensureWorkspaceDevices("w1");
    expect(devices).toEqual({ sensor: false, camera: true });
    const r = await host.call("camera", "get_current_frame", {}, { workspaceId: "w1" });
    expect(r.isError).toBe(false);
    const sc = r.structuredContent as { assetId?: string };
    expect(sc.assetId).toMatch(/^[0-9a-f]{64}$/);
  });
});
