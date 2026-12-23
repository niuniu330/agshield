Type: grilling
Status: resolved
Blocked by: 06

## Question

定上下文装配与系统提示词分段：

- 系统提示词分几段、顺序如何（身份、领域规则、工作区、技能包、日期与地区、记忆、会诊指引）。
- 每段常驻还是按需；按需段的触发条件。
- 冲突优先级：领域规则与技能包矛盾时谁压谁。
- 历史裁剪：保留多少轮、工具结果怎么截断。
- 工具声明怎么进请求：全量还是按需收窄。
- 提示词变更如何被记录（与 05 的持久化对齐）。
- 一次请求的 token 预算怎么分配（分段预算，不是硬截断）。

产出是一张「段清单 + 顺序 + 预算」表；票 27 的语料生产按它填内容。

参考：pi 的系统提示词构建与 section patch（`packages/coding-agent/docs/session-format.md`）。

## Answer

**定案 ADR：docs/adr/0023.md**（本仓）

系统提示词八段定序：身份→领域规则(最高优先级压过 skill)→工作区与农时(日期到天/省份/地址)→作物方法论(全文常驻)→检测器说明→设备字段→记忆(名字+简述+日期+id)→出处格式。无 token 硬截断；工具声明按 skill 收窄 library 枚举。渐进披露 v1 简化为全文常驻（无文件工具，偏离已记录）。语料正文见 packages/domain/src/prompt.ts 与 assets/packs/rice/。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
