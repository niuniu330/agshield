# Agent harness 的设计：解剖、决策顺序与建造顺序

> 调研日期 2026-11-20。一手来源：本机 `D:/grharness/pi`（harness A）、`D:/grharness/reference/zcode/ZCode-main`（harness B，Electron 桌面）、OpenAI Agents SDK 官方文档。凡未核实来源的断言不写入本文。
> 目的：给出「设计一个 agent harness 要按什么顺序决定什么」的骨架，供本项目重新建图时一票一决策地落位。

## 0. 一句话结论

harness 的设计不是「先挑框架再填功能」，而是**沿一条单向依赖链**逐层落子：运行环境 → 进程拓扑 → 跨边界协议 → 会话真相源 → 循环与上下文 → 模型接入 → 工具契约 → 扩展面 → 领域层。**越靠前的层，改起来越贵**；越靠后的层，越接近「写内容」而不是「定结构」。

---

## 1. Harness 的解剖：每个 harness 都必须有的七件事

不论产品形态，一个能跑的 agent harness 都由这七件事构成。缺任何一件，系统会在某个具体场景下断掉。

| # | 部件 | 它拥有什么 | 缺了会怎样 | 最小可用版本 |
|---|---|---|---|---|
| 1 | **循环** | 一次请求 → 模型流式响应 → 工具执行 → 结果回灌 → 下一轮的调度 | 无法多步工具调用，只能单轮问答 | 一个 `while (hasToolCalls)` 循环（`pi/packages/agent/src/agent-loop.ts:111-340`） |
| 2 | **消息/事件模型** | 上下文里放什么（`AgentMessage`）、对外发什么（`AgentEvent`） | UI 无法增量渲染，重放无法重建 | 消息联合类型 + 六族生命周期事件（`pi/packages/agent/src/types.ts:528-551`） |
| 3 | **上下文装配** | 系统提示词分段、历史裁剪、工具声明 | 提示词散落各处、模型看到的工具与实际可执行的不一致 | 一个纯函数：状态 → 请求（`convertToLlm` + `transformContext`，`types.ts:193-240`） |
| 4 | **工具契约** | 声明（JSON Schema）、校验、执行、结果（给模型的文本 + 给程序的 `structuredContent`） | 工具结果只能靠自然语言猜，UI 无法结构化渲染 | `AgentTool` 四件套（`types.ts:478-500`；`ai/src/types.ts:779`） |
| 5 | **模型接入** | 流式函数、认证、模型能力（是否支持工具/图像/推理档） | 换端点即改代码 | 一个 OpenAI Chat Completions 适配器 + 注册表（`ai/src/api/openai-completions.ts`） |
| 6 | **会话持久化** | 消息与工具结果的存储、恢复、分支 | 关窗即失忆；崩溃后无法续跑 | JSONL 树（pi，`coding-agent/docs/session-format.md`）或关系表（zcode，`packages/services/src/project-storage/schema.ts:4`） |
| 7 | **宿主边界** | 谁启动 agent、谁显示界面、两边如何通信 | UI 与循环耦合，崩溃互相拖死 | 进程内 SDK 调用（`pi/packages/coding-agent/docs/sdk.md`）或 stdio 协议（`docs/rpc.md`） |

两条来自两个真实 harness 的旁证：

- pi 的 `Agent` 把 1–5 收进一个包，把 6 交给 `SessionManager`，把 7 留给四种接口（TUI / print / JSON / RPC），见 `coding-agent/docs/how-pi-works.md` 全文。
- zcode 把 1–5 放在独立的 agent 子进程（`packages/services/src/zcode-agent/zcodeAgentProcessManager.ts:4`），把 6 放在 sqlite（`project-storage/schema.ts:4`），把 7 做成三层协议（`docs/architecture/communication-protocol-layers.md`）。

**⇒ 七件事是恒定不变的，变的是它们住在哪个进程、用什么介质。**

---

## 2. 决策依赖 DAG（本文的核心）

下面每条边都写明「为什么后者必须等前者」。

```
L1 运行环境（语言/运行时/壳）
 └─→ L2 进程拓扑（agent 在哪个进程、推理在哪个线程）
      └─→ L3 跨边界协议（命令面/事件面/版本/校验）
           └─→ L4 会话真相源（事件日志 vs 行表；重放语义）
                └─→ L5 循环与上下文（用哪个循环、开哪些钩子、提示词分段）
                     ├─→ L6 模型接入（注册表、认证、能力探测）
                     └─→ L7 工具契约（声明/校验/结果/终止）
                          └─→ L8 扩展面（skill / MCP / 子代理；各自的信任边界）
                               └─→ L9 领域层（提示词内容、知识、诊断契约、UI）
```

| 边 | 为什么 |
|---|---|
| L1→L2 | 运行环境决定你能用哪些进程原语（Electron `utilityProcess`、`worker_threads`、原生模块）。选错环境，拓扑方案直接不可用。 |
| L2→L3 | 边界数量与方向决定协议的层数：两个边界就是两套信封，一个边界可以退化成同进程函数调用。 |
| L3→L4 | 协议规定「事件长什么样」，持久化则决定「事件能否被重放」。先定协议才能定表。 |
| L4→L5 | 上下文的来源就是会话真相源：如果真相是行表，循环每次都要从行重建请求；如果是事件日志，循环消费日志。 |
| L5→L6 | 循环通过一个 `StreamFn` 调模型（`types.ts:33-45`）；模型接入必须满足这个函数的形状（流式、工具调用增量、中止）。 |
| L5→L7 | 工具执行归循环所有（`agent-loop.ts:860-940` 的 `executeToolCalls`）；结果契约是循环语义的一部分，不是工具作者的私事。 |
| L7→L8 | skill 会收窄工具 schema 的枚举（pi 里 skill 只进提示词，`skills.md`），MCP 会动态增删工具，子代理会复用同一套工具。扩展面建立在工具契约之上。 |
| L5/L4→L9 | 领域提示词由上下文装配注入；领域 UI 由行投影渲染。两者都在结构定死之后才是「写内容」。 |

**⇒ 图上应该先出现 L1–L5 的票，再出现 L6–L8，最后才是 L9 的功能票。** 把功能票和底座票混在一层，就是「意义不明」的根源。

---

## 3. 常见形状与取舍

### 3.1 单体 vs 核心 + 壳

- pi：核心（`agent` + `ai`）无 UI 依赖，四种界面共用（`how-pi-works.md`「All interfaces use the same agent and session mechanisms」）。
- zcode：agent 核心在服务端子进程，UI 只是消费者（`communication-protocol-layers.md` 第 3 层是内容，第 1 层是通道）。

**取舍**：核心 + 壳让「换界面」不碰循环，代价是必须定义协议；单体省协议，代价是 UI 改版会震到循环。
**判据**：桌面端 + 独立推理 + 可重启，就该走核心 + 壳。

### 3.2 进程内 agent vs 独立 agent 进程

- pi 的 SDK 是进程内（`sdk.md`）；RPC 是子进程（`rpc.md`）。
- zcode 一律子进程，且**按 workspaceKey 复用 + 超时回收**（`zcodeAgentProcessManager.ts:81-142`）。

**取舍**：子进程换来崩溃隔离与可重启，代价是协议、序列化、生命周期管理。**长耗时工具 + 原生推理**是两个硬理由。

### 3.3 事件日志 vs 行表 vs 投影

三种真相源，能力递减：

| 真相源 | 能回答 | 代价 |
|---|---|---|
| 事件日志（pi JSONL 树，`session-format.md`） | 任意重放、分支、压缩 | 每次请求都要重建投影 |
| 行表（zcode sqlite） | 快速查询、统计、分页 | 事件里的语义若没落成行就永久丢失 |
| 内存投影（只存行） | 渲染最快 | 无法重放，崩溃即丢 |

**pi 的折中值得注意**：会话里**持久化系统提示词的每次变更**（按 section 名 patch，`session-format.md` 的 SystemMessageEntry），于是重放能精确重建「当时模型看到了什么」。

**⇒ 决策点不是「存事件还是存行」，而是「要重放什么，就必须持久化什么」。**

### 3.4 工具调用循环 vs 工作流 DAG

- OpenAI Agents SDK 的 Runner 是循环：模型输出 → 终止 / 转交 / 工具调用，超过 `max_turns` 抛错（`running_agents/` 的「The agent loop」）。
- 工作流 DAG 把顺序写死在代码里，模型只填节点。

**取舍**：循环适应开放对话，DAG 适应可审计流程。**领域诊断**要「软引导但允许跳步」，属于循环 + 提示词引导，不是 DAG。

### 3.5 单 agent vs 子代理

- pi 明确不内置子代理（`pi/README.md`「skips features like sub-agents」），靠扩展加。
- zcode 有独立的子代理运行时文档（`docs/agent-background-subagent-join.md` 等）。
- OpenAI SDK 用 handoff / agents-as-tools 表达（`running_agents/`）。

**取舍**：子代理换来隔离与并行，代价是「子代理的输出仍是自由文本」，除非另有结构化回报约定。**这是设计里最容易被忽略的一条：隔离不等于结构化。**

### 3.6 扩展面的三种信任级别

| 形态 | 例子 | 信任级别 | 能做什么 |
|---|---|---|---|
| 提示词级 | skill（`skills.md`） | 低 | 只影响模型看到什么 |
| 协议级 | MCP（`mcp.md`） | 中 | 增删工具，工具在宿主权限下执行 |
| 代码级 | pi extensions（`extensions.md`） | **高** | 与宿主同权限，可读凭据与会话 |

**判据**：产品需要第三方扩展时，先决定允许到哪一级；允许代码级就等于放弃隔离（pi 的 `security.md` 写得很直白）。

---

## 4. 建造顺序与可逆性

| 层 | 典型先定什么 | 何时定 | 改起来多贵 |
|---|---|---|---|
| L1 运行环境 | 壳、运行时版本、原生依赖 | 第一天 | **极贵**（换壳=重写宿主） |
| L2 拓扑 | 几个进程、谁持有推理 | 第一周 | **贵**（协议与生命周期全改） |
| L3 协议 | 命令/事件/版本/流式/恢复 | 与 L2 同时 | **贵**（两端同时改） |
| L4 真相源 | 表结构、行类型、重放 | 第二周 | **中贵**（迁移 + 投影重写） |
| L5 循环/上下文 | 用哪个循环、钩子、提示词分段 | 第二周 | 中（可替换循环实现） |
| L6 模型接入 | 注册表字段、认证、能力 | 随时 | 便宜 |
| L7 工具 | 工具清单与结果契约 | 随领域推进 | 中（改一处，投影/评测都要跟） |
| L8 扩展面 | skill/MCP/子代理的边界 | 随需求 | 中 |
| L9 领域 | 提示词、知识、诊断卡、UI | 最后 | 便宜但量大 |

**不可逆清单**（一旦定下，返工代价远大于收益）：进程拓扑、协议信封与版本策略、会话真相源、工具结果契约（是否给 `structuredContent`）、扩展信任级别。

**可逆清单**：模型注册表、提示词措辞、工具清单、UI 布局。

---

## 5. 设计 harness 时要按顺序回答的十个问题

1. **运行环境**：目标平台、壳、运行时；原生模块与子进程能力够不够？
2. **进程拓扑**：agent 在主进程、独立进程，还是每会话一个进程？本地推理放哪？崩溃与空闲怎么处理？
3. **跨边界协议**：命令面有哪些、事件面有哪些、版本怎么握手、流式与断线怎么恢复？
4. **会话真相源**：存什么、重放什么、中断的一轮算完成还是丢弃？
5. **循环与上下文**：用哪个循环、开哪些钩子（steering / follow-up / 提前终止）、提示词分成哪几段、压缩策略？
6. **模型接入**：注册表形态、凭据存哪、能力探测（工具/图像/推理档）、失败重试。
7. **工具契约**：声明的 schema、执行结果的两副面孔（给模型的文本 / 给程序的 structured）、只读还是可写、终止语义。
8. **扩展面与信任**：skill、MCP、子代理、代码扩展，各自允许到哪一级。
9. **子代理机制**：隔离度、子会话、汇总方式、成本门控。
10. **领域层**：诊断流程与结论契约、知识库、提示词内容、UI。

**这十问就是图上的底座票；每个功能票从第 10 问之后展开。**

---

## 6. 本机两个 harness 的事实附录

### pi（`D:/grharness/pi`，MIT，v1.5.2）

| 事实 | 位置 |
|---|---|
| 循环入口 `agentLoop` / `agentLoopContinue`，共享 `runLoop` | `packages/agent/src/agent-loop.ts:111,137,170` |
| 事件只有六族：agent/turn/message/tool_execution/queue | `packages/agent/src/types.ts:528-551` |
| 循环钩子全集：`convertToLlm`、`transformContext`、`getApiKey`、`finishTurn`、`prepareRequest`、`prepareNextTurn`、`getSteeringMessages`、`getFollowUpMessages`、`beforeToolCall`、`afterToolCall`、`toolExecution` | `types.ts:193-344` |
| 工具结果：`content`（给模型）、`details`（给 UI）、`structuredContent`（给程序，**不发模型**）、`terminate` | `types.ts:424-446` |
| 工具声明：`AgentTool` 继承 `Tool`（name/description/parameters）+ `label`/`outputSchema`/`execute` | `types.ts:478-500`；`ai/src/types.ts:779-785` |
| 会话：JSONL 树，`id/parentId`，v3；系统提示词按 section 名 patch 持久化 | `coding-agent/docs/session-format.md` |
| 压缩：cut point + `firstKeptEntryId`，`keepRecentTokens` 默认 20k；**在 coding-agent，不在 agent-core** | `coding-agent/docs/compaction.md` |
| 扩展：in-process TS 模块，与宿主同权限 | `coding-agent/docs/extensions.md:1-20`；`security.md` |
| skill：只在系统提示词里放 name/description/path，命中才读全文 | `coding-agent/docs/skills.md` |
| MCP：stdio / streamable HTTP，工具与资源并入 | `coding-agent/docs/mcp.md` |
| RPC：四类记录（command / response / session event / extension UI），需要 `id` 关联 | `coding-agent/docs/rpc.md` |
| provider：43 个 `*.models.ts`、44 个 `api/*.ts` | `packages/ai/src/{providers,api}` |
| 明确没有：子代理、plan mode | `pi/README.md` |

### zcode（`D:/grharness/reference/zcode/ZCode-main`，Electron 桌面）

| 事实 | 位置 |
|---|---|
| 三层通信心智模型：内容 / 信封 / 通道 | `docs/architecture/communication-protocol-layers.md` |
| 每窗口一个 Local Host（`utilityProcess.fork`），同窗口多 workspace 按 key 共用 | `packages/desktop/src/host/index.ts:14`；审计文档 §1.2 |
| agent 独立子进程，按 workspaceKey 复用 + idle 超时回收 | `packages/services/src/zcode-agent/zcodeAgentProcessManager.ts:4,81-142` |
| 本地状态 sqlite（`node:sqlite`），表定义集中在 schema | `packages/services/src/project-storage/schema.ts:4` |
| Server 为状态唯一真相源，UI 只持视觉状态 | `docs/ZCode 项目架构分析与改进建议.md` §1.3 |

### OpenAI Agents SDK（官方文档，2026-11 读取）

| 事实 | 来源 |
|---|---|
| 原语只有四个：Agent、Handoff/agents-as-tools、Guardrail、Session | `openai-agents-python` 首页 |
| Runner 循环：模型输出 → 终止 / 转交 / 工具调用；`max_turns` 封顶 | `running_agents/`「The agent loop」 |
| 流式是独立通道，事件与最终结果分离 | `running_agents/`「Streaming」 |
| 会话是「跨轮记忆层」，与 `RunState`（可恢复的运行状态）分开 | 首页 + `running_agents/`「Runner lifecycle」 |

**⇒ 两个本地 harness 与一个官方 SDK 在七件事上完全同构；差异只在「住哪、存哪、怎么连」。**

---

## 7. 对本项目的直接含义（不构成决策，只列约束）

1. 底座票必须覆盖 L1–L5；只写一张「底座」票等于把五个不可逆决策塞进一次会话。
2. 功能票必须落在 L9，且一张票说清一个功能从输入到落库的完整形状；跨功能的结构（如子会话、工具结果）归底座票。
3. 事实缺口与研究票应挂在它服务的功能票上（如「检测器是否可用」的域闸判据），而不是独立成一张与功能平行的设计票。
