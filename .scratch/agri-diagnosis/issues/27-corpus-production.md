Type: task
Status: resolved
Blocked by: 07, 14, 18

## Question

语料生产——产出提示词正文与面向用户的文案，不做新裁决。

- 身份段与领域规则段的正文（按票 07 的分段表填空）。
- 诊断流程的软引导文本：分期提示、追问话术、拒答话术、免责声明。
- 三位专家的 systemPrompt 正文（职责、证据偏好、输出要求）。
- 水稻技能包方法论正文（SKILL.md）：季节、品种、区域差异。
- 会诊汇总与分歧呈现的文本模板。
- 术语与措辞审查：与 `GLOSSARY.md` 对齐，不用同义词漂移。

产出是一组可直接进代码库的文本文件。本票由 agent 起草，用户逐段确认。

## Answer

**定案 ADR：docs/adr/0027 §27.md**（本仓）

身份段/领域规则段正文（prompt.ts）；三专家 systemPrompt（consult.ts）；水稻包 SKILL.md+references×3；会诊确认卡/拒答/免责文案（renderer+领域规则）。术语与 GLOSSARY 逐字对齐（会诊/到席/三态/默认区/工作区）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
