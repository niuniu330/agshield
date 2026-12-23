# UI 数据面：行投影在 agent 侧完成，UI 只装配不推断

渲染进程消费的唯一数据单位是**会话行（`ConversationRow`）**，而**投影在 agent 侧完成**——一个纯函数把事件日志变成行数组；UI 只按行装配，**不做任何语义推断**。传输是**快照 + 封闭增量集**。共 **8 种行**：`userInput` / `assistantText` / `reasoning` / `toolCall` / `diagnosis` / `imageAsset` / `sensorSnapshot` / `consultation`。这套形态借自 zcode 的 UI 事件投影（见 [`research/zcode-ui-event-projection.md`](../../.scratch/agri-diagnosis-wayfinding/research/zcode-ui-event-projection.md)）。

## Considered Options

- **UI 直接从事件日志推导**：少一层投影代码，但语义散落在 UI 里，"什么算一次诊断"会有多处不一致的实现。
- **agent 侧投影（选定）**：投影是纯函数、可测试、单一真相；UI 变成哑装配器。

## Consequences

- **新增一种行 = 两端同时改**（投影函数 + UI 渲染），这是刻意的：避免 UI 自行发明语义。
- 增量集是**封闭**的（新行类型必须显式登记），因此不会出现"UI 悄悄多读了一个字段"。
- 行类型不落库为独立表：`session_row.payload` 是 JSON 列，`kind` 记类型。
- 传感器数据有两条不同通路：**实时看板**（工作台里持续刷新，不进会话）与 **`sensorSnapshot` 行**（仅当 agent 引用时写入，是不可变的历史证据）。
