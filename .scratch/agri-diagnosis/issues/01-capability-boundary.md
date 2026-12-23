Type: grilling
Status: resolved
Blocked by: —

## Question

pi 是编码 harness，功能面比我们需要的宽。逐项判定「要 / 不要 / 以后再说」，并给出判据：

- 多界面（TUI / print / JSON / RPC）
- 代码级扩展（与宿主同权限）
- skill 与渐进披露
- MCP
- 子代理
- 上下文压缩
- plan mode
- 主题与命令面板
- LSP 与文件工具
- 包管理与自更新
- 容器化

判定这张表，底座规模就确定了：后面每张票讨论「抄 / 改 / 自写」时，以此表为准，避免被 pi 的现成功能牵着走。

每项「不要」都必须写理由；只写结论的表，以后会被功能诱惑推翻。

参考：`pi/README.md` 的功能清单、`pi/packages/*` 的包构成、`pi/packages/coding-agent/docs/` 目录。

## Answer

### 判据表

判定对象是**能力**，不是 **pi 的实现**。底座自写，所以「要」= 自己实现，「不要」= 不进底座。

| # | pi 的项 | 判定 | 判据 |
|---|---|---|---|
| 1 | 多界面（TUI / print / JSON / RPC） | **不要** | 单一 GUI 出口。我们是桌面应用，没有终端用户；四种形态全部服务于「从命令行驱动 agent」这一使用方式。测试驱动走**协议层**（`prompt` 命令 + 事件流），不靠 CLI 模式 |
| 2 | 代码级扩展（与宿主同权限） | **不要** | 技能包契约是「零可执行代码」（`23-crop-skill-pack-spec` 前提），开代码级扩展等于给市场分发 RCE 通道。且它能做的事在固定六工具、单 provider、无命令面板下**无一有落点** |
| 3 | skill 与渐进披露 | **要** | 作物包的 `SKILL.md` 正是方法论载体；包多 skill 时全文不能常驻上下文。启动只注入 name/description/path，命中才读全文 |
| 4 | MCP | **要**（stdio + streamable-HTTP；无 OAuth） | 第三方 MCP 由用户配置——与普通 harness 同等待遇。传输两条都支持（本地进程 + 远程 URL）；认证只到「静态 header」一级，见下方约束 1 |
| 5 | 子代理 | **要**，但仅会诊；**同进程子会话** | 只需上下文隔离，不需故障隔离。见下方约束 2 |
| 6 | 上下文压缩 | **不要**（含图像降级与摘要压缩） | 用户裁决。溢出走 usage 闸门，见下方约束 3 |
| 7 | plan mode | **不要** | 价值前提是「有写操作，先演练再执行」。我们零写操作，其全部机制（禁 write/edit、bash allowlist、计划提取）**无对象** |
| 8 | 主题 | **要**（浅 / 深 / 跟随系统） | 三态切换已由 UI 骨架定；词表与色板自写 |
| 9 | 命令面板 | **不要** | 面板形态是终端交互（`/` 唤起）。GUI 有可见按钮与菜单；`/skill:name` 的补救价值被「会话单作物」抵消——一个会话只有一个作物包，包里 skill 数量少到可直接列出 |
| 10 | LSP 与文件工具 | **不要** | 无 cwd 概念（工作区不指向目录）、无写文件工具、无 shell。知识库解析在宿主索引侧，不在 agent 工具侧 |
| 11 | 包管理与自更新 | 自更新**不要**；包管理**要**但归宿主 | 应用本体不更新（ADR-0011）。技能包安装/卸载/更新是**宿主设置界面**行为，不是 agent 工具，也不是 CLI 子命令 |
| 12 | 容器化 | **不要** | 不是「不需要隔离」，是**没有可隔离的危险面**：工具全只读、副作用为零（ADR-0003），最坏后果是回答不准 |

### pi 的事实更正

票面假设「pi 功能面比我们宽」只对一半，实测：

- **pi 刻意极简**：`README.md` 明写 `skips features like sub-agents and plan mode`。这两项在 pi 里都只是 `examples/extensions/` 下的示例扩展，不是核心能力（`examples/extensions/subagent/index.ts`、`plan-mode/index.ts`）。
- **pi 没有 LSP**：`packages/agent/src`、`packages/coding-agent/src`、全部 docs 里只有 `security.md` 一句把 language server 当子进程风险提及，无任何实现。
- **pi 也没有命令面板**：`slash-commands.md` 开篇即「Type `/` in Pi's **terminal editor**」。它是 TUI 的产物。
- **pi 的「宽」在编码垂直深度**：文件工具 4,090 行、extensions 文档 158 KB、compaction 1,773 行、MCP 客户端 4,746 行（含 oauth 2,172）、包管理 + `pi update --self`。
- **我们要的领域能力 pi 一个都没有**：图像、知识检索、会诊、传感器、行投影、sqlite。

⇒ 01 的实质产出是「**9 项不要 + 3 项要**」，而不是挑几个 pi 功能。且「要」意味着自己实现。

### 三条留下的硬约束

三条都写进票是因为它们**限定了下游票的可用形状**，不是实现细节。

**约束 1 — MCP：两个传输、一个认证缝。**
- 传输：stdio（`command`/`args`/`env`/`cwd`）+ streamable-HTTP（`url`/`headers`）。**不支持 legacy SSE**（已废弃的旧传输，与 pi 一致：`packages/mcp/src/config.ts:125` 直接判非法）。
- 认证：v1 只支持**静态 header**（用户粘 Bearer token / API key），支持 `${ENV}` 展开以便不落明文。
- **必须留 `McpAuth` 接口缝**，形状对齐 pi 的 `AuthProvider`（`packages/mcp/src/auth-provider.ts`）：`token(): Promise<string | undefined>` + `onUnauthorized?(ctx)`。传输层只认这个接口，v1 塞一个「返回常量」的实现。将来补 OAuth 时只换实现，**传输层与工具注册不动**。
- 被排除的只有「必须走浏览器授权」的托管服务；内网服务、局域网设备、带预置 API key 的 SaaS 全部可用。
- 暴露策略只留 `direct` / `hidden`（不采 pi 默认的 `codemode`——`mcp-servers.ts:177` 的 `config.exposure ?? "codemode"` 意味着默认根本不给模型声明工具）。

**约束 2 — 子代理：同进程子会话，不用 spawn。**
- pi 的示例 subagent 是 `spawn` 一个 `pi` 可执行文件（`--mode json -p --no-session`，`index.ts:389`），并发上限 8/4（:38-39）。那是为了「隔离上下文 + 隔离崩溃 + 复用 CLI」，我们只需要第一条。
- 我们的 `Agent` 是普通类，构造参数即 `tools`/`streamFn`/钩子（`packages/agent/src/agent.ts:238-270`），同进程起三个互不可见的实例即可，**循环零改动**。
- 硬要求：每个子会话必须有**自己的 `abort` 信号**与**自己的轮次上限**。原因：同进程下没有崩溃隔离，一个专家跑飞会拖住整个 agent 子进程；这两个旋钮是唯一兜底。
- 已知风险（记在案）：若将来会诊变「后台长任务托管」，同进程会先撞墙——那是**进程模型变更**，归 03 票。

**约束 3 — 上下文溢出：usage 闸门，不压缩。**
- 不估算 token（不引 tokenizer），直接读上次响应的 `usage.prompt_tokens`（端点给的精确值，本来就落 `model_usage` 表）。
- 超 80% → UI 提示「建议新开会话」；超限 → 把端点的 `context_length_exceeded` 翻译成人话（「本会话已超出模型上下文窗口，请新开会话，历史完整保存」）。
- **明确不要**的三件：图像占位降级、摘要压缩、发送前估算拦截。
- 后果：长会话终会撞墙。这是接受的代价——诊断会话天然短（问诊→看图→结论→防治建议，通常 10–30 轮），且历史完整保存在 sqlite，新开会话不丢数据。

### 与旧仓的关系

旧仓（`D:/grharness`，21 条 ADR）覆盖了 11 项中的 7 项，本次裁决与之的关系：

| 项 | 旧仓 | 本票 |
|---|---|---|
| 多界面 | TUI、pi RPC 已否决（ADR-0015） | **继承并扩大**：四种形态全不要 |
| skill | 要（票 06/16/23） | **继承** |
| MCP | 要，stdio+HTTP+OAuth（ADR-0014） | **收窄**：去 OAuth |
| 子代理 | 要，同进程子会话（ADR-0007） | **继承** |
| 压缩 | 不要，30 行降级兜底（ADR-0005） | **收紧**：降级也不要 |
| 主题 | 要，三态（票 09） | **继承** |
| 包管理/自更新 | 自更新不要（ADR-0011）；包管理要 | **继承** |
| 代码级扩展 | **旧仓空白** | **新裁：不要** |
| plan mode | **旧仓空白** | **新裁：不要** |
| 命令面板 | **旧仓空白** | **新裁：不要** |
| 容器化 | **旧仓空白** | **新裁：不要** |

旧仓的结论按「vendor 哪些包」组织；新图的 map 已改为「底座自写、pi 只作源码参照」，故属「要」的项（skill / MCP / 主题 / 子代理）都需要**重写**而非搬入。

### 下游输入

| 约束 | 落到哪张票 |
|---|---|
| `McpTransport` 两实现 + `McpAuth` 接口缝 | 11（扩展面与信任） |
| 子会话的 abort + 轮次上限；同进程三实例 | 12（子代理机制）、18（会诊） |
| usage 闸门与溢出文案 | 08（模型接入）、25（UI） |
| 测试走协议层、不做 CLI 模式 | 10（测试策略） |
| 渐进披露的注入形态（name/description/path） | 07（上下文装配）、11 |
