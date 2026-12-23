// 产物断言（票 02 Q5 硬护栏）：构建产物里不得出现 `from "sqlite"`（node: 前缀被剥 = 第三方包误加载）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(cjs|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const bad = [];
for (const f of walk(fileURLToPath(new URL("../dist", import.meta.url)))) {
  const text = readFileSync(f, "utf8");
  if (/from\s+["']sqlite["']|require\(["']sqlite["']\)/.test(text)) bad.push(f);
}
if (bad.length > 0) {
  console.error("构建断言失败：产物中存在裸 `sqlite` 导入（node: 前缀被剥离）：");
  for (const f of bad) console.error("  " + f);
  process.exit(1);
}
console.log("断言通过：无裸 `sqlite` 导入。");
