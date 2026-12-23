# 底座定稿：底座自写、包结构与借鉴清单（票 13；对 0001 的改判）

## 改判

新仓 map 已定「**底座自写，不复用 pi 的包**：pi 只作源码参照。每张底座票按需查 pi 源码，记『借鉴 / 改造 / 自写 / 不采用』」。0001（vendor pi 源码子集入 `packages/harness`）据此**改判**：**不整体 vendor**，改为**语义对齐的重写**——循环、事件族、工具契约、流式适配与 MCP 客户端的**形状**与 pi 同构（便于对照与评测移植），实现为本仓代码，逐文件溯源见 `packages/harness/PROVENANCE.md`。理由：① vendor 闭包最小核心仍有 ~1 万行（含 43-provider 矩阵要手工剥离）；② 本仓只需单 adapter 单 provider，自写量 ~1.5 千行且更贴协议需求；③ pi 的 MIT 许可允许两种方式，重写省去 PROVENANCE 逐行比对负担。pi 上游同步随之不需要（无 vendor 即无同步）。

## 包结构与依赖方向（票 13）

```
packages/harness   自写底座：类型/循环/PushStream/LLM 流式适配/MCP 客户端/skill 解析/faux provider
                   依赖：zod（仅此一个运行时依赖）——无 electron、无 DB、无 UI
packages/domain    跨进程契约层：协议(zod)/会话行(8种)/行投影/工具定义/提示词装配/会诊编排/历史重建
                   依赖：harness + zod；无进程 API（可被三个进程共用）
apps/desktop       Electron 应用：main（db/资产/YOLO worker/MCP 宿主/AgentHost/命令处理器）+
                   agent 子进程入口 + preload（四件）+ renderer（React/Vite/Tailwind4/zustand）
                   依赖：domain + harness + onnxruntime-node + electron
```

纯函数可单测的层：harness 全部、domain 全部、main 的 kb/judge/packs（不 import electron）。**不变量**：agent 子进程不 import electron、不打开 DB、不写文件（票 03 §2）；renderer 不 import node 内建模块（票 02 Q5）。

## 借鉴清单（逐模块：从 pi 抄 / 抄后改 / 自写 / 不用）

| 模块 | 判定 | 依据 |
|---|---|---|
| 事件六族（agent/turn/message/tool_execution/queue） | **抄后改** | pi types.ts:528-551；queue 族并入 agent_end，事件面收窄 |
| 工具四件套 + AgentTool 形状 | **抄后改** | pi types.ts:424-511；去 pi-schema，参数改任意 JSON Schema（校验由 zod/领域层做） |
| 循环（while + steering/follow-up + 并行批 + abort） | **抄后改** | pi agent-loop.ts:111-953 的语义子集；去 identity/proxy/declareToolChanges（工具面静态） |
| openai-completions 流式 | **自写**（参照语义） | pi 的 33 文件闭包砍到 1 文件 ~350 行：SSE 解析 + 工具增量累计 + usage；reasoning_content 映射 thinking |
| MCP 客户端 | **自写**（协议同） | JSON-RPC 2.0 stdio NDJSON + streamable-HTTP；initialize/tools.list/tools.call；McpAuth 缝。弃 pi-mcp 的 4,746 行（OAuth 2,172 行不要） |
| 会话持久化 | **不用 pi**（ADR-0005 已定） | 行表，非 JSONL 树 |
| 行投影 | **借鉴 zcode**（ADR-0010） | 快照 + 封闭增量集（appended/upserted），表达不了的变化发 snapshot |
| skill 解析 | **自写**（规范同） | frontmatter name/description + 正文 |
| coding-agent / tui / durable / chord / codemode / env / evals | **不用** | 票 01 九项不要 |

## 版本基线（票 02 定、本票汇总）

Electron **44.11.5** 精确钉死（内置 Node 24.22.3）；pnpm 10.34.5（本机实装版；票 02 写 10.33.2，按"44.x 内可跟补丁"同理取补丁版）；TypeScript 6.0.2（target es2024 / nodenext / verbatimModuleSyntax / noUncheckedIndexedAccess）；tsup 8.5（removeNodeProtocol:false + 产物断言）；Vite 8 + @vitejs/plugin-react 6 + Tailwind 4.2（@tailwindcss/vite）+ zustand 5；zod 4；onnxruntime-node 1.31.1（N-API 免 rebuild，CUDA postinstall 不放行）；vitest 4.1。pi 参照基线 = 研究仓 `D:\grharness\pi`（v1.5.2）。

## 许可与归属

pi 语义参照的出处声明集中在 `packages/harness/PROVENANCE.md`（MIT, Copyright (c) 2025 Mario Zechner）；本仓代码为原创实现。检测器权重 AGPL-3.0 登记（assets/packs/rice/detector.json）；知识内容自行整理声明（ADR-0019）位于 assets/knowledge/*.json 的 note 字段。
