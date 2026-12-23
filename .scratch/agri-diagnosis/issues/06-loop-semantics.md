Type: grilling
Status: resolved
Blocked by: 05

## Question

定循环与轮次语义：

- 循环形态：`while (有工具调用)` 的模型驱动循环，还是带显式阶段的状态机。判据是「领域诊断需要软引导但允许跳步」。
- 一次 run 的边界：用户发一句话到什么时候算结束；多次工具调用算一轮还是多轮。
- 钩子要开哪些：请求前改写、工具前/后拦截、轮末、追加用户消息（steering / follow-up）。
- 取消：用户点停止时，正在跑的工具怎么收场；部分输出留不留。
- 提前终止：工具能否宣告「到此为止」。
- 不收敛兜底：工具反复失败的次数上限与收场方式。
- 不做上下文压缩（见票 01）时，超长会话的兜底是什么：拒绝、提示新开会话、还是截断。

参考：pi 的 `packages/agent/src/agent-loop.ts:111-340`（`runLoop` 共享、两种入口）、`packages/agent/src/types.ts:193-344`（钩子全集）；OpenAI Agents SDK 的 `max_turns` 封顶。

## Answer

**定案 ADR：docs/adr/0023.md**（本仓）

模型驱动 while(有工具调用) + steering/follow-up/abort/并行工具批（pi 语义子集）；新增 maxTurns=32 封顶（触顶不执行、回错误结果、run 结束）作不收敛兜底；钩子子集 convertToLlm/transformContext(缝)/before/afterToolCall/getSteering/getFollowUp。不做压缩：溢出走 usage 闸门（>80% 提示 + context_length_exceeded 翻译）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
