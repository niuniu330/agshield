# 桌面壳：Electron，不用 Tauri

选 Electron 作桌面壳，与 zcode 一致。**否决 Tauri**：本项目的三处硬需求都指向 Node 运行时——① agent 子进程用 `utilityProcess.fork`（Electron 内建）；② `node:sqlite` 的 `DatabaseSync`（Electron **≥35.0.2** 起默认可用，零安装；注意 **37.2.0 曾回归**致 `No such binding: sqlite`，36.7.3 / 37.2.3 已修）；③ `onnxruntime-node` 的本地推理 worker。Tauri 用 Rust 宿主 + 系统 WebView，上述每一处都要自建桥接（或另起一个 Node 侧进程），成本高于收益；Electron 换来的是"直接复用已验证的 Node 生态"。

## Considered Options

- **Tauri**：产物体积小、内存占用低，但三处硬需求全要手工桥接，且 zcode 的 55 服务/IPC 骨架无法照搬。
- **Electron（选定）**：体积大（含 Chromium），但 Node 侧能力开箱即用，zcode 的进程模型与 Channel RPC 可直接借鉴。

## Consequences

- **打包已出界**（[ADR-0011](0011-no-app-auto-update.md)：交付源码、用户自行编译）⇒「安装包体积」与「打包须处理原生模块」**不再是本项目的决策面**；`onnxruntime-node` 解包 293 MB 与 `win_delay_load_hook` 只在**用户自行编译**时作为提示存在（见 [票 04](../../.scratch/agri-diagnosis-wayfinding/issues/04-desktop-shell-process-model.md) §5）。
- 进程模型定为**三个**：渲染进程 / 主进程（含 `AgentHost`；v2 的 YOLO 扩展另开 `worker_thread`）/ agent `utilityProcess.fork` 子进程。**不为任何功能新增第四个自有进程**（含"云端知识库"）。**边界说明**：用户自行配置的 **MCP server 是外部程序**（harness spawn 它），**不算"我们新增的进程"**——"三个进程"指应用自有进程。
