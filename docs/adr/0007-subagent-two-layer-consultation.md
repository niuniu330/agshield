# 子代理：双层结构，会诊语义收在上层

**底层照搬 zcode 的"子代理 = Agent 工具调用 + 独立子会话 + `childSessionId` 行下钻"骨架**，**agent-core 循环零改动**；农业语义（会诊编排 reducer）收在**上层**，以 `consult_experts` 工具暴露。v1 只做**多专家会诊**：三位专家（病理 / 昆虫 / 栽培营养，作物技能包可定义或覆盖同名专家）。**完全隔离 + UI 只读下钻**（下钻不回流，专家彼此不可见）；汇总走**自由推理**（非投票），意见分三态（一致 / 部分到席 / 分歧），**分歧时追问后仅分歧专家进入二轮**（且看不到一轮结论）。

## Considered Options

- **在 agent-core 里改循环支持子代理**：灵活，但要动 vendored 的核心循环（我们承诺不改）。
- **双层结构（选定）**：核心循环零改动，领域语义在自己的 reducer 里；代价是多一层编排代码。
- **单一 agent 扮演多专家**：零机制，但"独立判断"的价值前提（互不可见、独立上下文）消失。

## Consequences

- 新增 `consultation` 行类型（会话行共 **8 种**：userInput / assistantText / reasoning / toolCall / diagnosis / imageAsset / sensorSnapshot / consultation）。
- **成本门控**：低置信时先建议、用户确认后才发起会诊；**全专家共用同一模型**（v1 不做按专家选模型）。
- 会诊单（brief）字段：`focus` + `materials`（原图引用 / 用户描述 / 传感器读数）+ `yoloHints`（检测结果，**只进会诊不进 UI**）+ `source`。
- 子代理的完整行流按 `childSessionId` 订阅，**不内嵌进父会话**。
