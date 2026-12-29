import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dialog } from "electron";
import { expect, it, vi } from "vitest";
import { conversationRowSchema, formatAnswerRow } from "@agri/domain";
import { initAssets, storeAsset } from "../src/main/assets.js";
import { openDb } from "../src/main/db.js";
import { exportSession } from "../src/main/exporter.js";
import type { MainContext } from "../src/main/handlers.js";
import { resolveDirs } from "../src/main/paths.js";

vi.mock("electron", () => ({
  dialog: { showSaveDialog: vi.fn() },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
}));

it("导出保留图片、旧内联方案和独立方案的出处，不跨回合套用同名引用", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agshield-export-"));
  const dirs = resolveDirs(dir, path.resolve(import.meta.dirname, "../../../assets"));
  const db = openDb(dirs);
  try {
    initAssets(dirs, db);
    const bytes = readFileSync(path.join(dirs.appAssets, "icon/icon-16.png"));
    const { id } = storeAsset(bytes, "image/jpeg", "upload");
    const target = path.join(dir, "记录 #1.md");
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: target });
    const plan = { name: "示例方案", phiDays: 0, citationIds: ["c1"] };
    const card = {
      entity: "示例诊断", crop: "rice", confidence: 0.7,
      prevention: { plans: [plan] },
      citations: [{ id: "c1", title: "田间记录", library: "user-archive", ref: "记录第 3 页" }],
    };
    const rows = [
      { kind: "userInput", text: "查看照片", assetIds: [id, "a".repeat(64)] },
      { kind: "diagnosis", card },
      { kind: "preventionPlan", title: "同轮历史方案", plans: [plan] },
      { kind: "preventionPlan", title: "独立方案", plans: [plan], citations: [{ ...card.citations[0], title: "单独的出处", ref: "第 5 页" }] },
      { kind: "userInput", turnId: "next", text: "跟进", assetIds: [id] },
      { kind: "preventionPlan", turnId: "next", title: "后续方案", plans: [plan] },
    ].map((row, i) => conversationRowSchema.parse({ createdAt: 1, turnId: "start", rowId: i + 1, ...row }));
    const result = await exportSession({ dirs } as MainContext, "s", "记录", rows);
    expect(result).toEqual({ path: target, images: 1, missing: 1 });
    const md = readFileSync(target, "utf8");
    expect(md).toContain("照片原件缺失");
    expect(md).toContain("## 防治决策");
    expect(md).toContain("安全间隔期 0 天");
    expect(md).toContain(formatAnswerRow(rows[3]!));
    expect(md).toContain("单独的出处");
    expect(md.match(/记录第 3 页/g)).toHaveLength(2);
    expect(md.match(/出处缺失/g)).toHaveLength(1);
    expect(md).toContain("\n\n**用户**：跟进");
    const imagePath = md.match(/!\[照片\]\((.+\.png)\)/)?.[1];
    expect(imagePath).toContain("%20%23");
    expect(readFileSync(path.resolve(dir, decodeURIComponent(imagePath!)))).toEqual(bytes);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
