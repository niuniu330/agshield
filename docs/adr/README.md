# 架构决策记录（ADR）——新仓（agri-diagnosis 实施仓）

本目录 = **结论档案**。0001–0021 自研究仓 `D:\grharness`（只读）原样收编——该仓是本项目的 wayfinding 阶段记录；其内部链接指向 `.scratch/agri-diagnosis-wayfinding/`（只在研究仓存在，阅读时请对照 `D:\grharness\.scratch\agri-diagnosis-wayfinding\`）。0022 起为实施仓（本仓）的底座定稿与功能定案。

| # | 决策 | 一句话 |
|---|---|---|
| [0001](0001-vendor-pi-harness-subset.md) | harness 底座 | ~~vendor pi 源码子集~~ → **本仓改判：底座自写，pi 只作源码参照**（见 [0026](0026-foundation-finalize.md)） |
| [0002](0002-electron-desktop-shell.md) | 桌面壳 | Electron 而非 Tauri |
| [0003](0003-no-permission-system-readonly-tools.md) | 无权限系统 | 五个只读领域工具 + 两个零副作用回报工具（**修订见 [0024](0024-tool-contract-structured-reporting.md)**） |
| [0004](0004-single-provider-plaintext-credentials.md) | 模型接入 | 单 provider（OpenAI Chat Completions）、凭据明文、不做自建代理 |
| [0005](0005-sqlite-persistence-content-addressed-assets.md) | 持久化 | `node:sqlite` + 内容寻址资源，七张表 |
| [0006](0006-knowledge-base-two-stores-packs-carry-no-knowledge.md) | 知识库两分 | 官方库/本地库两个 store；技能包不携带知识 |
| [0008](0008-diagnosis-anchored-to-official-sources.md) | 防治决策 | 多源信息整合者 + 官方红线校验者；强制出处 + 安全间隔期；超范围拒答并说明缺依据（不转人工） |
| [0009](0009-no-backend-in-v1.md) | v1 零后端 | 官方库进程内替身、市场静态清单、无自建代理 |
| [0010](0010-conversation-row-projection-agent-side.md) | UI 数据面 | 行投影在 agent 侧；UI 只装配不推断；7 种行 |
| [0011](0011-no-app-auto-update.md) | 不做自更新与打包 | 交付源码，用户自行编译运行 |
| [0012](0012-yolo-detector-is-enhancement-not-load-bearing.md) | 检测器定位 | **v2 可选扩展，v1 不含**；用户自备模型，无官方推荐、无映射表、无类别校验 |
| [0013](0013-local-knowledge-base-in-place-index.md) | 本地知识库 | 原地索引不复制；扫描件拒收不做 OCR |
| [0014](0014-mcp-zero-extension-recommend-config.md) | MCP | 协议零扩展；v1 自带两个虚拟设备进程 |
| [0015](0015-host-agent-protocol-self-built.md) | 宿主↔agent 协议 | 自建精简协议（NDJSON stdio + zod + 版本握手） |
| [0016](0016-no-user-persona-no-role-system.md) | 无用户画像 | 无角色系统；跨会话只走用户显式保存的记忆 |
| [0017](0017-data-egress-boundary.md) | 数据出口 | 模型端点由用户配；搜索默认免 key 公共出口可关可换；零接收端 |
| [0018](0018-test-and-eval-strategy.md) | 测试与评测边界 | 评测只出报告；e2e 只留冒烟；内置内容只测结构 |
| [0019](0019-shipping-curated-standard-data.md) | 分发国标数据 | 只发自行整理的数值表，不发标准原文 |
| [0020](0020-workspace-is-a-domain-entity.md) | 工作区 | 纯领域实体（名字+省份+地址）；不可变；删除连带删 |
| [0021](0021-long-term-memory.md) | 长期记忆 | 用户显式保存；宿主介导写入；按田存储按作物过滤注入 |
| [0022](0022-boundary-protocol-and-session-model.md) | 边界协议与会话模型 | 一套信封两张命令面；行表真相源；中断语义（票 04/05/40/24；已删会诊/子会话） |
| [0023](0023-loop-context-model-access.md) | 循环/上下文/模型接入 | while(有工具调用)+steering；分段提示词；单 provider 注册表；usage 闸门（票 06/07/08） |
| [0024](0024-tool-contract-structured-reporting.md) | 工具契约与结构化回报 | 五领域工具 + report_diagnosis/propose_memory（修订 0003）；诊断卡路线 A' + 卡与防治分块（票 09/14/19） |
| [0025](0025-extension-trust-and-subagent.md) | 扩展信任级别 | skill/MCP 信任级别（票 11；已删子代理/会诊机制） |
| [0026](0026-foundation-finalize.md) | 底座定稿 | 底座自写（改判 0001）；包结构；借鉴/自写清单；版本基线（票 13/02） |
| [0027](0027-feature-decisions.md) | 功能定案集 | 视觉/检索/联网/记忆/工作区/包/传感器/设置/UI/知识内容/语料（票 14–27；已删会诊与 YOLO v1） |

术语见仓库根 [GLOSSARY.md](../../GLOSSARY.md)。新框架讨论现场见研究仓 `D:\grharness\.scratch\agri-diagnosis-wayfinding\`（本仓旧票据现场已清理）。
