/**
 * 会话导出（票 08 §6：Markdown + 图片文件夹；不做 PDF）。
 */
import { dialog } from "electron";
import { writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import path from "node:path";
import type { ConversationRow } from "@agri/domain";
import * as assets from "./assets.js";
import type { MainContext } from "./handlers.js";

export async function exportSession(ctx: MainContext, sessionId: string, title: string, rows: ConversationRow[]): Promise<{ path: string; images: number }> {
  const res = await dialog.showSaveDialog({
    title: "导出会话",
    defaultPath: path.join(ctx.dirs.exports, `${title.replace(/[\\/:*?"<>|]/g, "_") || "会话"}-${new Date().toISOString().slice(0, 10)}.md`),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (res.canceled || !res.filePath) return { path: "", images: 0 };
  const target = res.filePath;
  const imagesDir = `${target.replace(/\.md$/, "")}-images`;
  let imageCount = 0;

  const lines: string[] = [`# ${title}`, "", `> 导出自「农业诊断工作台」· ${new Date().toLocaleString("zh-CN")}`, ""];
  for (const row of rows) {
    switch (row.kind) {
      case "userInput":
        lines.push(`**用户**：${row.text}`, "");
        for (const assetId of row.assetIds) {
          const p = saveImage(imagesDir, assetId, imageCount + 1);
          if (p) {
            imageCount += 1;
            lines.push(`![图像 ${imageCount}](./${path.basename(imagesDir)}/${path.basename(p)})`, "");
          }
        }
        break;
      case "assistantText":
        lines.push(row.text, "");
        break;
      case "toolCall":
        if (row.status !== "interrupted") {
          lines.push(`<details><summary>🔧 ${row.label}（${row.status === "error" ? "出错" : "完成"}${row.durationMs ? ` · ${row.durationMs}ms` : ""}）</summary>`, "", "```", row.output ?? "", "```", "</details>", "");
        }
        break;
      case "diagnosis": {
        const c = row.card;
        lines.push(
          `## 诊断结论：${c.entity}（置信 ${c.confidence}）`,
          "",
          `- 作物：${c.crop}${c.site ? ` · ${c.site}` : ""}${c.severity ? ` · 严重程度：${c.severity}` : ""}`,
          c.evidence.length > 0 ? `- 依据：${c.evidence.join("；")}` : "",
          c.treatments.length > 0
            ? `- 防治建议：\n${c.treatments.map((t) => `  - ${t.name}${t.dosage ? ` ${t.dosage}` : ""}${t.timing ? `（${t.timing}）` : ""}${t.phiDays ? ` · 安全间隔期 ${t.phiDays} 天` : ""}`).join("\n")}`
            : "",
          c.citations.length > 0 ? `- 出处：${c.citations.map((x) => `${x.title}（${x.ref}）`).join("；")}` : "",
          c.caveats.length > 0 ? `- 说明：${c.caveats.join("；")}` : "",
          c.refused ? "- ⚠️ 拒答卡（超出官方资料范围）" : "",
          "",
        );
        break;
      }
      case "sensorSnapshot":
        lines.push(
          `**传感器快照**（${new Date(row.capturedAt).toLocaleString("zh-CN")}）：气温 ${row.fields.airTempC}℃ · 湿度 ${row.fields.airHumidityPct}% · 叶面湿度 ${row.fields.leafWetnessPct}% · 光照 ${row.fields.lightUmol} μmol · 土温 ${row.fields.soilTempC}℃ · 土湿 ${row.fields.soilHumidityPct}%`,
          "",
        );
        break;
      case "consultation": {
        lines.push(`## 专家会诊（${row.state.consensus ?? row.state.status}）`, "");
        for (const e of row.state.experts) {
          lines.push(e.attended ? `- **${e.name}**：${e.verdict ?? ""}（置信 ${e.confidence ?? "?"}）${e.rationale ? ` —— ${e.rationale}` : ""}` : `- **${e.name}**：未能到席（${e.error ?? ""}）`);
        }
        lines.push("");
        break;
      }
      case "imageAsset":
      case "reasoning":
      default:
        break;
    }
  }
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, lines.filter((l) => l !== "").join("\n") + "\n", "utf8");
  return { path: target, images: imageCount };
}

function saveImage(imagesDir: string, assetId: string, index: number): string | null {
  try {
    if (!existsSync(imagesDir)) mkdirSync(imagesDir, { recursive: true });
    const meta = assets.assetMeta(assetId);
    const ext = meta?.mime.includes("png") ? "png" : "jpg";
    const target = path.join(imagesDir, `img-${index}.${ext}`);
    if (!assets.copyAssetTo(assetId, target)) return null;
    return target;
  } catch {
    return null;
  }
}

export { existsSync, copyFileSync };
