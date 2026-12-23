# 循环、上下文装配与模型接入（票 06 / 07 / 08）

## 循环（票 06）

**模型驱动 `while (有工具调用)` 循环 + pi 语义子集**：steering（工具批后注入用户插话）、follow-up（agent 停下时取）、`beforeToolCall` / `afterToolCall` 钩子、并行工具批（结果按发起顺序回灌）、abort（每个工具结果收「操作已取消」）。不采用显式阶段状态机——领域诊断要"软引导但允许跳步"（旧仓票 10），软引导归提示词，不归控制流。新增两条：**maxTurns 封顶**（默认 32，OpenAI Agents SDK 语义：触顶后工具调用不执行、逐个回错误结果、run 以 maxTurns 结束）与**不收敛兜底**（maxTurns 即兜底；不另设连续失败计数）。钩子全集对照 pi 裁剪：`convertToLlm` / `transformContext`（只留缝不实现，票 01）/ `getSteeringMessages` / `getFollowUpMessages` / `beforeToolCall` / `afterToolCall`；弃 `finishTurn` / `prepareRequest` / `prepareNextTurn`（无压缩、无动态换模型的场景）。一次 run 的边界 = 用户 prompt 到 agent_end；多次工具调用在同一 run 内（模型驱动）。

**不做上下文压缩**（票 01 收紧）：溢出走 **usage 闸门**——读响应真实 `usage.prompt_tokens`（落 model_usage 表），>80% 上下文窗口 UI 提示新开会话；`context_length_exceeded` 错误翻译成人话。明确不要：图像降级、摘要压缩、发送前估算。

## 上下文装配（票 07 / 票 41）

> **2026-12-22 修订**：删除检测器说明段与会诊/12316；身份改为「多源信息整合者 + 官方红线校验者」；系统提示词承载**通用诊断流程（信息收集 → 排除非病害 → 鉴别 → 防治决策 → 时序 → 拒答）+ 全局硬规则**；联网为动态/当地/长尾/突发信息**主渠道**；非官方来源（联网、本地资料、长期记忆）用药前必须核对现行名录；诊断卡与防治决策分块。

系统提示词**分段定序**：① 身份（多源信息整合者 + 官方红线校验者，不是开方者）② 通用诊断流程与全局硬规则（检索优先/联网主渠道/出处强制/名录核对通则含本地资料/排除非病害/拒答不转介/卡与防治分块，**优先级最高压过 skill**）③ 工作区与农时（日期粒度到天每会话注入 + 省份/地址，票 39）④ 作物方法论（SKILL.md 全文 + references，只放作物差异）⑤ 设备字段含义 ⑥ 长期记忆（name+brief+日期+id，ADR-0021）⑦ 出处格式。**冲突优先级**：系统提示词 > skill 包 > 联网/本地资料/记忆。**常驻/按需**：①②③⑥⑦常驻；④单作物单包全文常驻（无文件工具，正文无法按需取回——渐进披露机制保留在数据模型，v1 简化为全文常驻，已记录为对 pi 的偏离）；⑤⑥按存在性开关。**无 token 硬截断**；工具声明按 skill 收窄 `library` 枚举（ADR-0006）。提示词变更不落库（会话级恒定，与行表真相源自洽——票 05）。

## 模型接入（票 08）

单 provider 注册表重写为**纯配置解析 + 自实现流式适配器**（`packages/harness/src/llm.ts`，零 SDK 依赖）：字段 `baseUrl/apiKey/model/contextWindow/maxOutputTokens/temperature`。凭据明文存 settings.json（ADR-0004）。能力探测：**只提示不判定**（UI 引导多模态）。失败映射：401/429/超时给出明确中文报错；`context_length_exceeded` 识别并翻译；SSE 空闲超时 120s；不支持 `stream_options` 的端点自动摘除重试一次。多模态输入 = data URI `image_url`（1568px JPEG base64，重编码剥离 EXIF/GPS）；工具结果里的图像（摄像头帧）降级为跟随的 user 消息（Chat Completions 的 tool 消息只收文本）。
