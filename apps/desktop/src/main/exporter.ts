/**
 * 会话导出（票 08 §6：Markdown + 图片文件夹；不做 PDF）。
 */
import { dialog } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatAnswerRow, type Citation, type ConversationRow } from "@agri/domain";
import * as assets from "./assets.js";

export interface ExportSessionDeps {
  /** 导出文件的默认落盘目录。 */
  exportsDir: string;
  /** 读取资产原图；不存在返回 null。 */
  readOriginal(assetId: string): Promise<Buffer | null>;
  /** 生成默认文件名用的日期戳，默认系统时钟。 */
  now?: () => Date;
}

export async function exportSession(deps: ExportSessionDeps, title: string, rows: ConversationRow[]): Promise<{ path: string; images: number; missing: number }> {
  const today = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
  const res = await dialog.showSaveDialog({
    title: "导出会话",
    defaultPath: path.join(deps.exportsDir, `${title.replace(/[\\/:*?"<>|]/g, "_") || "会话"}-${today}.md`),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (res.canceled || !res.filePath) return { path: "", images: 0, missing: 0 };
  const target = res.filePath;
  const imagesDir = `${target.replace(/\.md$/, "")}-images`;
  const images = new Map<string, string>();
  const missing = new Set<string>();
  const imageLink = async (assetId: string, label: string): Promise<string> => {
    const previous = images.get(assetId);
    if (previous) return `![${label}](${previous})`;
    const bytes = await deps.readOriginal(assetId);
    if (!bytes) {
      missing.add(assetId);
      return "> " + label + "原件缺失，未导出";
    }
    if (images.size === 0) await mkdir(imagesDir, { recursive: true });
    const filename = `img-${assetId.slice(0, 16)}.${imageExtOf(bytes)}`;
    await writeFile(path.join(imagesDir, filename), bytes);
    const link = `./${encodeURIComponent(path.basename(imagesDir))}/${filename}`;
    images.set(assetId, link);
    return `![${label}](${link})`;
  };

  const lines: string[] = [`# ${title}`, "", `> 导出自「Agshield」· ${new Date().toLocaleString("zh-CN")}`, ""];
  const citations = new Map<string, Citation[]>();
  const referenced = new Set<string>();
  for (const row of rows) {
    if (row.kind === "userInput") {
      for (const id of row.assetIds) referenced.add(row.turnId + ":" + id);
    }
    if (row.kind !== "diagnosis") continue;
    const refs = citations.get(row.turnId) ?? [];
    refs.push(...row.card.citations);
    citations.set(row.turnId, refs);
  }
  for (const row of rows) {
    switch (row.kind) {
      case "userInput":
        lines.push(`**用户**：${row.text}`, "");
        for (const assetId of row.assetIds) {
          lines.push(await imageLink(assetId, "照片"), "");
        }
        break;
      case "assistantText":
      case "diagnosis":
      case "preventionPlan":
        lines.push(formatAnswerRow(row, citations.get(row.turnId)), "");
        break;
      case "toolCall":
        if (row.status !== "interrupted") {
          lines.push(`<details><summary>🔧 ${row.label}（${row.status === "error" ? "出错" : "完成"}${row.durationMs ? ` · ${row.durationMs}ms` : ""}）</summary>`, "", "```", row.output ?? "", "```", "</details>", "");
        }
        break;
      case "sensorSnapshot":
        lines.push(
          `**传感器快照**（${new Date(row.capturedAt).toLocaleString("zh-CN")}）：气温 ${row.fields.airTempC}℃ · 湿度 ${row.fields.airHumidityPct}% · 叶面湿度 ${row.fields.leafWetnessPct}% · 光照 ${row.fields.lightUmol} μmol · 土温 ${row.fields.soilTempC}℃ · 土湿 ${row.fields.soilHumidityPct}%`,
          "",
        );
        break;
      case "imageAsset":
        if (row.source === "camera" && !referenced.has(row.turnId + ":" + row.assetId)) {
          lines.push(await imageLink(row.assetId, "摄像头当前帧"), "");
        }
        break;
      case "reasoning":
      default:
        break;
    }
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, lines.join("\n").trimEnd() + "\n", "utf8");
  return { path: target, images: images.size, missing: missing.size };
}

/** 图片扩展名按文件头真实格式决定：旧资产可能存在 MIME 误标（WebP 被记为 jpeg）。 */
function imageExtOf(bytes: Buffer): string {
  const mime = assets.sniffImageMime(bytes);
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/bmp") return "bmp";
  if (mime === "image/gif") return "gif";
  return "bin";
}
