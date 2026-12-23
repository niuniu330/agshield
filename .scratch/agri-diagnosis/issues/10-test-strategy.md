Type: grilling
Status: resolved
Blocked by: 05, 09

## Question

定测试与评测策略：

- 五层各测什么：事件流、工具、适配器、会话与投影、端到端。
- 非确定性怎么破：假 provider 的形态，录制重放的边界。
- 领域评测：诊断卡与防治建议怎么判对错；谁来标；判的是「有没有出处」还是「结论是否正确」。
- 评测产出是报告还是门控：不达标能否拦住发布（v1 无发布，对应「能否拦住合入」）。
- e2e 的边界：真启 agent 进程还是只到协议层。
- 什么不测，为什么。

参考：pi 的 `packages/evals`；zcode 的测试布局。

## Answer

**定案 ADR：docs/adr/0018 + 实现.md**（本仓）

vitest 包内单测（harness 循环/LLM wire/MCP stdio 真子进程、domain 投影/协议/提示词/报告解析/历史重建、desktop L1 判据/包结构/官方库与用户库 FTS）+ 一条 e2e 冒烟（scripts/smoke.mjs：agent 进程 + 假 provider 走到 diagnosis 行，零网络）。假 provider=createFauxStreamFn 插在 StreamFn 缝。评测（L4/L5）只留位置：judge.ts 可复用，运行器未实现（known-gaps #3）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
