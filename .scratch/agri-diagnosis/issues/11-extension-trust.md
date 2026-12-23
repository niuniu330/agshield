Type: grilling
Status: resolved
Blocked by: 09

## Question

定扩展面与信任级别：

- skill：目录形态、加载时机、系统提示词里放什么（只放 name/description/path 还是全文）、命中后才读全文的触发由谁判定。
- MCP：接哪几类传输（stdio / HTTP）、工具与资源怎么并入注册表、用户怎么配置、连不上时怎么办。
- 代码级扩展：开不开。开了就等于第三方代码与宿主同权限（可读凭据与会话），与「第三方内容后果自担」的边界是否相容。
- 第三方扩展的安装与来源校验：签名、哈希、还是只提示风险。
- 扩展能否改系统提示词、能否增删工具、能否拦截工具调用。

结论直接约束票 21（技能包与市场）与票 22（传感器 MCP）。

参考：pi 的 `packages/coding-agent/docs/skills.md`、`mcp.md`、`extensions.md`、`security.md`。

## Answer

**定案 ADR：docs/adr/0025.md**（本仓）

skill=低信任（纯声明式，注入 name/description/location+正文）；MCP=中信任（stdio+HTTP 两传输、静态 header 认证、McpAuth 缝、direct/hidden）；代码级扩展=不要。安装=本地目录/git/静态清单，无签名只提示风险；scripts/ 忽略并警告；第三方包 schema 收窄 libraries=[user-archive]（结构性）；不能改提示词正文与领域工具面。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
