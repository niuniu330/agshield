Type: grilling
Status: resolved
Blocked by: 06

## Question

定模型接入与端点配置：

- 注册表形态：内置几个 provider、字段是什么、用户怎么加自定义端点。
- 凭据：存哪（加密与否）、界面怎么显示、日志怎么脱敏。
- 能力探测：是否支持工具调用、图像输入、推理档位；探测失败时怎么办。
- 请求适配：OpenAI Chat Completions 兼容作为唯一适配面，还是多适配。
- 失败与重试：超时、429、上下文超限、流中断，各自的重试与提示。
- 多模态输入的格式：图像以什么编码与尺寸传入。

参考：pi 的 `packages/ai/src/types.ts`（Model/Provider 形状）、`packages/ai/src/api/openai-completions.ts`、`packages/ai/src/providers/*.models.ts`（43 个模型清单的字段）。

## Answer

**定案 ADR：docs/adr/0023/0004.md**（本仓）

单 provider 纯配置（baseUrl/apiKey/model/contextWindow/maxOutputTokens/temperature）+ 自实现 OpenAI Chat Completions 流式适配器（零 SDK）；凭据明文 settings.json；能力只提示不判定；失败映射 401/429/超时/上下文超限（中文化）；SSE 空闲 120s；stream_options 不兼容自动摘除重试；图像=data URI 1568px JPEG（重编码剥离 EXIF/GPS），工具结果图像降级为跟随 user 消息。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
