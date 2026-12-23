# 农业诊断工作台（agri-workbench）

作物病虫害智能诊断与防治决策的 **Windows 桌面应用**（开源毕设级项目）。统一对话式界面：用户拍叶 / 传图 / 描述症状，agent 结合**本地知识库检索、联网检索、多专家会诊**给出诊断与防治建议——每条建议**强制标注出处**，超范围拒答并转 12316。

> **交付物是源码**：不做打包 / 签名 / 自更新（ADR-0011）。用户自行安装依赖并运行。

## 运行

前置条件：

1. **Node.js ≥ 24**（只用构建；应用运行时用 Electron 内置的 Node 24.22.3）
2. **pnpm ≥ 10**（`npm i -g pnpm` 或 corepack）

```bash
pnpm install        # 依赖全部装在本仓 node_modules（首次会下载 Electron 与 onnxruntime，约 400MB）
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

首次启动后需要：**设置 → 模型设置** 填一个 OpenAI Chat Completions 兼容端点（图像诊断需要多模态模型）——应用会引导。检测器权重已随仓附带（`assets/detectors/best.onnx`，首次启动自动注册；也可在设置页导入自己的 ONNX 或按给的地址自行下载）。

## 架构速览

```
渲染进程(React) ──MessagePort──▶ 主进程（agri.db(sqlite) · MCP 连接 · YOLO worker · 资产）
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
| `packages/domain` | 跨进程契约：协议 zod schema、8 种会话行 + 行投影、工具契约、系统提示词装配、会诊编排 |
| `apps/desktop/src/main` | sqlite（七表+FTS）、内容寻址资产、YOLO 滑窗推理（worker_thread）、MCP 宿主、AgentHost（崩溃退避）、命令处理器 |
| `apps/desktop/src/agent` | agent 子进程入口：会话运行时、桥方法、投影 |
| `apps/desktop/src/renderer` | 三栏 UI（会话/对话/工作台）、8 种行渲染、设置、工作区、记忆管理 |
| `assets/` | 官方知识库种子（28 实体卡 / 禁限用名录 80 条 / 机理分组）、水稻技能包、虚拟 MCP、静态市场清单、检测器权重 |

## 决策与文档

- **ADR**：`docs/adr/`（0027 条，0001-0021 收编自研究仓，0022-0027 为实施定案）
- **术语**：`GLOSSARY.md`
- **设计底稿**：`docs/research/agent-harness-design.md`（harness 七件事解剖 + 决策 DAG）
- **票据现场**：`.scratch/agri-diagnosis/issues/`（27 张，全部 resolved，各票 Answer 指向 ADR）
- **已知缺口**：`docs/known-gaps.md`（检测器域闸判据、GB/T 8321 解析、评测运行器等 10 项）

## 数据出口（隐私承诺，逐项可核对）

1. **会话内容 + 图像 + 检索到的资料片段** → 你配置的模型端点（推理必需；图像发送前重编码剥离 EXIF/GPS）
2. **联网搜索查询词** → 默认免 key 公共出口（degoog 优先、Exa 兜底）——可在设置关闭或改为自建实例
3. **其余一律不出本机**：零遥测、零统计、零崩溃上报；官方知识库 v1 为进程内替身

## 免责

诊断结论由模型生成，仅供参考。用药请以农药标签登记与当地植保部门指导为准；超出知识范围时请咨询 **12316** 三农服务热线。

## 许可

- 本仓代码：开源毕设交付，MIT
- 语义参照：pi（MIT, © 2025 Mario Zechner）——见 `packages/harness/PROVENANCE.md`
- 检测器权重：YOLO-DP（AGPL-3.0，训练数据无许可声明；登记见 `assets/packs/rice/detector.json`）
- 知识内容：依据官方公开文本**自行整理**（数值表可分发，标准原文不入仓——ADR-0019）
