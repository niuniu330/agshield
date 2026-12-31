# Agshield

作物病虫害智能诊断与防治决策的 **Windows 桌面应用**（开源毕设级项目）。统一对话式界面：用户拍叶 / 传图 / 描述症状，agent 结合**官方知识库检索、本地资料检索、联网检索**给出诊断与防治建议——每条建议**强制标注出处与安全间隔期**，用药前必须核对现行禁限用名录；超范围**拒答并说明缺少的依据**（不转人工、不外部转介）。

> **交付物是源码**：不做打包 / 签名 / 自更新（ADR-0011）。用户自行安装依赖并运行。
>
> **2026-12-22 框架修订**：删除多专家会诊；本地 YOLO 检测降为 v2 可选扩展（v1 不含）；官方知识库改为「红线 + 作物最小诊断框架 + 权威源目录」；诊断卡与防治决策分块输出。

## 运行

前置条件：

1. **Node.js ≥ 24**（只用构建；应用运行时用 Electron 内置的 Node 24.22.3）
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
| `packages/domain` | 跨进程契约：协议 zod schema、**8 种会话行** + 行投影、工具契约、系统提示词装配 |
| `apps/desktop/src/main` | sqlite（七表+FTS）、内容寻址资产、MCP 宿主、AgentHost（崩溃退避）、命令处理器 |
| `apps/desktop/src/agent` | agent 子进程入口：会话运行时、桥方法、投影 |
| `apps/desktop/src/renderer` | 三栏 UI（会话/对话/工作台）、8 种行渲染、设置、工作区、记忆管理 |
| `assets/` | 官方知识库种子（**水稻 35 / 小麦 19 / 玉米 20 实体卡 + L0 入口词表 + L1 非病害排除层 + 分作物标准**；红线：禁限用名录 80 条 + 法律禁止性条款；权威源目录；机理分组）、水稻技能包、虚拟 MCP、静态市场清单 |

### 工具面与会话行

- **六个只读领域工具**：`archive_search`（知识库检索）、`web_search`（联网检索）、`get_sensor_data`、`get_camera_snapshot`、`recall_memory`、`check_redline`（红线核对）。其中 `get_sensor_data` / `get_camera_snapshot` 是**按会话所属工作区配置注册**的：该工作区配了设备且连接成功才出现在工具面与系统提示词；默认区与未配置工作区不注册（设备 MCP 属于田，不属于应用）。
- **三个零副作用的结构化回报工具**：`report_diagnosis`（诊断卡）、`report_prevention`（防治方案块，按需单独调用）、`propose_memory`（记忆提案，宿主确认后才落库）。
- **8 种会话行**：userInput / assistantText / reasoning / toolCall / diagnosis / preventionPlan / imageAsset / sensorSnapshot。

### 官方知识库（新框架）

- **共享分区（shared）** = 红线（禁限用名录 + 法律法规禁止性条款，全国统一、不分作物）+ 权威源目录 + 药名归一化 + IRAC/FRAC 机理映射。
- **包分区（pack）** = 作物最小诊断框架：水稻 35 / 小麦 19 / 玉米 20 个病虫害实体卡（识别/发生规律/鉴别判据/出处）+ L0 入口词表 + L1 非病害排除层 + L2 成对鉴别 + 分作物明确标准（MRL / 防治指标 / 抗性停用轮换 / 登记范围 / 邻域约束；GB/T 8321 现行逐条剂量仍缺，缺口如实标注）。

## 决策与文档

- **ADR**：归档于研究仓 `D:\grharness\docs\adr\`（0001–0021，0007 会诊已删除）；实施仓定案 0022–0027 已随本仓 docs 清理，内容对应研究仓票 04–27（原文见本仓 git 历史）
- **术语**：`GLOSSARY.md`
- **设计底稿**：研究仓 `D:\grharness\.scratch\agri-diagnosis-wayfinding\research\`（pi/zcode 审计、进程架构等）
- **研究仓讨论现场**：`D:\grharness\.scratch\agri-diagnosis-wayfinding\`（42 张票 + map.md；含 2026-12-26 实施仓补充：底座自写改判、提示词七段定稿、知识库构建结果、交付缺口登记）
- **已知缺口**：研究仓 `D:\grharness\.scratch\agri-diagnosis-wayfinding\map.md` 末节「实施仓交付缺口（2026-12-26 登记）」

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
