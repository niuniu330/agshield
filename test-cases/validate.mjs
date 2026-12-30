#!/usr/bin/env node
/// <reference types="node" />
/** 校验用户交互测试样例的结构与图片完整性（零网络、零依赖）。 */
import { readFileSync, existsSync, readdirSync, openSync, readSync, closeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(readFileSync(join(root, "index.json"), "utf8"));
// 与 packages/domain/src/rows.ts 的 ROW_KINDS 保持一致
const ROW_KINDS = new Set([
  "userInput", "assistantText", "reasoning", "toolCall", "diagnosis", "imageAsset", "sensorSnapshot",
  "imageEvidence", "preventionPlan", "askUser", "degrade", "notice", "sources",
]);
const errors = [];
const seen = new Set();
const crops = new Set();
let totalTurns = 0;
const usedImages = new Set();

for (const entry of index.scenarios) {
  const path = join(root, entry.file);
  if (!existsSync(path)) { errors.push(`缺少场景文件 ${entry.file}`); continue; }
  const scene = JSON.parse(readFileSync(path, "utf8"));
  if (scene.id !== entry.id) errors.push(`${entry.file}: id 与 index.json 不一致`);
  if (seen.has(scene.id)) errors.push(`重复场景 id ${scene.id}`);
  seen.add(scene.id);
  crops.add(scene.cropPack);
  if (entry.cropPack !== scene.cropPack) errors.push(`${scene.id}: cropPack 不一致`);
  if (!Array.isArray(scene.turns) || scene.turns.length < 5) errors.push(`${scene.id}: 少于 5 轮对话`);
  if (!scene.workspace || !scene.context || !Array.isArray(scene.capabilities)) errors.push(`${scene.id}: 缺少 workspace/context/capabilities`);

  scene.turns.forEach((t, i) => {
    const tag = `${scene.id}#${i + 1}`;
    if (t.turn !== i + 1) errors.push(`${tag}: turn 编号不连续`);
    if (!t.user || !t.intent || !t.expected) errors.push(`${tag}: 缺少 user/intent/expected`);
    if (!Array.isArray(t.expected.must) || t.expected.must.length === 0) errors.push(`${tag}: 缺少 must 判定要点`);
    if (!Array.isArray(t.expected.forbidden)) errors.push(`${tag}: 缺少 forbidden 判定要点`);
    if (!Array.isArray(t.expected.rows) || t.expected.rows.some((k) => !ROW_KINDS.has(k))) {
      errors.push(`${tag}: expected.rows 含非法会话行类型`);
    }
    for (const spec of t.expected.tools ?? []) {
      if (typeof spec !== "object" || spec === null || typeof spec.tool !== "string" || spec.tool.length === 0) {
        errors.push(`${tag}: expected.tools 条目必须是 { tool, match?, soft? } 对象（旧式带参数字符串已废弃）`);
      } else if (spec.match !== undefined && (typeof spec.match !== "object" || spec.match === null || Array.isArray(spec.match))) {
        errors.push(`${tag}: expected.tools[].match 必须是对象`);
      }
    }
    if (!Array.isArray(t.images)) errors.push(`${tag}: images 必须是数组`);
    for (const img of t.images ?? []) {
      const full = resolve(dirname(path), img);
      usedImages.add(full);
      if (!existsSync(full)) { errors.push(`${tag}: 图片不存在 ${img}`); continue; }
      const head = Buffer.alloc(3);
      const fd = openSync(full, "r");
      try {
        readSync(fd, head, 0, 3, 0);
      } finally {
        closeSync(fd);
      }
      if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
        errors.push(`${tag}: 图片不是 JPEG ${img}`);
      }
    }
  });
  totalTurns += scene.turns.length;
}

// 检查磁盘上所有图片都被引用，且来源清单存在
const sources = readFileSync(join(root, "SOURCES.md"), "utf8");
for (const entry of index.scenarios) {
  const dir = resolve(root, dirname(entry.file), "images");
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)) {
    const full = join(dir, f);
    if (!usedImages.has(full)) errors.push(`未被引用的图片 ${full}`);
    if (!sources.includes(f)) errors.push(`SOURCES.md 缺少 ${f} 的来源记录`);
  }
}

if (errors.length > 0) {
  console.error(`校验失败（${errors.length} 项）：\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log(`校验通过：${index.scenarios.length} 套场景 · ${totalTurns} 轮对话 · ${usedImages.size} 张真实图片 · 作物 ${[...crops].join(", ")}`);
