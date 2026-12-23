# harness 底座：vendor pi 源码子集，不用 npm 依赖

我们以 pi 的源码子集作为 agent 运行时底座，**直接拷贝源码进 `packages/harness/`**（vendor，附溯源），而不是把它作为 npm 依赖引入。原因：本项目只需 `pi-ai` 的 **OpenAI Chat Completions 一条路径**，而 pi 的 `Models` 类带着整套多 provider 适配（`providers/` 约 43 个 `*.models.ts`、`api/` 44 个适配器文件、4 个厂商 SDK）；作为依赖引入就得连这些一起背上，或在外部打补丁。拷贝进来后，`models.ts` 被改写为**本地单 provider 注册表**，其余部分（agent 循环、pi-schema、pi-mcp、`ai/api/openai-completions` 闭包）原样复用。代价是上游更新要手工比对，我们**不做自动同步**（见下）。

## Considered Options

- **npm 依赖**：升级省事，但砍不掉整套多 provider 资产，且 `Models` 类的单 provider 化必须靠外部 patch。
- **完整 fork**：改动自由，但把与 UI 无关的整份检出全盘接过来（`pi/` 实测 163 MB，其中 `.git` 占 113 MB；纯源码树约 51 MB），远超所需。
- **源码子集 vendor（选定）**：只接所需闭包（最小核心 37 文件约 1 万行），可自由改写；代价是上游同步要手工。

## Consequences

- `pi/` 保持只读参考，**永不修改**；`packages/harness/` 是我们的代码，附 `PROVENANCE.md` 记录每个文件的来源与版本。
- **不做上游自动同步**：锁版本，人工比对升级。
- 依赖面被压到极小（仅 3 个），与「无 shell、无权限系统」的极简取向一致。
