# 边界协议与会话模型：一套信封、两张命令面；行表真相源（票 04 / 05 / 40 / 24）

## 决定

**信封**（票 04）：两个边界共用一套三型信封——`req{id,cmd,params}` / `res{id,ok,result|error{code,message}}` / `evt{evt}`，NDJSON 分帧，全 zod 校验。渲染↔main 走 MessagePort（Channel RPC 最小形态），main↔agent 走 NDJSON stdio（ADR-0015）。**桥请求上行**（agent→main 的 req）是第三条流向：`kb.search` / `memory.recall` / `mcp.call` / `asset.read` 四个（票 03 §3）。版本握手：agent 就绪即发 `ready{protocolVersion}`，main 回 `hello`；版本不一致 ⇒ 杀掉重启（同包同发，不一致只能是残留）。

**命令面**（两张，见 `packages/domain/src/protocol.ts`）：渲染→main 29 条（会话/工作区/记忆/设置/检测器/包/资料库/设备/导出/确认卡）；main→agent 8 条（hello / session.open / session.close / prompt / steer / abort / tool.confirmDecision / shutdown）+ 会诊确认的 evt 往返。错误码用字符串（`timeout` / `aborted` / `invalid` / `internal`）；取消语义：abort 命令 → AbortController，在飞工具标 interrupted，不重放（票 03 §7）。

**会话真相源**（票 05）：**行表（session_row）即真相源**——投影在 agent 侧完成后，行本身落库（`kind` + `payload` JSON 列）；**没有独立事件日志**。「要重放什么，就必须持久化什么」：重放的对象是行（UI 快照直接读行；上下文重建也用行，见票 24），事件不需要重放 ⇒ 不持久化。投影函数因此是"可从行重建"的单向管道，而非事件回放器。七张表 = ADR-0005 的五张 + `workspace`（0020）+ `memory`（0021），另加 FTS5 两张（官方库替身 / 本地资料库）与 `user_doc`、`kv`、`schema_migration`（checksum 迁移）。

**中断与子会话**（票 40）：① 子会话（会诊专家）**不落库**——下钻信息收在 `consultation` 行的 experts 数组里（rationale/verdict/confidence 随行持久化），完整行流仅当次运行内存可见，重启后只能看到结论级信息（已知限制，接受——完整下钻是 v2 语义）。② 进程被杀时的进行中轮：重启/重开时归一化——`toolCall running→interrupted`（输出补「结果随进程中断丢失」）、`assistantText streaming→interrupted`（半截文本保留）、`consultation running→failed`；**不自动续跑、不自动重发**（崩溃若由该轮内容触发，重发即崩溃循环）。③ `turnId` 由 main 在 prompt 时分配，中断后不续用。④ 会话标题 = 首条用户消息截断（UI 可手改，contentEditable）；失败兜底「新会话」。

## Consequences

- 「投影可重放」的表述（ADR-0010）在本仓落地为「投影可重建 + 行持久化」——语义等价，载体从事件改为行。
- 新增一种行 = 投影 + 渲染 + `session_row.kind` 三处同改（刻意摩擦，ADR-0010）。
- 子会话不落库使会诊成本显著降低（3 专家 × 全推理行数不入库）；代价是重启后无下钻——已记录为 v2 缝。
