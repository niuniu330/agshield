Type: grilling
Status: resolved
Blocked by: 01

## Question

定运行环境与桌面壳的可执行约束：

- Electron 版本基线；Node 版本是否锁定。
- 能力核实：`node:sqlite`、原生模块（onnxruntime-node）、`utilityProcess`、文件系统权限是否够用。
- Windows 优先意味着哪些具体限制：路径长度与编码、GPU/ANGLE、安装器与便携模式、中文路径。
- 渲染层技术选型（框架、构建工具、样式方案）——只需定到「能用且不挡事」。
- Electron 安全基线：`contextIsolation`、`nodeIntegration`、preload 暴露面（哪些能力经 preload 暴露，哪些必须留在主进程）。

参考：`zcode` 的 `packages/desktop`；本项目不 vendor pi 的壳，pi 没有桌面壳可抄。

## Answer

### 继承旧仓的部分（不重开）

| 项 | 结论 | 出处（旧仓） |
|---|---|---|
| 壳 | Electron，否决 Tauri | ADR-0002 |
| 进程 | 三个自有进程：renderer / main（含 Host 与 YOLO worker）/ agent 子进程 | ADR-0002:14、票 04 |
| agent 通道 | NDJSON stdio，否决 pi `--mode rpc` | 票 04 §3、ADR-0015 |
| YOLO | 主进程 `worker_threads` + `onnxruntime-node`，只 CPU EP | 票 04 §4 |
| 分发 | 不打包、不签名、不自更新，交付源码 | ADR-0011 |
| UI | 纯 Web React，不做 pi-tui；输入框普通 textarea，不做 Lexical | 票 09 Q3/Q4 |
| 单测 | vitest（包内）+ node:test（仓库脚本），排除 jest | 票 27 |
| 存储 | `node:sqlite` `DatabaseSync`，不用 better-sqlite3 | 票 05 §3 |
| 仓库 | 单仓多包：`apps/desktop` / `packages/domain` / `packages/harness` | 票 03 §4 |

**旧仓没有技术栈 ADR**——`map.md` 把「工程基线（版本/vendoring/脚手架）」撤销为执行层。故版本、构建工具、包管理器全部在本票新定。

### Q1 Electron 版本基线 — 定：`44.11.5`，精确钉死

`package.json` 写精确版本（不带 `^`）。44.11.5 = Chromium 152.0.7977.169 / **Node 24.22.3**。

- 与 zcode 同主版本（zcode 钉 44.7.0）⇒ 已知行为、踩坑记录、Chromium 层同代。
- 45.4.1 虽是最新稳定且同为 Node 24.22.3，但**对我们零收益**（不用 WebGL；Chromium 156 无对应需求）。
- **升级规则**：44.x 内可跟补丁（显式改版本号，不是浮动）；升主版本是显式动作，需重跑 `node:sqlite` / `onnxruntime-node` / `utilityProcess` 三项能力核实。写入 `docs/` 的升级清单。

### Q2 Node 运行时 — 定：只认 Electron 内置 Node

**运行时只有一个 Node 版本 = Electron 内置的 24.22.3。** 用户机器不需要装 Node。

- agent 子进程：`spawn(process.execPath, [entry], { env: { ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe","pipe","pipe"] })`。这正是 zcode 的做法（`packages/services/src/zcode-agent/zcodeAgentProcessManager.ts:383-390`、`:1172-1188`）。
- **必须用 `child_process.spawn`，不能用 `utilityProcess`**：Electron 官方文档明确 `utilityProcess.fork` 的 `stdio` 只支持 stdout/stderr 的 `pipe`/`ignore`/`inherit`，**配置 stdin 为非 `ignore` 会报错**。而 NDJSON stdio 协议必须有可写 stdin。
- 系统 Node 只服务构建（`engines.node: ">=24"` + `.nvmrc`），不进运行时契约。
- pi 的 `engines.node >= 22.19.0` 是**对系统 Node 的要求**，被这条覆盖：vendored 代码跑在 24.22.3 上，满足。

### Q3 工具链 — 定：跟随 zcode

| 层 | 选型 | 版本 |
|---|---|---|
| 包管理 | **pnpm**（`packageManager: "pnpm@10.33.2"`） | 10.33.2 |
| TS | TypeScript，`target es2024` / `module nodenext` / `composite` / `verbatimModuleSyntax` / `isolatedModules` / `noUncheckedIndexedAccess` | 6.0.2 |
| 渲染构建 | **Vite** + `@vitejs/plugin-react` | 8.0.2 / 6.0.1 |
| main/preload/agent 构建 | **tsup** | 8.5 |
| 样式 | **Tailwind 4**（CSS-first：`@import "tailwindcss" source(".")` + `@theme`） | 4.2.2 |
| 组件 | shadcn 风格（`radix-mira`）+ Radix + lucide-react | 按需生成 |
| 状态 | **zustand**，只一个 store | 5.0.12 |
| Lint / Format | **oxlint** / **oxfmt** | 1.57 / 0.41 |
| 单测 / e2e | vitest / WebdriverIO + wdio-electron-service | 4.1.1 / 9 |

pnpm 的代价：交付物是源码、用户自行编译，需另装 pnpm（或用 corepack）。

**`pnpm-workspace.yaml` 必须带 `allowBuilds` 白名单**（pnpm 10 默认拒绝依赖的 postinstall）：至少 `electron: true`、`esbuild: true`。zcode 用同一机制（`pnpm-workspace.yaml:12-22`）。`onnxruntime-node` 的 `postinstall` 是**下载 CUDA 组件**（`node ./script/install`），Windows 只要 CPU EP，需显式跳过（`--onnxruntime-node-install=skip` 或 allowBuilds 不放行），否则白下几百 MB。

### Q4 渲染层与原型对齐 — 定：Tailwind 映射原型的 CSS 变量，不重画

旧仓的 `prototype-ui-shell.html` 是**成品 1:1 布局基准**，已定义好 `--bg/--surface/--border/--fg/--fg-2/--accent/--accent-soft/--danger/--warn/--c1..--c4/--radius/--shadow` 与 `[data-theme="dark"]` 覆盖。

做法：**保留这层原始变量原样，再加一层 `@theme inline` 映射**为 Tailwind 的 `bg-bg` / `text-fg` / `border-border`。三栏、发丝边框、圆角全用 class 直出，暗色切换仍走 `[data-theme]`。zcode 的 `packages/ui/src/styles.css:145` 就是同样的 var-from-var 写法（`--color-background: var(--color-neutral-50)`），技术路径一致。

**shadcn 组件按需生成，不搬 zcode 的 `packages/ui`**（那里有几百个组件：bots / share / billing / coding-plan / browser，全是我们没有的功能面）。只生成 `dialog`/`popover`/`tooltip`/`select`/`scroll-area`/`button`/`input`。

**zustand 一个 store 足够**：行流 + 选中会话 + 设置草稿 + 右栏标签。不做 slice 拆分。

### Q5 构建拓扑 — 定：双构建，永不交叉

| 侧 | 工具 | 关键配置 |
|---|---|---|
| renderer | Vite | `root: "src/renderer"`、`base: "./"`（生产走 `file://`，见 zcode `vite.config.ts:245` 注释） |
| main / preload / agent | tsup | `platform: "node"`、`format: "esm"`（main/agent）、preload 是 **CJS 单文件 `.cjs`** |

**三条硬护栏**（都是旧仓或 zcode 实测踩过的坑）：

1. **`removeNodeProtocol: false`**（tsup）。zcode 注释原文：「`node:sqlite` 只有带前缀的内置入口；tsup 去掉 `node:` 会错误加载第三方 sqlite 包」（`tsup.config.ts:258-259`）；旧仓独立记到同一坑（`research/persistence-audit.md:203`）。配一个**产物断言**：构建后搜 `from "sqlite"` 必须为空。
2. **preload 必须是 CJS 单文件**。沙箱 preload 不支持 ESM import（Electron 官方 ESM 文档「Sandboxed preload scripts can't use ESM imports」）；zcode 正是 `format: "cjs"` + `outExtension: () => ({ js: ".cjs" })` + `external: ["electron"]`（`tsup.config.ts:306-315`）。
3. **renderer 侧的 Vite 不碰 Node 内建模块**。这就是「Vite 会把 `node:sqlite` externalize for browser 而报错」的解法——main 侧根本不经过 Vite。

### Q6 preload 暴露面 — 定：四件，且渲染层永远拿不到路径

| preload 暴露 | 用途 | 为什么必须在 main |
|---|---|---|
| `pickImage()` | `dialog.showOpenDialog` → 返回 `{bytes, mime}` | dialog 只能主进程调 |
| `onServicePort(cb)` | 接收 MessagePort（`ipcRenderer.on` + `window.postMessage(..., [port])` 转移） | 端口转移只能走这条（zcode 注释：「MessagePort 不能通过 contextBridge 传递」，`preload/index.ts:972-976`） |
| `revealUserData()` | `shell.openPath(app.getPath('userData'))` | 崩溃排查入口 |
| `appMeta` | 版本 / 平台 / 数据目录**显示用字符串** | 静态注入，只读 |

**不变量：渲染层永远拿不到文件系统路径。** 一切文件能力留在 main。

**留的缝（不进 v1）**：图片拖拽入库需要 `webUtils.getPathForFile(file)`（`File.path` 已移除，zcode 用这个，`preload/index.ts:343`）。拖拽是否进 v1 归 25 票；preload 只留位置，不实现。

zcode 的 preload 是 **≈100 个键 / 149 次 IPC 调用**（`preload/index.ts`）——WSL / Docker / SSH / 内置浏览器 / CUA / 分享 / 计费 / 遥测 / 窗口 chrome / 托盘 / 快捷键。**我们不照抄**，那全是它功能面的镜像。

### Q7 图像寻址 — 定：`agri-asset://<sha256>`

`protocol.registerSchemesAsPrivileged([{ scheme: "agri-asset", privileges: { standard: true, secure: true, stream: true } }])`，然后 `<img src="agri-asset://<sha256>">`。

- **URL 里没有路径**，只有内容哈希 ⇒ zcode 记录的那类漏洞（「旧协议直接信任 renderer URL 中的绝对 path，导致任何 renderer 脚本都能读取任意文件」，`localMediaPreviewProtocol.ts:47-49`）在我们这里**不存在**。
- **Range / MIME 交给原生 file loader**。zcode 注释：「手写 Range 会被媒体栈判为不可播放」（`:158-159`），用 `registerFileProtocol` 让它处理。
- 内容寻址与旧仓票 08 的资产表一致（sha256 主键、天然去重），不新增概念。

### Q8 安全基线

| 项 | 值 | 依据 |
|---|---|---|
| `contextIsolation` | **true** | zcode 同值；contextBridge 的前提 |
| `nodeIntegration` | **false** | 同上 |
| `sandbox` | **默认（true）**，不调 `app.enableSandbox()` | Electron 20 起渲染进程默认沙箱；zcode 也没全局开 |
| `webviewTag` | **false**（默认，不设） | zcode 设 `true` 是为内置浏览器，我们没有 |
| **CSP** | `default-src 'self'; script-src 'self'; img-src 'self' agri-asset: data:; style-src 'self' 'unsafe-inline'; connect-src 'none'` | **zcode 的 renderer HTML 没有 CSP**（`renderer/index.html` 无该 meta）——这是我们与它的唯一安全差异 |

**`connect-src 'none'` 是关键**：渲染层不该自己发网络请求，一切走 MessagePort RPC。而我们的渲染层要渲染**模型输出的 markdown**——唯一的外来内容入口，必须假设它可能带恶意 HTML（渲染器禁 raw HTML、禁 `javascript:`）。

### Q9 能力核实与 Windows 限制

| 项 | 结论 |
|---|---|
| `node:sqlite` | Electron 44 = Node 24.22.3 ⇒ **Stability 1.2（RC）**，FTS5 内建可用（旧仓在 Node 24 实测 `CREATE VIRTUAL TABLE ... USING fts5` 成功）。**不需要 better-sqlite3，不需要 rebuild**。精确版本要求 **≥35.0.2**（35.0.0/35.0.1 需 flag），**避开 37.2.0**（回归：`No such binding: sqlite`，36.7.3 / 37.2.3 修复）。 |
| `onnxruntime-node` | `1.31.1` 的 `binary.napi_versions = [6]` ⇒ **N-API 模块，ABI 与 V8 解耦，不需要 `@electron/rebuild`**。旧仓「必须 `win_delay_load_hook` 否则装完就崩」的表述**过强**（`adr-audit.md` A4 已指出），降级为「实施期首次加载验证项」。npm 解包 293 MB（6 平台二进制）。 |
| `utilityProcess` | **能力够，但不是 agent 子进程的载体**（stdin 限制，见 Q2）。用于其他无 stdio 需求的子进程时可考虑。 |
| 文件系统 | `app.getPath('userData')` 全权，无需额外权限。 |

**Windows 具体处置**：

| 风险 | 处置 |
|---|---|
| 中文用户名（`C:\Users\张三\AppData\Roaming\...`） | Node/Electron 走 UTF-16 API，不阻塞。**但 ORT 的路径可能用 `std::string`** ⇒ 模型用 `Buffer` 加载（`InferenceSession.create(Uint8Array)`），不传路径 |
| 产品名进路径 | `productName` 用 ASCII（`agri-workbench`），中文只在窗口标题与界面 |
| MAX_PATH 260 | 资源在 userData 下、按 sha256 前两位分层；不镜像用户目录名；不用 `\\?\` 前缀 |
| OneDrive 同步 | userData 在 `AppData\Roaming`，不在 Known Folder Move 范围；文档提示「不要手动搬到同步盘」 |
| 文件锁 | 资源 GC 容忍 `EBUSY`（跳过，下次再删），不因删不掉报错 |
| GPU / ANGLE | 渲染层无 WebGL，ORT 只 CPU EP ⇒ **不加任何 GPU 开关**，用 Chromium 默认；仅在观察到 GPU 进程崩溃时再考虑 `--disable-gpu` |
| 控制台编码 | 日志写 UTF-8 文件，不依赖控制台代码页 |
| 安装器 / 便携模式 | **不提供**（ADR-0011）。README 只写到「装 pnpm → `pnpm install` → `pnpm dev`」 |

**给自行打包者的注记**（不实现，只写进文档）：`onnxruntime-node` 必须解包（`asar: false` 或 `asarUnpack`）；`node:sqlite` 不能被 Vite 改写（双构建 + 静态 import 已覆盖）。

### 下游输入

| 约束 | 落到哪张票 |
|---|---|
| `utilityProcess` 不能 pipe stdin ⇒ agent 必须 `spawn` | 03（进程拓扑） |
| spawn 参数形态：`process.execPath` + `ELECTRON_RUN_AS_NODE=1` + `stdio: ["pipe","pipe","pipe"]` | 03 |
| preload 四件 + 路径不变量 | 04（边界协议）、25（UI 收口） |
| `agri-asset://<sha256>` 协议 | 05（资产寻址）、25 |
| CSP 与 markdown 渲染禁令 | 25 |
| 双构建 + `removeNodeProtocol` 断言 | 10（测试策略）、13（底座定稿） |
| pnpm allowBuilds 白名单（含 ORT 跳过 CUDA 下载） | 13 |

### 与 zcode 的技术栈对照（一句话）

除三处**功能面裁剪**（preload 从 ≈100 键降到 4 键、去 `webviewTag` 与内置浏览器、加 CSP）与一处**寻址方式**（`agri-asset://<sha256>` 取代路径授权注册表），其余全部同形：Electron 44 / React 19 / Vite 8 / Tailwind 4 / zustand 5 / tsup / pnpm / TS 6 / oxlint+oxfmt / vitest。
