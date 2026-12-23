// 开发/运行辅助：构建（双构建永不交叉）后启动 Electron。dev 与 start 同义（源码交付，无打包）。
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const electronBin = resolve(root, "node_modules/electron/cli.js");
const hasBuiltMain = spawnSync("node", ["-e", "require('fs').accessSync('" + resolve(root, "dist/main/index.js").replace(/\\/g, "\\\\") + "')"], { stdio: "ignore" }).status === 0;
if (!hasBuiltMain) {
  console.error("请先构建：pnpm --filter @agri/desktop build");
  process.exit(1);
}

const r = spawnSync(process.execPath, [electronBin, "."], {
  stdio: "inherit",
  cwd: root,
  env: process.env,
});
process.exitCode = r.status ?? 0;
