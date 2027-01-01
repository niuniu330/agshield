# Agshield

Agshield 是一个面向农业植保场景的 **Windows 桌面应用**：用户拍叶 / 传图 / 描述症状，应用内的诊断 agent 结合**官方知识库检索、本地资料检索、联网检索**以及按田块配置的传感器 / 摄像头，给出**带出处**的病虫害诊断与防治决策。每条用药建议强制标注出处与安全间隔期，出方案前必须核对现行禁限用名录；超出官方资料范围的问题明确拒答并说明缺少的依据（不转人工、不外部转介）。

项目定位为**开源毕设级作品**：端到端展示从跨进程协议契约、agent 运行时底座、知识库构建、Electron 桌面端到自动化测试与评测样例的完整实现。交付物是源码（不做打包 / 签名 / 自更新，见 ADR-0011），用户自行安装依赖并运行。

> **2026-12-22 框架修订**：删除多专家会诊；本地 YOLO 检测降为 v2 可选扩展（v1 不含）；官方知识库改为「红线 + 作物最小诊断框架 + 权威源目录」；诊断卡与防治决策分块输出。

## 项目简介

### 解决什么问题

农业病虫害诊断是典型的「高专业门槛 + 强合规约束」场景：农户拍一张病叶照片问「这是什么病、打什么药」，通用大模型往往给出看似合理但**无出处、超登记范围、甚至已被禁用**的用药建议。Agshield 把「诊断」和「用药决策」拆成两件事，并用架构手段约束模型：

- **知识有归属**：官方知识库（我们整理、用户改不动）只装三类内容——红线（法定禁限用）、作物最小诊断框架（实体卡 + 鉴别判据 + 分作物明确标准）、权威源目录；动态与长尾信息交给联网检索。
- **用药有红线**：出防治卡前必须对每个药剂成分调用 `check_redline` 核对现行名录；`report_prevention` 只认真实判定，模型自报无效；剂量 / 安全间隔期等数值必须带出处，缺出处不出数值。
- **不确定就降级**：证据不足时给出 1–3 个候选、吻合点与不吻合点、还缺什么依据，不给无出处的确定用药建议；模糊照片拒答并给补拍指引。
- **隐私可核对**：零遥测、零统计、零崩溃上报；数据出口逐项列明，图像发送前重编码剥离 EXIF/GPS。

### 核心特性

- **多模态诊断会话**：文字、叶片照片、传感器数据、摄像头帧可混合输入；8 种结构化会话行（`userInput` / `assistantText` / `reasoning` / `toolCall` / `diagnosis` / `preventionPlan` / `imageAsset` / `sensorSnapshot`）由 agent 侧投影为 UI 消费的唯一数据单位。
- **自写 agent 运行时（`packages/harness`）**：不依赖第三方 agent 框架，自实现事件循环、OpenAI Chat Completions 流式适配（零 SDK 依赖）、MCP 客户端（stdio + streamable-HTTP）、Agent Skills 解析与脚本化假 provider；语义对齐 pi，实现为本仓自有代码（见 `packages/harness/PROVENANCE.md`）。
- **三进程架构**：渲染进程（React）— MessagePort — 主进程（sqlite · MCP 宿主 · 资产 · 设置）— NDJSON stdio — agent 子进程（叶子进程，无 DB 无文件，只做推理与工具调用）。
- **只读工具面 + 结构化回报**：六个只读领域工具（`archive_search`、`web_search`、`get_sensor_data`、`get_camera_snapshot`、`recall_memory`、`check_redline`）加三个零副作用回报工具（`report_diagnosis`、`report_prevention`、`propose_memory`）；`get_sensor_data` / `get_camera_snapshot` 仅在工作区配了设备且连接成功时注册。
- **官方知识库**：水稻 35 / 小麦 19 / 玉米 20 个病虫害实体卡（识别 / 发生规律 / 鉴别判据 / 出处）、L0 土话入口词表、L1 非病害排除层、L2 成对鉴别、分作物明确标准（MRL / 防治指标 / 抗性停用轮换 / 登记范围），红线含禁限用名录 80 条与法律法规禁止性条款。
- **本地知识库（用户资料库）**：目录扫描 / 手动导入 Word 与文本层 PDF，原地索引不复制，FTS5 trigram 全文检索；失效引用显式露出并可重扫描自愈。
- **工作区（哪块田）**：会话组织单位与长期记忆的存储维度；每块田独立配置传感器 / 摄像头（内置虚拟设备进程，走真 MCP 协议）；默认区无设备、无记忆。
- **作物技能包**：按 Agent Skills 规范打包的纯声明式内容包（零可执行代码），含诊断方法论与官方库检索索引；支持静态清单 + git 仓库的技能市场安装第三方包。
- **长期记忆**：用户确认后才落库的病例摘要；按工作区存储、按会话作物过滤注入，正文由 `recall_memory` 按 id 取用（默认关闭）。
- **会话导出**：会话导出为 Markdown，图片内嵌与缺失计数。
- **三栏桌面 UI**：会话列表 / 对话流 / 工作台（传感器实时看板、知识库视图、技能市场、设置），支持主题切换、工作区管理、模型端点配置。

### 设计原则（不做什么）

- 不做多专家会诊、不做跨会话自动关联记忆（误判风险高于收益）。
- v1 不含本地 YOLO 检测器；v2 只接受用户自行导入的 ONNX 模型。
- 没有权限系统：领域工具全只读，写入是宿主 UI 行为（记忆提案、工作区删除等），第三方 MCP 工具的安全后果由使用者自担。
- 不做 OCR（扫描件 PDF 明确拒收）；不抓取联网搜索结果正文。
- 诊断流程是提示层的软引导，不是硬编码状态机；不可跳过的硬约束只有红线核对与数值带出处。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面壳 | Electron 44（应用运行时为 Electron 内置 Node 24） |
| 界面 | React 19 · Zustand 5 · Tailwind CSS 4 · lucide-react · Vite 8 |
| 语言 / 构建 | TypeScript 6 · tsup · pnpm workspace |
| 校验 / 协议 | zod 4（跨进程契约、工具入参、结构化回报） |
| 存储 | Node 内置 `node:sqlite`（七表 + FTS5 trigram 全文索引）+ 内容寻址资产目录 |
| 文档解析 | pdfjs-dist（文本层 PDF） |
| 测试 / 质量 | Vitest · oxlint · 自写 e2e smoke（假 provider，零网络） |

## 运行

前置条件：

1. **Node.js ≥ 24**（只用构建；应用运行时用 Electron 内置的 Node）
2. **pnpm ≥ 10**（`npm i -g pnpm` 或 corepack）

```bash
pnpm install        # 依赖全部装在本仓 node_modules（首次会下载 Electron，约 200MB）
pnpm build          # 双构建：main/preload/agent 走 tsup，renderer 走 Vite（含产物断言）
pnpm start          # 启动桌面应用（= pnpm --filter @agri/desktop start）
```

开发辅助命令：

```bash
pnpm typecheck      # 全仓 TS 检查
pnpm test           # 全部单测（循环/协议/投影/判据/知识库等，零网络）
pnpm smoke          # e2e 冒烟：agent 进程 + 假 provider 跑到诊断卡（零网络）
pnpm lint           # oxlint
```

首次启动后需要：**设置 → 模型设置** 填一个 OpenAI Chat Completions 兼容端点（图像诊断需要多模态模型）——应用会引导。

## 架构速览

```
渲染进程(React) ──MessagePort──▶ 主进程（agri.db(sqlite) · MCP 连接 · 资产）
                                     │ NDJSON stdio + zod + 版本握手
                                     ▼
                              agent 子进程（自写 harness：循环/工具/投影；叶子进程，无 DB 无文件）
                                     │ HTTPS（OpenAI Chat Completions / web_search）
                                     ▼
                              用户配置的模型端点 + 免 key 搜索出口
```

| 位置 | 内容 |
|---|---|
| `packages/harness` | 自写 agent 底座：事件循环、OpenAI 流式适配、MCP 客户端、skill 解析、假 provider（`PROVENANCE.md` 记 pi 语义参照） |
| `packages/domain` | 跨进程契约：协议 zod schema、**8 种会话行** + 行投影、工具契约、系统提示词装配、作物模块 |
| `apps/desktop/src/main` | sqlite（七表 + FTS）、内容寻址资产、MCP 宿主、AgentHost（崩溃退避）、会话 / 设置 / 工作区生命周期、命令处理器 |
| `apps/desktop/src/agent` | agent 子进程入口：会话运行时、桥方法、投影、最短展示暂缓队列 |
| `apps/desktop/src/renderer` | 三栏 UI（会话 / 对话 / 工作台）、8 种行渲染、设置、工作区、记忆管理、知识库、技能市场 |
| `assets/` | 官方知识库种子（水稻 35 / 小麦 19 / 玉米 20 实体卡 + L0 入口词表 + L1 非病害排除层 + 分作物标准；红线：禁限用名录 80 条 + 法律禁止性条款；权威源目录；机理分组）、水稻 / 小麦 / 玉米技能包、虚拟 MCP、静态市场清单 |
| `test-cases/` | 10 套用户交互测试样例（50 轮、19 张田间实拍图）+ 真实界面跑测驱动 |

### 工具面与会话行

- **六个只读领域工具**：`archive_search`（知识库检索）、`web_search`（联网检索）、`get_sensor_data`、`get_camera_snapshot`、`recall_memory`、`check_redline`（红线核对）。其中 `get_sensor_data` / `get_camera_snapshot` 是**按会话所属工作区配置注册**的：该工作区配了设备且连接成功才出现在工具面与系统提示词；默认区与未配置工作区不注册（设备 MCP 属于田，不属于应用）。
- **三个零副作用的结构化回报工具**：`report_diagnosis`（诊断卡）、`report_prevention`（防治方案块，按需单独调用）、`propose_memory`（记忆提案，宿主确认后才落库）。
- **8 种会话行**：userInput / assistantText / reasoning / toolCall / diagnosis / preventionPlan / imageAsset / sensorSnapshot。

### 官方知识库（新框架）

- **共享分区（shared）** = 红线（禁限用名录 + 法律法规禁止性条款，全国统一、不分作物）+ 权威源目录 + 药名归一化 + IRAC/FRAC 机理映射。
- **包分区（pack）** = 作物最小诊断框架：水稻 35 / 小麦 19 / 玉米 20 个病虫害实体卡（识别/发生规律/鉴别判据/出处）+ L0 入口词表 + L1 非病害排除层 + L2 成对鉴别 + 分作物明确标准（MRL / 防治指标 / 抗性停用轮换 / 登记范围 / 邻域约束；GB/T 8321 现行逐条剂量仍缺，缺口如实标注）。

## 目录结构

```
apps/desktop/            Electron 桌面应用（main / preload / agent / renderer + 单测）
packages/harness/        自写 agent 运行时底座
packages/domain/         跨进程领域契约（协议、行投影、工具、提示词、作物）
assets/                  官方知识库种子、技能包、虚拟 MCP、图标、静态市场清单
test-cases/              用户交互测试样例（scenarios/）与跑测脚本（runs/）
scripts/                 知识库构建与校验脚本
GLOSSARY.md              领域术语表
```

## 测试样例

`test-cases/` 提供 10 套完整会话 × 每套 5 轮 = 50 轮的用户交互样例，覆盖水稻（4 套）、玉米（3 套）、小麦（3 套），写明每轮期望的工具调用、会话行与禁止出现的判定要点；配图来自 UC IPM、IRRI、EPPO、Crop Protection Network 的田间实拍（来源与许可见 `test-cases/SOURCES.md`），另含 1 张失焦模糊图用于降级测试。详见 `test-cases/README.md`。

## 决策与文档

- **ADR**：归档于独立的研究仓（未随本仓发布）；本仓不保留 ADR 原文，定案 0022–0027 原文见本仓 git 历史
- **术语**：`GLOSSARY.md`
- **已知缺口**：见研究仓交付缺口登记（未随本仓发布）

## 数据出口（隐私承诺，逐项可核对）

1. **会话内容 + 图像 + 检索到的资料片段** → 你配置的模型端点（推理必需；图像发送前重编码剥离 EXIF/GPS）
2. **联网搜索查询词** → 默认免 key 公共出口（degoog 优先、Exa 兜底）——可在设置关闭或改为自建实例
3. **其余一律不出本机**：零遥测、零统计、零崩溃上报；官方知识库 v1 为进程内替身

## 免责

诊断结论由模型生成，仅供参考。用药请以农药标签登记与当地植保部门指导为准；超出官方资料范围的问题**明确拒答并说明缺少的依据**，不提供确定用药建议（本应用没有转人工或外部转介能力）。

## 许可

- 本仓代码：开源毕设交付，MIT
- 语义参照：pi（MIT, © 2025 Mario Zechner）——见 `packages/harness/PROVENANCE.md`
- 知识内容：依据官方公开文本**自行整理**（数值表可分发，标准原文不入仓——ADR-0019）
- v1 不含本地 YOLO 检测器（2026-12-22 起降为 v2 可选扩展，由用户自行导入匹配的 ONNX 模型，无官方推荐、无映射表）
