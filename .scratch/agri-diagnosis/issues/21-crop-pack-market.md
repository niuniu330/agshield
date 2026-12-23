Type: grilling
Status: resolved
Blocked by: 11, 15, 16

## Question

作物技能包与市场——一个功能的完整形状。

- 包的三块结构：元数据、方法论（SKILL.md 一类）、数据指针；三块各自的 schema。
- 安装：从本地文件、从市场清单、还是两者；lock 文件校验什么（哈希、版本、来源）。
- 市场：静态 JSON 清单托管在哪；刷新机制；能否离线。
- 第三方包能改什么：提示词、工具声明、检索参数、检测模型；各改到什么程度就被视为「危险」。
- 后果归属：安装第三方包时的风险提示文案与确认；出问题时如何卸载回滚。
- 包与工作区的绑定：一个区装几个包；切换包是否重载会话。
- 官方水稻包与第三方包的差异：能力上是否只是内容不同。

产出是「包 schema + 安装流程 + 市场格式 + 风险边界」四段。

## Answer

**定案 ADR：docs/adr/0027 §21 + 0006/0009.md**（本仓）

包=pack.json+skills/*/SKILL.md+references/+detector.json；安装=本地目录/git(clone)/静态清单；lock 不做（单机无供应链面）；scripts/ 忽略并警告；第三方包 libraries 收窄为 [user-archive]（结构性）；与工作区无绑定（会话级选择）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
