# 工具契约与结构化回报：五领域工具 + 两个结构化回报工具（票 09 / 14 / 19）

> **2026-12-22 修订**：删除 `consult_experts`（多专家会诊已整体移除）。工具面 = **五个只读领域工具 + 两个零副作用的结构化回报工具**。诊断卡与防治决策**分块**：诊断结论字段与防治方案 `prevention` 块分开。

## 决定

**工具契约**（票 09）照 pi 四件套：`content`（给模型）、`details`（给 UI/程序）、`structuredContent`（给程序，**不发模型**）、`terminate`（本批全 terminate 才提前收束）。声明 = name/label/description/JSON Schema parameters + outputSchema。工具全部**只读**；抛错与 `isError:true` 等价（模型都看到错误文本）；桥方法超时 60s；工具批默认并行。

**工具面**（对 ADR-0003 的窄口修订）：**五个只读领域工具**（archive_search / web_search / get_sensor_data / get_camera_snapshot / recall_memory）+ **两个零副作用的结构化回报工具**——`report_diagnosis`（诊断结论卡，`terminate:true`）与 `propose_memory`（记忆提案，`terminate:true`）。两个回报工具**零副作用**（不写库、不写文件；落库由宿主在用户确认后完成），因此"副作用为零"的不变量不破。加上 MCP 动态工具（用户自接的第三方 server，协议级）。

**诊断卡路线（票 14）选 A'（工具化）**：`report_diagnosis` 携带完整 schema（诊断结论：entity/confidence/crop/site/severity/evidence/differentials/citations/caveats/refused；防治方案：独立 `prevention` 块，plans 每条带 timing/phiDays/citationIds/redLineChecked/note）；投影按 `tool_execution_end` 的 toolName 识别产出 `diagnosis` 行；schema 校验失败回错误结果让模型重发。否决 B（文本解析，脆弱）与 C（response_format，与多端点兼容性冲突）。**出处机器可读格式**（票 14 §7）：`citations[]{id, library: shared|pack|user-archive|web|memory, ref, title, url?}`；GB/T 引用写部分号+条目定位，公告写公告号，记忆写记忆 id——L1 判分脚本读同一结构。**多次诊断**：追加新卡不覆盖；改判 = 新卡 + 文本说明。

**记忆提案（票 19）**：`propose_memory{title,brief,body}` → 工具行 structuredContent → UI 确认卡 → 用户点击 → 宿主 `memory.create` 落库。agent 不落库（ADR-0021 宿主介导写入）；本会话不回灌（已知代价：agent 不知是否被保存，可能重复提议——接受）。`body` 复用诊断卡字段（诊断结论 + 可选 prevention 块）。

## Consequences

- 模型可能不调用 `report_diagnosis` ⇒ 诊断链无结论卡：由提示词领域规则（软引导 + "一次诊断以 report_diagnosis 收束"）约束，且 schema 强校验给了模型明确的调用形状；冒烟与评测按"卡是否出现"判 L1。
- 0024 与 0003 冲突处**以本 ADR 为准**（0003 的"五个只读领域工具"不变，新增的两个零副作用回报工具由本条登记；`consult_experts` 已随会诊移除）。
