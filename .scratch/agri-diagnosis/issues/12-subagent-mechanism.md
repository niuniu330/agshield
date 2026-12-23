Type: grilling
Status: resolved
Blocked by: 06, 09

## Question

定子会话与子代理机制（机制，不是会诊本身）：

- 子会话怎么建：每次会诊新建会话，还是主会话内挂子轮。
- 上下文怎么隔：子会话看到什么（只读主会话快照？只看结论卡？只看用户原话与图？）。
- 结果怎么回：自由文本还是结构化（verdict / confidence / rationale 字段）。
- 并发：三专家并行还是串行；并发上限。
- 子会话是否落库、是否出现在会话列表、能不能下钻只读查看。
- 子会话的成本门控：谁决定要会诊、用户能否取消。
- 子代理与工具的关系：子会话是否复用全部工具，还是收窄为只读子集。

结论直接约束票 18（多专家会诊）。

参考：pi 明确没有子代理（`pi/README.md`）；zcode 的子代理运行时文档（`docs/agent-background-subagent-join.md` 等）；OpenAI Agents SDK 的 handoff / agents-as-tools。

## Answer

**定案 ADR：docs/adr/0025.md**（本仓）

同进程子会话：consult_experts→编排器为三专家各建完整 Agent 实例（独立上下文/工具/AbortController/maxTurns=6）；专家只见会诊单、彼此不可见；工具面=主会话减 recall_memory/consult_experts/回报工具；结构化回报=fenced JSON{verdict,confidence,rationale,citations}+宽容解析；并发 3、超时 180s→未能到席；子会话不落库（重启后只见 consultation 行内结论）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
