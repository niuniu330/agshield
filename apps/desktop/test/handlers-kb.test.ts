/** handlers 的官方知识库命令：kb.entities 按 crop 取实体、kb.meta 保留 shared 名录并回传 crop、旧调用默认 rice。 */
import { describe, expect, it, vi, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { KbEntity, KbMeta } from "@agri/domain";

vi.mock("electron", () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn() },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
}));

import { openOfficialDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { initOfficialKb } from "../src/main/kb/official.js";
import { createHandlers, type MainContext } from "../src/main/handlers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-handlers-kb-test-"));
const db: Db = openOfficialDb(resolveDirs(tmp, path.join(root, "assets")));
const officialKb = initOfficialKb(path.join(root, "assets/knowledge"), db);

afterAll(() => {
  db.close();
});

function createKbHandlers() {
  const ctx = {
    officialKb,
    dirs: resolveDirs(tmp, path.join(root, "assets")),
    db,
    settings: {
      get: () => {
        throw new Error("kb.entities/kb.meta 不应读取设置");
      },
      update: async () => {
        throw new Error("kb.entities/kb.meta 不应写入设置");
      },
    },
    agentHost: {},
    sessionStore: {},
    mcp: {},
    userArchive: {},
    packs: { list: () => [], builtins: () => [], byId: () => null },
    marketEntries: [],
    getAppVersion: () => "0.0.0-test",
  } as unknown as MainContext;
  return createHandlers(ctx).handle;
}

const handle = createKbHandlers();

describe("kb.entities（按 crop 分区）", () => {
  it("无参数 / 空对象默认 rice（迁移期兼容旧调用），返回 rice 实体并保留 crop 字段", async () => {
    const byEmpty = (await handle("kb.entities", {})) as KbEntity[];
    const byMissing = (await handle("kb.entities", undefined)) as KbEntity[];
    expect(byEmpty.length).toBe(35);
    expect(byMissing.length).toBe(35);
    expect(byEmpty.every((e) => e.crop === "rice")).toBe(true);
    expect(byEmpty.find((e) => e.id === "rice-blast")).toMatchObject({ name: "稻瘟病", crop: "rice", partition: "pack", docCount: 1 });
    const blast = byEmpty.find((e) => e.id === "rice-blast");
    expect(blast?.symptoms.length).toBeGreaterThan(0);
    expect(blast?.conditions.length).toBeGreaterThan(0);
    expect(blast?.differentials.length).toBeGreaterThan(0);
    expect(Array.isArray(blast?.citations)).toBe(true);
    expect(Array.isArray(blast?.gaps)).toBe(true);
  });

  it("三作物分别按分区返回：各作物只返回本分区实体", async () => {
    const rice = (await handle("kb.entities", { crop: "rice" })) as KbEntity[];
    const wheat = (await handle("kb.entities", { crop: "wheat" })) as KbEntity[];
    const maize = (await handle("kb.entities", { crop: "maize" })) as KbEntity[];
    expect(new Set(rice.map((e) => e.id)).size).toBe(35);
    expect(rice.every((e) => e.crop === "rice")).toBe(true);
    expect(new Set(wheat.map((e) => e.id)).size).toBe(19);
    expect(wheat.every((e) => e.crop === "wheat")).toBe(true);
    expect(new Set(maize.map((e) => e.id)).size).toBe(20);
    expect(maize.every((e) => e.crop === "maize")).toBe(true);
  });

  it("非法 crop / 多余字段被 strict schema 拒绝", async () => {
    await expect(handle("kb.entities", { crop: "barley" })).rejects.toThrow();
    await expect(handle("kb.entities", { crop: "wheat", extra: 1 })).rejects.toThrow();
  });
});

describe("kb.meta（shared 名录信息 + 当前 crop）", () => {
  it("保留 shared 名录与数据版本语境，回传当前 crop；省略 crop 默认 rice", async () => {
    const defaultMeta = (await handle("kb.meta", {})) as KbMeta;
    expect(defaultMeta.crop).toBe("rice");
    expect(defaultMeta.banlistCount).toBeGreaterThan(0);
    expect(defaultMeta.banlistEffectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(defaultMeta.banlistSource.length).toBeGreaterThan(0);
    expect(defaultMeta.seedVersion.length).toBeGreaterThan(0);

    const maizeMeta = (await handle("kb.meta", { crop: "maize" })) as KbMeta;
    expect(maizeMeta.crop).toBe("maize");
    // 名录属 shared 分区，跨作物一致
    expect(maizeMeta.banlistCount).toBe(defaultMeta.banlistCount);
    expect(maizeMeta.banlistEffectiveFrom).toBe(defaultMeta.banlistEffectiveFrom);
  });

  it("非法 crop 被拒绝", async () => {
    await expect(handle("kb.meta", { crop: "potato" })).rejects.toThrow();
  });
});
