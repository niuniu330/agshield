/**
 * main ↔ agent 真实子进程往返测试（无 Electron 窗口）：
 * 覆盖 AgentHost 的命令回执等待、幂等 openSession、prompt 立即回执与后台行落库。
 * 依赖 dist/agent/index.js（pnpm build 后存在）；未构建时跳过。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SettingsDoc } from "@agri/domain";
import { loadSettings } from "../src/main/settings.js";
import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import { createSessionStore, type SessionStore } from "../src/main/session-store.js";
import { createPackStore } from "../src/main/packs.js";
import { AgentHost } from "../src/main/agent-host.js";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "../..");
const agentEntry = path.join(desktopRoot, "dist/agent/index.js");

describe.skipIf(!existsSync(agentEntry))("AgentHost ↔ agent 子进程命令回执", () => {
  let tmp: string;
  let db: Db;
  let store: SessionStore;
  let settings: SettingsDoc;
  let host: AgentHost | null = null;
  const prevFaux = process.env.AGRI_FAUX_STREAM;

  beforeAll(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "agri-host-test-"));
    const appAssets = path.join(repoRoot, "assets");
    const dirs = resolveDirs(tmp, appAssets);
    db = openDb(dirs);
    settings = loadSettings(dirs.settings);
    const packs = createPackStore(dirs, ["rice", "wheat", "maize"].map((c) => path.join(appAssets, "packs", c)));
    store = createSessionStore({ db, packs });
  });

  afterEach(async () => {
    await host?.shutdown();
    host = null;
  });

  afterAll(() => {
    if (prevFaux === undefined) delete process.env.AGRI_FAUX_STREAM;
    else process.env.AGRI_FAUX_STREAM = prevFaux;
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("session.open 立即回执且幂等；prompt 立即回执不卡 15s；后台行持久化落库；closeSession 干净回收", async () => {
    process.env.AGRI_FAUX_STREAM = "1";
    const events: import("@agri/domain").M2rEventMessage[] = [];
    host = new AgentHost(
      agentEntry,
      store,
      { toolDeclarations: () => [], workspaceDevices: () => ({ sensor: false, camera: false }), ensureWorkspaceDevices: async () => ({ sensor: false, camera: false }), call: async () => ({}) } as never,
      {
        search: () => [],
        checkRedline: (substances: string[], crop: string) => ({
          crop,
          effectiveFrom: "2026-07-13",
          source: "公告第1039号",
          judgements: substances.map((s) => ({ substance: s, normalized: s, verdict: "NOT_LISTED", reason: "不在现行禁限用名录内" })),
        }),
      } as never,
      {} as never,
      () => settings,
      {
        sendToRenderer: (e) => events.push(e),
        onAgentStatus: () => undefined,
      },
    );
    host.start();
    const deadline = Date.now() + 8000;
    while (!host.isReady() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(host.isReady()).toBe(true);

    const packId = "builtin-rice";
    const { id } = store.create({ workspaceId: null, cropPackId: packId, modelSnapshot: null });
    expect(await host.viewSession(id)).toEqual([]);
    expect(events).toHaveLength(0);

    // openSession 必须在毫秒级拿到 agent 的 res，而不是等 15s 超时
    const t0 = Date.now();
    await Promise.all([host.openSession(id), host.openSession(id)]);
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(events).toHaveLength(0);

    // 再次 openSession 幂等（即使后续在跑也不重开）
    await host.openSession(id);

    // prompt 收到 agent 立即回执（不是等整轮结束才返回）
    const tp = Date.now();
    await host.prompt(id, { turnId: "t_live", text: "叶子发黄卷曲，叶背有褐色小点，是什么病？", assetIds: [], assetMeta: [] });
    expect(Date.now() - tp).toBeLessThan(4000);

    // 后台回合跑完后诊断行通过 rows 事件落库到 sessionStore
    const dEnd = Date.now() + 15_000;
    while (Date.now() < dEnd) {
      const rows = store.rows(id);
      if (rows.some((r) => r.kind === "diagnosis") && store.getStatus(id) !== "streaming") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const persisted = store.rows(id);
    expect(persisted.some((r) => r.kind === "userInput" && r.turnId === "t_live")).toBe(true);
    expect(persisted.some((r) => r.kind === "diagnosis")).toBe(true);
    expect(persisted.filter((r) => r.kind === "preventionPlan")).toHaveLength(1);
    expect(persisted.findIndex((r) => r.kind === "diagnosis")).toBeLessThan(persisted.findIndex((r) => r.kind === "preventionPlan"));
    expect(persisted.at(-1)?.kind).toBe("assistantText");
    for (const event of events) {
      if (event.type !== "rows" || event.transport.mode !== "deltas") continue;
      const ids = event.transport.deltas.map((delta) => delta.row.rowId);
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(store.getStatus(id)).toBe("idle");
    expect(events.some((e) => e.type === "session.status" && e.status === "streaming")).toBe(true);

    // 构造不合法的资源元信息让 agent 拒绝新 prompt。旧历史不能在重开时提前丢失。
    const retry = { turnId: "t_retry", text: "重新诊断", assetIds: [], assetMeta: [] };
    await expect(host.prompt(id, { ...retry, assetMeta: [{}] }, "t_live")).rejects.toThrow();
    expect(store.rows(id)).toEqual(persisted);
    await host.prompt(id, retry, "t_live");
    const replacement = store.rows(id);
    expect(replacement[0]).toMatchObject({ kind: "userInput", turnId: "t_retry" });
    expect(replacement[0]!.rowId).toBeGreaterThan(persisted.at(-1)!.rowId);
    expect(replacement.every((row) => row.turnId === "t_retry")).toBe(true);
    await host.closeSession(id);
  }, 30_000);
});
