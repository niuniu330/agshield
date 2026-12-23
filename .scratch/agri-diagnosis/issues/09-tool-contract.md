Type: grilling
Status: resolved
Blocked by: 06

## Question

定工具契约与工具注册表：

- 声明形态：name / description / JSON Schema 参数；描述怎么写才能让模型选对工具。
- 结果双面：给模型的文本内容、给程序的 `structuredContent`、给 UI 的 details；三者各自装什么。
- 只读约束：工具是否全部只读；写操作（如记忆写入）走工具还是走钩子。
- 终止语义：工具能否宣告一轮结束。
- 注册表归谁：底座固定注册，还是按技能包/工作区动态增删。
- 工具错误：抛错与返回错误文本的区别，模型看到什么。
- 调用超时与并发：一次响应多个工具调用时并发还是串行。

产出是「工具结果契约」的定稿；票 09 的扩展面与所有功能票的工具都按它写。

参考：pi 的 `packages/agent/src/types.ts:424-446`（`content` / `details` / `structuredContent` / `terminate`）、`types.ts:478-500`（`AgentTool`）、`packages/ai/src/types.ts:779`（`Tool`）。

## Answer

**定案 ADR：docs/adr/0024.md**（本仓）

pi 四件套契约（content/details/structuredContent/terminate）+ JSON Schema 声明；全只读、isError 与抛错等价、桥超时 60s、批默认并行。工具面修订：六领域工具 + report_diagnosis/propose_memory（零副作用结构化回报，terminate:true）+ MCP 动态工具——对 ADR-0003 窄口修订。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
