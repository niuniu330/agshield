# 持久化：node:sqlite + 内容寻址资源，不用 JSONL

会话与资源存 **`node:sqlite` 的 `DatabaseSync`**（Electron **≥35.0.2** 起默认可用，零安装、零 ABI 重编译；37.2.0 有回归、36.7.3 起已修），**不用 pi 的 JSONL append-only 日志**，也不用标注 Experimental 的 `pi-durable`。**五张表**：`session` / `session_row` / `asset` / `asset_ref` / `model_usage`（后经 [ADR-0020](0020-workspace-is-a-domain-entity.md) 增 `workspace`、[ADR-0021](0021-long-term-memory.md) 增 `memory`，**现为七张**）；资源按 **sha256 内容寻址**，大对象不入库，`asset_ref` 记引用，**无引用才删文件**。

## Considered Options

- **pi JSONL append-only**：易审计、可重放，但每次查询要全量重放，且与"UI 消费行投影"的数据面重复。
- **pi-durable**：状态机 + checkpoint，但标 Experimental，且绕开 agent loop。
- **node:sqlite（选定）**：SQL 查询、事务、迁移可控，Electron 内建无需编译。

## Consequences

- **不搬 pi 的 compaction**：v1 不压缩上下文，改用 `transformContext` 挂约 30 行降级兜底。
- 迁移走 `schema_migration` + checksum；WAL 模式；`SAFE_SESSION_ID` 防路径逃逸。
- 配额是**软上限 2 GB + 提示**，**绝不自动删**——用户数据不因配额被静默丢弃。
- 资源落盘：图像存**原件 + 320px 缩略图**，发 LLM 前内存压到长边 1568px，走 **base64 data URI**（不起本地 HTTP 服务）。
