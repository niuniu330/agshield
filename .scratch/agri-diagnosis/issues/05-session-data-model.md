Type: grilling
Status: resolved
Blocked by: 04

## Question

定会话真相源与持久化数据模型：

- 真相源：事件日志（可重放）、关系行表（可查询）、还是只存行投影。
- 「要重放什么，就必须持久化什么」：逐项判定——消息、工具调用与结果、系统提示词的每次变更、中断的一轮、子会话。
- 表结构：会话、消息、工具调用、资产、工作区、记忆，各表字段与索引。
- 资产寻址：内容哈希还是路径；缩略图与原件的关系；配额与清理。
- 中断轮的终态：算完成、算失败、还是标记为中断；重启后是否自动续跑。
- UI 消费什么单位：整轮快照还是增量行；行类型清单。
- 迁移与版本：schema 版本号与升级策略。

产出是一张「表 + 字段 + 行类型」的清单，05 之后的图与 25 的 UI 都从它派生。

参考：pi 的 `packages/coding-agent/docs/session-format.md`（JSONL 树，`id/parentId`，v3；系统提示词按 section 名 patch 持久化）；zcode 的 `packages/services/src/project-storage/schema.ts:4`（sqlite 表集中定义）。

## Answer

**定案 ADR：docs/adr/0022.md**（本仓）

真相源=行表（session_row 的 kind+payload JSON），无独立事件日志——投影产出的行本身落库，「要重放什么就持久化什么」落在行上。七张表 + FTS2 + user_doc/kv/schema_migration（checksum 迁移、WAL）。资产 sha256 内容寻址、软上限 2GB 绝不自动删。行类型=8 种（ConversationRow）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
