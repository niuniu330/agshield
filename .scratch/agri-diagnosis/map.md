# 水稻诊断工作台：设计基线

Label: `wayfinder:map`

## Destination

一份可直接开工的 v1 设计基线：底座 13 票定死结构，功能 12 票各自说到「模型输出什么、系统落什么、UI 显示什么」，内容生产有明确产出与验收。走完这张图，实施阶段不再需要设计裁决。不含实现代码。

## Notes

- **项目**：水稻病虫害诊断与防治的 Windows 桌面应用。统一对话式界面，用户拍叶/传图/描述症状，agent 结合本地视觉检测、知识库检索、联网检索、多专家会诊给出诊断与防治建议。面向农户与农技员，不做角色区分。开源毕设定位，不商用，交付源码，不打包。
- **底座自写，不复用 pi 的包**：pi 只作源码参照。每张底座票讨论时按需查 pi 源码，在该票 Answer 记「借鉴 / 改造 / 自写 / 不采用」；全局复用清单不在任何前置票里拍板，汇入「底座定稿」。
- **先底座后功能**：功能票全部挡在底座定稿之后；底座内部按依赖串行，不跳层。依赖链见 `docs/research/agent-harness-design.md` §2。
- **调研底本**：`docs/research/agent-harness-design.md`（七件事解剖、决策 DAG、两个本地 harness 的 `文件:行` 事实）。底座各票讨论时先查它的附录，避免重复考证 pi 源码。
- **判据优先**：每条裁决点名依据（pi 源码位置 / 实测 / 官方文本）；当场查不到就派 research，结论并入本票，不单开平行设计票。
- **决策住票**：关闭即最终态。作废即删，不留删除线、不堆「已修订」。同一件事只在一张票里说。
- **术语**：讨论中定下的术语当场落 `GLOSSARY.md`（尚未创建，第一条术语确认时建）。
- **证据仓**：`D:/grharness` 只读——pi 源码、zcode 参考、实测与调研、旧原型。只取事实，不继承措辞；新仓不复制它的票。
- **技能**：每张票按其 `Type:` 行读对应技能（`grilling` / `prototype` / `research` / `task`）。

## 实施状态（2026-11-21）

**全部 27 张票已 resolved**（01-03 为已决底座票；04-27 由 agent 按「继承旧仓 ADR + 新裁执行层」定案并实现，定案落在 `docs/adr/0022-0027`，各票 Answer 记摘要）。应用已实现并交付可运行源码：`apps/desktop` + `packages/harness` + `packages/domain` + `assets/`。运行方式见根 README。遗留研究项集中登记在 `docs/known-gaps.md`（域闸判据、GB/T 8321 解析、评测运行器等）。

### UI 一比一复刻（2026-11-22 追记）

渲染层按 `prototype-ui-shell.html` 全量重写：原型 CSS 逐类名移植进 `styles.css`；组件（Sidebar/Chat/RightPane/Settings/MarketView/KbView/Flyouts）与原型 DOM 同构。随复刻落地的数据面扩展：模型设置升级为多供应商 + 思考档位（`settingsSchema.model` → providers 列表，旧单供应商配置自动迁移；agent 侧仍消费 `ModelConfig`，`resolveModelConfig` 解析）；第三方 MCP 服务器可配置（`mcpServers` 设置 + `mcp.save/delete/test` 命令，`McpHost.upsert/remove`）；市场清单加展示字段（brief/section/entitiesCount/detectorMeta/changelog）；新增 `diagnosis.recent` 命令供右栏诊断足迹。**无边框窗口**（票 02 Q6 扩展）：`titleBarStyle:"hidden"` + 内容延伸到顶 + 自绘 win-dots（最小化/最大化还原/关闭，`win-control` IPC + `win-state` 广播），拖拽区用 `-webkit-app-region`（titlebar/s-dragbar/mv-head），参考 ZCode 桌面壳（原仓 `reference/zcode`，其 Windows 用 frame:false + acrylic，我们取 hidden title bar 保留系统圆角阴影）；preload 暴露面由四件扩为六件（+`winControl`/`onWinState`）。会诊确认卡与空态为原型未画部分的自拟补全（沿用原型 token）。

### 交互深检（2026-11-22 二追记）

复刻完成后对全部交互路径做了一轮静态审查 + 不夺屏实机走查（Ego 浏览器加载构建产物 + CDP 注入模拟后端 shim——MessageChannel 假服务端回信封，全程不碰用户焦点/窗口；Ego 窗口被遮挡时 `captureScreenshot` 拿不到帧，改用纯 DOM 断言）。修复 13 处：① `onWinState` 监听器泄漏（WindowControls 随折叠/视图切换频繁挂卸，preload 改为返回退订函数）；② Flyouts 的 document click 处理器是空壳（点击外部关浮层从未生效），补齐：外部点击关浮层、`[data-flyout-trigger]` 元素自管开关语义（侧栏新建对话/新建工作区/空态按钮/工作区页按钮/发送按钮）、浮层内点空白收起下拉；③ 发送守卫——无会话时发送曾把输入文字静默清空（store.send 对空 sessionId no-op 后照样 clearAttachments），改为打开新建会话浮层并保留文字；④ IME 组合回车误发（`e.nativeEvent.isComposing` 守卫）；⑤ 受控输入经 IPC 往返丢字符：模型页 Base URL/API Key 改本地草稿 + 400ms 防抖落库、看板刷新间隔改 blur 提交（小数点此前输不进去）；⑥ 全局快捷键 Ctrl+K 此前未实现但快捷键页已承诺（store nonce 信号 → 侧栏聚焦会话搜索）；⑦ 右栏标签状态提升进 store（折叠再展开曾重置回数据看板）；⑧ toast 计时器互踩（连续 toast 被上一个计时器提前清掉）；⑨ 右栏摄像头/技能包导入/工作区删除预览/知识库移除条目共 5 处缺 catch 的未处理 rejection，统一 showToast 兜底；⑩ 设置页切页滚动复位 + 重开清搜索词；⑪ 会话标题 contenteditable 回车换行 → 改为提交；⑫ DevicesPage save 里死代码 `settings.get` 移除；⑬ 标签关闭逻辑从 setState updater 内调 setState 改为纯计算。走查断言全绿：浮层三弹层互斥、模型两级弹层选中落库、标签开合语义（关非激活不动 active）、折叠/展开恢复 cam 标签、市场详情窗控归属、知识库失效移除自愈、MCP 表单 stdio/HTTP 切换与保存链路、Ctrl+N/,/K/B/U 与 Escape、win-control IPC 记录。**约束**：验证方式一律不夺焦点——CDP 驱动渲染层或 PrintWindow 离屏截图，禁止 SetForegroundWindow/TOPMOST/全局鼠标/SendKeys。

**白屏事故 + 排版回退（2026-11-22 三追记）**：① 复现并修复「市场页点侧栏会话 → 白屏」——`openSession` 直接改 view 绕过 `setView`，残留的 `body.market-open` 类把 `.col-main/.col-pane` 藏掉；处置是**整体拆除 body 类机制**（setView 不再切类、删 `body.market-open/kb-open/pane-collapsed` 四条规则），显隐完全由组件级条件渲染负责。② 随后按 ZCode 插件市场截图重排了市场/知识库整页（全宽、大标题+右侧操作、胶囊搜索、分组分隔线、行卡）——**用户否决（"还不如原来的"）已全部回退**，恢复 920px 左对齐限宽 + 小卡片 + 标题行内搜索的原版排版；白屏修复保留。用户对市场页排版的最终取向以原版为准，后续不要再主动往「全宽行卡」方向改。

**右栏默认收起 + 草稿态空态（2026-11-22 四追记，用户指定参考 ZCode 源码）**：① `paneCollapsed` 默认 true——看板随启动收起，点标题栏「展开右栏」键才拉出。② 草稿态空态照搬 ZCode `ConversationDraftEmptyState`（`packages/ui/src/v4/`）的语义：触发条件 `sessionId === null`（我们放宽为「无选中会话或会话 0 行」，因为我们的会话建即落库、ZCode 发首条才落）；时间问候分档边界 5/9/12/14/18/23 保真，跨档 setTimeout 自动换句，字号 clamp(20px, 2.2vw, 30px)（ZCode 是量宽自适应 20-30px，我们用简化 clamp）；线框水印 + 底部渐隐 mask（ZCode 用 light 线框/dark 专用资源，我们统一线框 Leaf）；composer 居中悬浮（ZCode `centered={isDraft}`，我们用 `.col-main.at-draft` flex 居中 + titlebar absolute 贴顶）；下方引导 chips 对应 ZCode 的建议提示（周报总结/报错修复…），我们换成诊断四项：拍照识病/描述症状/用药安全查询/田块环境，点击分别 调起选图/聚焦输入/预填用药话术/预填传感器话术。原小图标 EmptyState 组件删除。草稿态下发送（无会话）仍走「打开新建会话浮层、保留文字」守卫。

## Decisions so far

- [底座定稿](issues/13-foundation-finalize.md): **底座自写（对旧仓 ADR-0001 改判）**——pi 只作源码参照、逐模块借鉴清单落表；三包结构 `packages/harness`（自写循环/LLM/MCP/skill，仅 zod 一个运行时依赖）/ `packages/domain`（协议/行投影/工具/提示词/会诊）/ `apps/desktop`。见本仓 `docs/adr/0026`。
- [边界协议与会话模型](issues/04-boundary-protocol.md)+[05](issues/05-session-data-model.md)+[24](issues/24-session-management.md): 一套信封两张命令面（29+8 命令、四桥方法）；**行表真相源**（无事件日志，投影行直接落库）；中断归一化不续跑；子会话不落库。见 `docs/adr/0022`。
- [循环/上下文/模型接入](issues/06-loop-semantics.md)+[07](issues/07-context-assembly.md)+[08](issues/08-model-access.md): pi 语义子集循环 + maxTurns=32；八段提示词定序（领域规则压过 skill）；单 provider 自实现流式适配器（零 SDK）；usage 闸门。见 `docs/adr/0023`。
- [工具契约与诊断卡](issues/09-tool-contract.md)+[14](issues/14-diagnosis-flow.md)+[19](issues/19-long-term-memory.md): 四件套契约；**工具面修订=六领域+二结构化回报**（report_diagnosis/propose_memory，对 ADR-0003 窄口修订）；诊断卡路线 A'；出处机器可读格式。见 `docs/adr/0024`。
- [扩展信任与子代理](issues/11-extension-trust.md)+[12](issues/12-subagent-mechanism.md)+[18](issues/18-expert-consultation.md): skill/MCP 两级信任+McpAuth 缝；同进程子会话+确认卡成本门控；三态汇总+分歧二轮。见 `docs/adr/0025`。
- [功能定案集](issues/15-vision-detection.md)…[27](issues/27-corpus-production.md): 视觉（滑窗 D=1600/T 阶梯/域闸未找到的处置）、检索（FTS5 trigram/出处+版本日期）、联网（degoog+Exa 兜底）、记忆/工作区/包/传感器/设置/UI 收口/知识内容 28 实体卡/语料生产——逐票定案见 `docs/adr/0027`。

- [进程拓扑](issues/03-process-topology.md): **一个 agent 进程 + N 个 `Agent` 实例**（每打开会话一个；子代理是同一进程里的同构实例，上下文天然隔离）；**废弃 zcode 的 per-`workspaceKey` 复用**（我们没有 cwd）。**main 独占 `agri.db`，agent 不打开任何数据库、不写任何文件**——核心不变量「杀掉 agent 进程不丢数据」，理由是守住官方知识库的接口缝（旧票 22）、单写者（`DatabaseSync` 同步 API）、重启语义塌缩。**工具定义与执行都在 agent**（pi 的 `AgentTool` + `Operations` 注入形态，只把 `Operations` 的实现换成管道，`agent-loop` 零改动）；**只有 4 个数据操作过边界**——`kb.search` / `memory.recall` / `mcp.call` / `asset.read`，全在 main 实现；**`web_search` 完全不过边界**（纯 HTTPS，不受 main 事件循环排队）。**永远住 main 的四件**：`agri.db`、MCP 连接、YOLO worker、资产文件。**子代理 = 完整 `Agent` 实例**（自己的上下文、自己的工具、自己的 abort）：可调 `archive_search` 等全部工具，**不给 `recall_memory`**（记忆是主会话特权），**也不给 `consult_experts`**（递归护栏），工具策略落在实例构造处而非请求方判定。**YOLO 是图像进上下文前的处理、不是工具**（旧仓票 07/10），在 main 的 worker_thread 单线程串行、CPU EP，两入口（上传 / 摄像头快照）都必经；**MCP 连接因此在 main**，工具声明由 main 握手时下发给 agent，连带 **agent 是叶子进程**（杀它 `child.kill()` 即可）。启动：窗口先出、agent 并行起、握手带协议版本与工具声明。**进程级不回收、会话级释放 `Agent` 实例**；崩溃退避 1/2/4/8/16/30s、5 分钟 5 次即停、**中断轮不自动续跑、在飞桥请求不重放**；**单实例单窗口**。
- [运行环境与桌面壳](issues/02-runtime-and-shell.md): **Electron 44.11.5 精确钉死**（Chromium 152 / Node 24.22.3，44.x 内可跟补丁、升主版本是显式动作）；**运行时只认 Electron 内置 Node**（agent 用 `spawn(process.execPath)` + `ELECTRON_RUN_AS_NODE=1`；`utilityProcess` 不能 pipe stdin，故不可作 agent 载体）；工具链跟随 zcode——pnpm 10.33.2 / TS 6.0.2 / Vite 8 / tsup 8.5 / Tailwind 4 / zustand 5 / oxlint+oxfmt / vitest 4.1。**双构建永不交叉**（renderer 走 Vite，main/preload/agent 走 tsup；`removeNodeProtocol: false` + 产物断言「无 `from "sqlite"`」；preload 必须 CJS 单文件 `.cjs`）。**preload 只暴露四件**（pickImage / onServicePort / revealUserData / appMeta）且**渲染层永远拿不到文件系统路径**。图像走 **`agri-asset://<sha256>` 自定义协议**（URL 里无路径 ⇒ 路径授权漏洞整类不存在；Range 交原生 file loader）。安全基线 = contextIsolation:true / nodeIntegration:false / 默认沙箱 / 不设 webviewTag / **渲染层加 CSP 且 `connect-src 'none'`**（zcode 无 CSP，这是唯一安全差异）。能力核实：`node:sqlite` 在 Node 24.22.3 为 RC 且 FTS5 可用（`onnxruntime-node` 是 N-API 模块，无需 rebuild；旧仓「必须 win_delay_load_hook」表述降级为实施期验证项）。
- [能力边界](issues/01-capability-boundary.md): pi 的 12 项能力里**只留 3 项**——skill 渐进披露、MCP（stdio + streamable-HTTP，认证只到静态 header、留 `McpAuth` 缝）、子代理（**同进程子会话**，仅会诊）。**9 项不要**：多界面（含 CLI 四种形态，测试走协议层）、代码级扩展、上下文压缩（连图像降级都不要；溢出走 usage 闸门）、plan mode、命令面板、LSP 与文件工具、应用自更新（包管理归宿主设置界面）、容器化。主题要（浅/深/跟随系统）。旧仓 4 项空白（代码级扩展 / plan mode / 命令面板 / 容器化）本次新裁为不要；MCP 由旧仓的「含 OAuth」收窄，压缩由「30 行降级」收紧为「零压缩」。

## Not yet specified

- **崩溃排查**：agent 子进程反复崩溃时用户看到什么、日志落在哪、要不要「打开数据目录」入口。（[02](issues/02-runtime-and-shell.md) 已定**入口存在**：preload 暴露 `revealUserData()`；[03](issues/03-process-topology.md) 已定**何时停**：退避 1/2/4/8/16/30s、5 分钟 5 次即停、UI 出「诊断服务无法启动」+ 重试 + 打开目录。未定的是日志文件落哪个子目录、轮转与保留、崩溃时的 stderr 尾巴怎么呈现。)
- **交付源码的构建说明**：自带前置条件与首次运行指引到什么程度。
- **图像元数据**：EXIF/GPS 是否在发送前剥离（图会发往用户配置的端点）。

## Out of scope

- 商用、分发、隐私政策与许可替换（开源即终点）。
- 真实硬件与物联网设备接入。
- GPU 加速。
- 自建模型代理服务。
- 应用自更新与打包签名。
- 回访提醒、采购建议、面积字段。
