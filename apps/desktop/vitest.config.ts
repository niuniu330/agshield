import { defineConfig } from "vitest/config";

// desktop 的测试只跑 test/（node 环境，node:sqlite 可用）；renderer 无单测（e2e 冒烟走 scripts/smoke.mjs）。
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
