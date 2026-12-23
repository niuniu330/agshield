# 扩展信任级别与子代理机制（票 11 / 12 / 18）

## 扩展信任（票 11）

| 形态 | 级别 | v1 决定 |
|---|---|---|
| skill（Agent Skills，纯声明式） | 低 | **要**。注入形态 = name/description/location + 正文（v1 全文常驻，见 0023 的偏离说明）；命中判定由模型按 description 自行判断 |
| MCP（stdio + streamable-HTTP） | 中 | **要**。协议零扩展（ADR-0014）；暴露策略只留 `direct`/`hidden`；认证只到静态 header（支持 `${ENV}` 展开），**留 `McpAuth` 接口缝**（形状对齐 pi 的 AuthProvider：`token()` + `onUnauthorized()`）——补 OAuth 时只换实现 |
| 代码级扩展 | **高** | **不要**（票 01 新裁）：给市场分发 RCE 通道，且在固定工具面下无一有落点 |

第三方包安装 = 本地目录（含 pack.json 校验）/ git URL（`git clone`，无 git 时明确提示）/ 静态市场清单；**签名/哈希校验不做**，只提示风险（后果自担，旧仓票 16/23 前提）。`scripts/` 目录出现即忽略并警告（零可执行代码）。第三方包**读不到官方库**（schema 收窄 `library` 枚举，结构性保证，ADR-0006）。扩展**不能**改系统提示词正文、不能增删领域工具；第三方 MCP 可增删自己的工具（协议级，中信任）。

## 子代理机制（票 12 / 18）

**同进程子会话**（票 01 约束 2）：`consult_experts` 工具执行 → 编排器（`packages/domain/src/consult.ts`）为每位专家构造**完整 `Agent` 实例**（自己的上下文/工具/AbortController/轮次上限 maxTurns=6）。**上下文隔离**：专家只看会诊单（focus + 用户描述 + 传感器读数 + 检测提示 + 原图引用经 asset.read 取图），**彼此不可见**、看不到主会话全文、看不到其他专家意见。**工具面** = 主会话减去 `recall_memory` / `consult_experts` / 两个回报工具（递归护栏 + 领域裁剪，落在构造处，票 03 §3）。**结构化回报**（ADR-0007 的"无机制保证"缺口，本票补上）：专家系统提示词强制要求结尾输出 fenced JSON `{verdict, confidence, rationale, citations[]}`；编排器 lenient 解析（最后含 verdict 的围栏块），解析失败降级为自由文本 rationale（**结构约定 + 宽容解析**，不保证字段存在但给了高概率形状）。**并发**三路并行（上限 3）；每位专家超时 180s → 未能到席（GLOSSARY）。**汇总**由主会话自由推理（非投票）；三态：unanimous / partial / disputed；**分歧二轮**：`consult_experts(experts:[分歧专家])` 指定到席名单，二轮看不到一轮结论（新实例天然满足）。**成本门控**：`beforeToolCall` 钩子拦截 `consult_experts` → evt `tool.confirm` → 渲染层确认卡 → `tool.confirmDecision` 回传（2 分钟无响应视为取消）；设置可关。子会话不落库（0022）。
