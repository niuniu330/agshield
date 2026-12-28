/**
 * 会话导出（票 08 §6：Markdown + 图片文件夹；不做 PDF）。
 */
import { dialog } from "electron";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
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

  const lines: string[] = [`# ${title}`, "", `> 导出自「Agshield」· ${new Date().toLocaleString("zh-CN")}`, ""];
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
          // 旧版诊断卡内联防治块（历史会话）；新会话由独立的 preventionPlan 行导出
          c.prevention && c.prevention.plans.length > 0
            ? `## 防治决策${c.prevention.redLineSummary ? `（${c.prevention.redLineSummary}）` : ""}\n${c.prevention.plans.map((t) => `  - ${t.name}${t.dosage ? ` ${t.dosage}` : ""}${t.timing ? `（${t.timing}）` : ""}${t.phiDays ? ` · 安全间隔期 ${t.phiDays} 天` : ""}${t.redLineChecked ? " · 已核对禁限用名录" : ""}${t.citationIds.length > 0 ? ` [${t.citationIds.join(",")}]` : ""}`).join("\n")}`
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
      case "preventionPlan":
        lines.push(
          `## ${row.title}${row.redLineSummary ? `（${row.redLineSummary}）` : ""}`,
          ...row.plans.map((t) => {
            const parts = [t.timing ? `（${t.timing}）` : "", t.dosage ? ` ${t.dosage}` : "", t.phiDays ? ` · 安全间隔期 ${t.phiDays} 天` : "", t.redLineChecked ? " · 已核对禁限用名录" : "", t.citationIds.length > 0 ? ` [${t.citationIds.join(",")}]` : "", t.note ? ` · ${t.note}` : ""].filter(Boolean);
            return `  - ${t.name}${parts.join("")}`;
          }),
          "",
        );
        break;
      case "imageEvidence": {
        const p = saveImage(imagesDir, row.assetId, imageCount + 1);
        if (p) {
          imageCount += 1;
          lines.push(`![图像证据 ${imageCount}](./${path.basename(imagesDir)}/${path.basename(p)})`, "");
        }
        lines.push(
          `**图像证据**：${row.title}${row.description ? ` —— ${row.description}` : ""}`,
          ...row.notes.map((n) => `- ${n}`),
          ...(row.boxes.length > 0 ? [`- 标注：${row.boxes.map((b) => `${b.label || "区域"}（x=${b.x.toFixed(2)}, y=${b.y.toFixed(2)}, w=${b.w.toFixed(2)}, h=${b.h.toFixed(2)}）`).join("；")}`] : []),
          "",
        );
        break;
      }
      case "askUser":
        lines.push(`**追问**：${row.question}`, ...row.options.map((o) => `- ${o.label}`), "");
        break;
      case "degrade":
        lines.push(
          `## ${row.title}`,
          ...row.candidates.map((c) => `- **${c.name}**${c.fits ? ` · 符合：${c.fits}` : ""}${c.need ? ` · 待确认：${c.need}` : ""}`),
          row.lacks ? `- 还缺什么依据：${row.lacks}` : "",
          "",
        );
        break;
      case "notice":
        lines.push(`> ${row.tone === "warn" ? "⚠️ " : ""}${row.text}`, "");
        break;
      case "sources":
        lines.push("**来源**", ...row.items.map((it, i) => `- [${it.id ?? i + 1}] ${it.title}${it.ref ? ` — ${it.ref}` : ""}`), "");
        break;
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

function saveImage(imagesDir: string, assetId: string, index: number): string | null {
  try {
    if (!existsSync(imagesDir)) mkdirSync(imagesDir, { recursive: true });
    const bytes = assets.readAssetBytes(assetId);
    if (!bytes) return null;
    const target = path.join(imagesDir, `img-${index}.${imageExtOf(bytes)}`);
    writeFileSync(target, bytes);
    return target;
  } catch {
    return null;
  }
}
