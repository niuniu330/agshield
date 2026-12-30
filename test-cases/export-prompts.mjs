#!/usr/bin/env node
/// <reference types="node" />
/** 从 conversation.json 生成可直接复制粘贴的 prompts.md（含每轮图片路径）。 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(readFileSync(join(root, "index.json"), "utf8"));
/** @type {Record<string, string>} */
const PACK_NAME = { "builtin-rice": "水稻", "builtin-maize": "玉米", "builtin-wheat": "小麦" };
const out = [
  "# 可直接复制粘贴的提示词手册",
  "",
  "由 `node test-cases/export-prompts.mjs` 从 `conversation.json` 自动生成，不要手改。",
  "",
  "## 怎么跑",
  "",
  "1. 左侧点 **设置 → 模型设置**，填好多模态端点并测试连通。",
  "2. 左侧点 **新建对话**，在输入条左下角选作物技能包（会话一旦开始就不能切换）；S02 需先 **新建工作区** 并配好传感器/摄像头。",
  "3. 按下面每套场景的顺序，**同一个会话里连续发 5 轮**：先贴/拖入该轮图片到输入框，再把 ```text 代码块里的原话复制进输入框，按 Enter 发送。",
  "4. 核对预期：见同场景 `conversation.json` 的 `expected.must` / `expected.forbidden`。",
  "",
  "图片也可以直接在本文件对应路径上用资源管理器打开，拖进输入框。",
  "",
];

for (const [n, entry] of index.scenarios.entries()) {
  const scene = JSON.parse(readFileSync(join(root, entry.file), "utf8"));
  const dir = dirname(entry.file);
  const ws = scene.workspace;
  const dev = Object.entries(ws.devices ?? {}).filter(([, v]) => v).map(([k]) => k);
  out.push(`## ${n + 1}. ${scene.id} — ${scene.title}`, "");
  out.push(`- 作物技能包：**${PACK_NAME[scene.cropPack] ?? scene.cropPack}**（\`${scene.cropPack}\`）`);
  out.push(`- 工作区：${ws.mode === "default" ? "默认区" : `新建工作区「${ws.name}」，省份 ${ws.province}`}；设备：${dev.length ? dev.join(" + ") : "无"}；记忆：${ws.memoryWritable ? "可写" : "不写"}`);
  out.push(`- 背景：${scene.context.today} · ${scene.context.region} · ${scene.context.growthStage}`);
  out.push("");
  for (const t of scene.turns) {
    out.push(`### 第 ${t.turn} 轮`);
    if (t.images.length) {
      out.push(`图片：\`${t.images.map(/** @param {string} i */ (i) => `${dir}/${i}`).join("` 、 `")}\``);
    } else {
      out.push("图片：无");
    }
    out.push("```text");
    out.push(t.user);
    out.push("```");
    out.push("");
  }
}

writeFileSync(join(root, "prompts.md"), out.join("\n"), "utf8");
console.log(`已生成 prompts.md：${index.scenarios.length} 套场景 · ${index.scenarios.reduce(/** @param {number} s @param {{ turns: number }} e */ (s, e) => s + e.turns, 0)} 轮提示词`);
