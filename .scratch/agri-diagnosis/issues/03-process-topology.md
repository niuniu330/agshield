Type: grilling
Status: resolved
Blocked by: 02

## Question

定进程拓扑与生命周期：

- 渲染 / 主 / agent / 推理四个角色，各住哪个进程。
- agent 是每会话一个、每窗口一个，还是全局一个。
- 本地推理放哪：主进程线程、worker，还是独立进程；与 agent 是否同进程。
- 启动顺序与就绪握手：谁先起、UI 在 agent 未就绪时显示什么。
- 空闲回收与复用粒度（按窗口 / 按工作区 / 按会话）。
- 崩溃重启：重启后会话恢复到什么程度。
- 单实例与多窗口：允不允许开第二个窗。

每个角色都要给出「为什么必须独立 / 为什么可以合并」的判据，不只给结论。

参考：pi 是单进程 SDK（`pi/packages/coding-agent/docs/sdk.md`）；zcode 的 `packages/desktop/src/host/index.ts:14` 与 `packages/services/src/zcode-agent/zcodeAgentProcessManager.ts:81-142`（按 workspaceKey 复用 + idle 超时回收）。

## Answer

### 0. 四角色的落位

```mermaid
flowchart LR
  subgraph R["渲染进程"]
    UI["React UI"]
  end
  subgraph M["主进程"]
    H["Host：sqlite 独占 · 工具执行器 · MCP 客户端 · 资产"]
    Y["YOLO worker_thread<br/>onnxruntime-node · CPU EP"]
    DB[("agri.db")]
  end
  subgraph A["agent 子进程 · 叶子"]
    S1["主会话 Agent 实例"]
    S2["专家 1 Agent 实例"]
    S3["专家 2 Agent 实例"]
  end
  UI <-->|"MessagePort"| H
  H <-->|"NDJSON stdio"| A
  H --- DB
  H --- Y
  S1 --> S2
```

**一条判据贯穿全票**：**谁拥有会死的状态，谁就不能被杀。** 数据库、MCP 连接、模型文件都不可丢，全在 main；agent 里只有可以随时重建的东西（消息数组、流）。

### 1. agent 进程：一个进程，N 个 `Agent` 实例

**每打开的会话一个 `Agent` 实例，全部住在同一个 agent 进程里。** 不是每会话一个进程。

判据：

- **pi 的 `Agent` 是普通类**，构造参数即 `initialState` / `tools` / `streamFn` / 全部钩子（`pi/packages/agent/src/agent.ts:238-270`），同进程可起任意多个互不可见的实例。我们要的是**上下文隔离**，不是故障隔离。
- **每会话一个进程会把 60–80MB 的 Node 基数乘以会话数**，换来的只有隔离崩溃——单用户桌面场景不值。
- **子代理要求同进程**：三位专家就是三个同构 `Agent` 实例。改成每会话一个进程，会诊立刻变成跨进程编排：多起 3 个进程、各连一条管道、各传一遍快照，成本翻倍而收益为零。
- 同时流式多条是安全的（全是 I/O 等待），各自有独立 `AbortController`。

**废弃 zcode 的 per-`workspaceKey` 复用**（`zcodeAgentProcessManager.ts:967`）：它的键是磁盘路径；我们没有 cwd，工作区是领域实体不是目录。

**为什么工作区也不构成进程边界**（旧仓票 33 + ADR-0020 已定：工作区是纯领域实体，「填一个名字，仅此而已」，无目录、无路径、无文件）：

| 旧仓事实 | 对本票的含义 |
|---|---|
| 工作区无磁盘绑定 | zcode 的键（路径 = 工具的 cwd）在我们这里**没有对应物**，想照抄都没有可抄的东西 |
| 长期记忆按工作区存（ADR-0021） | 是 **`recall_memory` 的查询参数**，不是进程隔离的理由 |
| 会话跨工作区可并存于同一窗口（会话列表全局） | 按工作区开进程会让「切个会话」变成「切个进程」，反而更贵 |
| 作物属会话、不属工作区 | 同一进程内不同会话可以有不同作物包与技能集，工具数组本来就是实例级 |

⇒ 工作区只影响 **`Agent` 实例的构造参数**（`workspace_id` / 作物包 / 检索范围），归 07（上下文装配）。

**接受的代价**：一个会话把进程打崩，所有在跑的轮次一起丢。兜底是 01 已定的「每位专家各自的 `abort` + 各自的轮次上限」与 18 的并发上限 3。

### 2. 持久化：main 独占 `agri.db`，agent 无状态

**agent 进程不打开任何数据库、不写任何文件。** 需要数据就发工具请求。

由此得到本票的核心不变量：

> **杀掉 agent 进程不丢数据。**

三条理由按强度排：

1. **守住官方知识库的接口缝**。旧仓票 22 定「官方知识库本质是云端服务，v1 用进程内本地替身伪装同一接口，接口即缝」。若 agent 直连 sqlite 做检索，这条缝当场失效——将来换真云服务要改 agent 内部代码。让工具走宿主，缝留在宿主侧。
2. **单写者**。`DatabaseSync` 是同步 API，多进程写要 WAL + `busy_timeout` + `SQLITE_BUSY` 处理，一整类新 bug；main 独占后不存在。
3. **重启语义塌缩**（见 §6）：agent 起来时由 main 把上下文推下去，它没有「自己的状态」要恢复。

**留的余地**：若将来 sqlite 拖慢 UI，把库挪进 main 的 `worker_thread` 即可，**协议两边都不用动**——因为工具本来就是过边界的。

### 3. 工具：声明与执行都在 agent，只有数据操作过边界

**工具是 `Agent` 实例的属性，不是进程的属性。** 每个 `Agent` 构造时拿到自己的工具数组；谁能用什么工具是**编排层**的事，住在 agent。

这条用的是 pi 的原生形状（`packages/agent/src/types.ts:478-500` 的 `AgentTool`，`packages/coding-agent/src/core/tools/read.ts:229-235` 的 `createReadToolDefinition(cwd, options)` + `options.operations` 注入）：**工具定义在本地，能力用接口注入；把接口的实现换成管道即可**，`AgentTool` 契约与 `agent-loop` 一行不改。

| 工具 | 工具定义住址 | 数据从哪来 | 主会话 | 子会话 |
|---|---|---|---|---|
| `archive_search` | agent | `kb.search` → main | ✅ | ✅ |
| `recall_memory` | agent | `memory.recall` → main | ✅ | ❌ |
| `web_search` | agent | **纯 HTTPS，不过边界** | ✅ | ✅ |
| MCP 动态工具 | agent（声明由 main 下发） | `mcp.call` → main | ✅ | ✅ |
| `consult_experts` | agent | 同进程子会话 | ✅ | ❌ |

**四个桥方法，全部在 main 实现**：

| 桥方法 | 做什么 |
|---|---|
| `kb.search` | FTS5 查官方库 + 用户资料库 |
| `memory.recall` | 长期记忆取回 |
| `mcp.call` | 调 MCP 工具（连接由 main 持有） |
| `asset.read` | 取资产字节，返回 `ImageContent`（base64 内联——这正是 pi 的 `AgentToolResult.content: (TextContent \| ImageContent)[]` 契约，`types.ts:424-446`） |

**永远在 main 的仍是这四件**：`agri.db`、MCP 连接、YOLO worker、资产文件。agent 只是不打开它们，改为请求。

**这条解开了上一轮那个「很怪」**：专家是一个完整的 `Agent`——有自己的上下文、自己的工具、自己的 `abort`。它调 `archive_search` 时，是**它自己的工具**在跑，只是把 FTS5 查询这一步发给 main；结果进它自己的 messages，主会话 0 字节。**主会话从头到尾没参与。**

**两个直接收益**：

1. **`web_search` 不排队**。它是唯一延迟敏感（1–3s）且无本地状态的工具；不再受 main 事件循环影响——用户资料库正在索引大 PDF 时，联网搜索照跑。
2. **工具策略落在构造处**。专家实例干脆不给 `recall_memory` 与 `consult_experts`，main 不必知道请求者是谁。后者的缺席是**递归护栏**（子代理能发起会诊就会无限嵌套），不是能力裁剪。

**MCP 工具声明的来源不变**：连接在 main，schema 只有 main 知道 ⇒ 握手时 main 把声明推给 agent，agent 据此生成 `AgentTool`（与旧仓票 06「宿主拥有工具注册表、agent 侧不自行发现」一致）。

**agent 仍是叶子进程**：MCP 子进程由 main spawn。

### 3b. 同进程多实例是 pi 的既有用法，不是我们的发明

「复用 pi」与「子代理同进程」不冲突——**同进程多 `Agent` 正是 pi 自己使用该类的方式**：

| 事实 | 出处 |
|---|---|
| `Agent` 是**每实例自带可变状态**的普通类：`createMutableAgentState()` 每次构造新建 `tools`/`messages`/`pendingToolCalls` | `packages/agent/src/agent.ts:83-112`、`:238-270` |
| `agent` 包**唯一**的模块级可变状态是 `defaultStreamFn`（宿主注入的默认流函数），与实例无关 | `packages/agent/src/stream-fn.ts:3` |
| `openai-completions` 这个我们要 vendor 的适配器**零模块级可变状态** | `packages/ai/src/api/openai-completions.ts` 无 `let` / 模块级 `Map`/`Set` |
| 官方 SDK 就是 `new Agent({...})` 一实例一会话 | `packages/coding-agent/src/core/sdk.ts:403` |
| pi 自身在测试与示例里并行构造多个 `Agent` | `packages/agent/test/agent.test.ts:115,130,152,168`、`packages/agent/examples/mcp-codemode/main.ts:31` |

⇒ 同进程多实例**只需要**满足一条：`setDefaultStreamFn` 只调用一次（或干脆每个实例显式传 `streamFn`，不碰全局）。我们的做法是后者。

**若将来确实需要跨进程子代理**，pi 也没有可复用的核心实现——它明写「skips features like sub-agents」（`README.md:19`），仓库里只有第三方扩展路径，`packages/coding-agent/src` 内零 subagent 实现（`grep -rn subagent` 只有一句注释）。⇒ **跨进程会诊等于从零发明**，这正是 01 选同进程的理由。

### 4. 本地推理：main 内 `worker_thread`，且不是工具

**YOLO 是图像进上下文之前的一道处理，不是 agent 能调的工具**（旧仓票 10:53「YOLO 是机制不是工具」，票 07 的流水线图）。

| 入口 | 路径 |
|---|---|
| 用户上传 | 渲染 → `pickImage()` → main 存资产 → **检测** → 送 agent |
| 摄像头快照 | agent 工具请求 → main → MCP 取帧 → 存资产 → **检测** → 回给发起者 |

**不变量：每一张进上下文的图，都在 main 侧生成并附带检测结果。** 检测文本与原图一起交给模型，YOLO 结果不展示给用户（旧仓票 07）。

落点判据：

- **不能放 agent**：agent 会重启，24MB 模型每次重载；且检测发生在 agent 被叫醒之前（用户传图要先出检测结果才能组首轮请求），放 agent 会被启动顺序卡住。
- **不能放渲染层**：WASM 版性能劣于原生，解包 143MB。
- **不单开进程**：293MB 的 ORT 运行时再复制一份，只为「传一张图、拿一组框」。
- **必须 worker**：`onnxruntime-node` 的 `Run` 是同步阻塞，放主线程会卡窗口。
- 配置：`intra_op_num_threads: 2–4`（默认为核数，会在用户机器上抢满整机）、`executionMode: sequential`。

### 5. 启动顺序与就绪握手

```mermaid
sequenceDiagram
  participant M as main
  participant R as renderer
  participant A as agent 子进程
  participant W as YOLO worker
  M->>M: app ready → 打开 sqlite + 迁移
  M->>R: 建窗口、加载页面、did-finish-load 后转移 MessagePort
  M->>A: spawn（并行，不等窗口）
  A-->>M: ready（协议版本 + 能力 + 工具声明回执）
  M-->>R: 就绪
  M->>W: 懒起，首次检测才加载模型
  Note over R: 就绪前只显示启动态，不发业务命令
```

窗口先出、agent 并行起。渲染层在「协议就绪」前**不得发业务命令**。握手版本不一致 ⇒ 杀掉旧进程重启（同包同发，不一致只能是残留）。

### 6. 空闲回收：进程级不回收，会话级释放

- **进程寿命 = 应用寿命。** 空闲时它只有 Node 基线和一条打开的 stdio，没有模型、没有轮询。杀掉再拉起要 1–2 秒 + MCP 重连（握手可能几秒），纯亏。
- **会话关闭（或切走后超时）释放该会话的 `Agent` 实例**，内存历史丢掉，再打开时从库里重新推。这条不是额外机制，是 §2 不变量的直接推论。
- zcode 那条 5 分钟 idle 只在它「按需探测 MCP 状态」的独立泳道上有意义（`zcodeAgentService.ts:430`），我们没有对应物。**不照抄。**

### 7. 崩溃重启：退避重试 + 不自动续跑

| 项 | 决定 |
|---|---|
| 检测 | `child.on("exit")` 非零码 / 主动关闭之外；stdio 意外关闭；握手超时 10s |
| 策略 | 1s / 2s / 4s / 8s / 16s / 封顶 30s；**5 分钟内 5 次失败即停**，UI 显示「诊断服务无法启动」+ 重试按钮 + 打开数据目录 |
| 重启后 | main 重新推送当前打开会话的上下文；**进行中的一轮标记中断，不自动重发** |
| 为什么不自愈重发 | 崩溃若由该轮内容触发，自动重发即崩溃循环，退避会把循环放大成持续占用 |
| 未完成的工具调用 | 结果丢失，该行标失败（行状态归 05） |
| 杀进程 | agent 是叶子进程（§3：它不 spawn 任何子进程）⇒ `child.kill()` 即可，**不需要 `taskkill /T`** |
| 重启后工具请求 | 在飞的桥请求（`kb.search` 等）随连接一起丢，结果标失败；**不与新进程重放**（否则等于自动重发一轮的一半） |
| main 退出 | 必须回收 MCP 子进程树：`taskkill /pid <pid> /T /F`（Windows 无优雅信号，与 pi 同法 `pi/packages/mcp/src/transports/stdio.ts:23`） |

### 8. 单实例、单窗口

`app.requestSingleInstanceLock()`，未获锁直接退出，第二次启动只聚焦已有窗口（zcode 同法 `packages/desktop/src/main/index.ts:2101`）。

判据：多窗口会要求「每窗口一个 agent 进程」或「共享进程但 UI 状态隔离」，两条都让 §1 的结论变贵；三栏布局本身没必要多窗。⇒ 票 24 的「同一会话能否在两窗开」**不成立**，无此问题。

### 9. 与旧仓的关系

| 项 | 旧仓 | 本票 |
|---|---|---|
| agent 载体 | `utilityProcess.fork` | **推翻**：`spawn` + `ELECTRON_RUN_AS_NODE`（02 已查明 `utilityProcess` 不能配可写 stdin） |
| 进程数 | 三进程 | **继承**（渲染 / 主 / agent；YOLO 是主进程内线程，不算进程） |
| 工具执行处 | agent 侧（旧票 04 架构图：agent 子进程内画着「工具执行器」） | **继承**：工具定义与执行都在 agent；只有 `kb.search` / `memory.recall` / `mcp.call` / `asset.read` 四个数据操作过边界 |
| 工具形态 | pi 的 `AgentTool` + `Operations` 注入 | **继承**：`Operations` 的实现换成管道，`AgentTool` 契约与 `agent-loop` 零改动 |
| YOLO 落点 | 主进程 worker_threads，CPU EP | **继承** |
| 复用粒度 | 未定（fog 里「按 `workspace_id` 近乎显然」） | **废除该猜测**：不用工作区键，一个进程服务全部会话 |
| MCP 住址 | vendoring 计划写「`pi-mcp` 进 `packages/harness`」 | **改**：连接与客户端在 main（摄像头快照要与 YOLO 串接），工具声明下发给 agent |
| 自动重启 / idle 回收 | 「要补」 | **落实**：进程不回收、会话级释放、崩溃退避重启 |

### 10. 下游输入

| 约束 | 落到哪张票 |
|---|---|
| 协议双向：命令下行、事件上行、**桥请求上行**（4 个方法） | 04（边界协议） |
| 工具声明由宿主下发（MCP schema 只有 main 知道） | 04、09 |
| 子代理工具面（除 `recall_memory` 与 `consult_experts`）、递归护栏 | 12、18 |
| 中断轮不自动续跑、在飞桥请求不重放 | 05、24 |
| 每图必带检测结果；两入口都在 main | 15 |
| 桥方法超时（`mcp.call` 等 main 忙时的排队边界） | 09、10 |
| 启动态 / 不可启动态 | 25 |
