# 交付源码、不做打包，也不做应用本体的自动更新

**交付物是源码**（用户 2026-11-17 定）：项目**只交源码**，**不做打包**——`electron-builder` / Forge、安装包（NSIS / asar）、代码签名与 Authenticode 验签、发布渠道**全部出界**；**用户自行编译 exe**。应用**不做自动更新**：无 `electron-updater`、无更新服务端、无强制更新。

明确区分三件事——**技能包**的安装与更新**照做**（那是数据，走静态清单 + hash 比对）；**YOLO 检测器是 v2 可选扩展**，由用户自行提供、不走此机制；**知识库不在其中**——官方知识库属"服务端侧"的预置数据（v1 是进程内本地替身读它），**没有用户侧的"安装/更新"动作**，故不适用清单机制；本地知识库则由用户导入，同样不经市场。

## Considered Options

- **照 zcode 做全套自更新**：`autoUpdater.ts` 轮询 + `manifestUpdateProvider` 服务端 API + `forceUpdateGuard` 强制更新 + `verifyWindowsAuthenticodeSignature` 验签 + asar/NSIS 重打包补丁。需要**一个更新服务端**与**签名证书采购**，对一个以开源为终点的毕设级项目是纯负担。
- **只交源码（选定）**：不打包、不签名、不发版。代价是使用者要自带 Node/工具链自行编译——对开源毕设是合理门槛。

## Consequences

- 与「v1 零后端」一致（见 [ADR-0009 v1 零后端](./0009-no-backend-in-v1.md)）：更新服务端与签名证书都会破坏它。
- **"打包态"不再是本项目的决策面**：`win_delay_load_hook`、asar 解包、`ELECTRON_RUN_AS_NODE` 复用内置 Node、包体积（含 [ADR-0002 桌面壳](./0002-electron-desktop-shell.md) 记的 `onnxruntime-node` 293 MB）**都降级为"编译期提示"**——留给自行编译的人，不是我们的活。
- 运行时仍**按打包态的形态设计**（`ELECTRON_RUN_AS_NODE` 的 `command` 配置、资源落 `app.getPath('userData')`）：那是为了"用户编译出来就是一个完整可跑的应用"，不是要求我们去打包。
- 设置界面**不放"检查更新"入口**（没有更新，放了是死按钮）。
