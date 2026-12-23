Type: grilling
Status: resolved
Blocked by: 03

## Question

定跨边界协议与事件面：

- 有几个边界（渲染↔主、主↔agent），每个边界用一套信封还是共用一套。
- 信封形态：JSON-RPC 风格（id 关联请求/响应）、自定 record、还是直接传消息对象。
- 命令面清单：会话、工具、设置、确认、取消——逐条列名与参数。
- 事件面清单：流式增量、工具开始/结束、状态变更、错误、子会话事件。
- 版本握手：两端版本不一致时怎么办。
- 流式与断线恢复：agent 重启后，进行中的一轮如何收场。
- 错误码与取消语义。

产出是一张「命令 / 事件表」：后面的会话行投影（05）与 UI 渲染（25）都从它派生，不能各写一份。

参考：pi 的 `rpc.md` 四类记录（command / response / session event / extension UI）；zcode 的 `docs/architecture/communication-protocol-layers.md`（内容 / 信封 / 通道三层）。

## Answer

**定案 ADR：docs/adr/0022.md**（本仓）

一套信封（req/res/evt，NDJSON+zod）两个边界共用；渲染→main 29 条命令、main→agent 8 条 + 四个桥方法上行（kb.search/memory.recall/mcp.call/asset.read）；版本握手 ready/hello，不一致杀掉重启；错误码字符串、abort→interrupted 不重放。详见 docs/adr/0022 与 packages/domain/src/protocol.ts。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
