import { defineConfig } from "tsup";

// 双构建（票 02 Q5）：main/preload/agent 走 tsup；renderer 走 Vite（见 vite.config.ts），永不交叉。
const common = {
  target: "node24",
  sourcemap: true,
  // removeNodeProtocol: false —— node:sqlite 只有带前缀的内置入口；
  // tsup 去掉 `node:` 会错误解析为第三方 sqlite 包（zcode tsup.config.ts:258 实测坑）。
  removeNodeProtocol: false,
  splitting: false,
  keepImportExtensions: true,
};

export default defineConfig([
  {
    ...common,
    entry: { "main/index": "src/main/index.ts", "yolo/worker": "src/main/yolo/worker.ts" },
    outDir: "dist",
    format: ["esm"],
    platform: "node",
    // native 模块与 workspace 包不打包，运行时解析
    external: ["electron", "onnxruntime-node", "@agri/domain", "@agri/harness", "zod"],
    clean: true,
    shims: { "process.require": true },
  },
  {
    ...common,
    entry: { "preload/index": "src/preload/index.ts" },
    outDir: "dist",
    format: ["cjs"],
    platform: "node",
    external: ["electron"],
    // preload 必须是 CJS 单文件 .cjs（沙箱 preload 不支持 ESM import，票 02 Q5）
    outExtension: () => ({ js: ".cjs" }),
  },
  {
    ...common,
    entry: { "agent/index": "src/agent/index.ts" },
    outDir: "dist",
    format: ["esm"],
    platform: "node",
    external: ["electron", "onnxruntime-node", "@agri/domain", "@agri/harness", "zod"],
    shims: { "process.require": true },
  },
]);
