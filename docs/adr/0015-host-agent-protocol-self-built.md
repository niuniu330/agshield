# 宿主↔agent 协议自建：否决 pi 的 rpc 模式，借鉴其命令集

宿主与 agent 之间**自建一套精简协议**，不用 pi 现成的 `--mode rpc`。**否决理由**（research 实测）：pi rpc 是**单会话 LF-JSONL**，**无 schema、无版本、无订阅、无恢复、无进程复用**——作为桌面宿主协议过薄（我们要多会话、要崩溃恢复、要类型安全）。**借鉴两处**：① 命令面从 pi 的 `rpc-types.ts` **32 个命令裁剪**（prompt / steer / follow_up / abort / get_state / set_model / compact…）；② **版本握手 + 全 zod schema**（两端共用类型）。通道形状参考 pi `env/docs/protocol.md` 的 framed stdio。

**三层通道**：

| 段 | 形态 |
|---|---|
| 渲染 ↔ 主 | **Channel RPC over MessagePort**（Promise / Event / Cancel + 流控帧） |
| 主 ↔ agent 子进程 | **NDJSON LF 分帧 + zod 校验** |
| agent ↔ LLM | HTTPS（vendored `openai-completions`） |

## Considered Options

- **直接用 pi `--mode rpc`**：零成本，但单会话、无 schema/版本/订阅/恢复，桌面宿主需要的东西全缺。
- **照抄 zcode v4 协议**：功能最全，但其 `deliveryProfile` 双档与断线重放是为**多端远控**设计的，单机桌面用不上，复杂度白付。
- **自建精简协议（选定）**：借 pi 的命令集设计与版本握手思路，只做单机桌面所需的部分。

## Consequences

- 协议是**跨进程契约**，一旦实现就难反悔——两端必须同版本演进，故有**版本握手**。
- 全 zod schema 意味着**两端共用类型定义**，改协议要同时改两侧。
- 命令面**刻意裁剪**（不是 pi 的全集），新增命令要走同一套 schema 与握手流程。
