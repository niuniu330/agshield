# 模型接入：单 provider 重写、凭据明文、不做自建代理

模型接入只保留 **OpenAI Chat Completions 一条路径**——把 pi 的 `Models` 类**重写为约 100 行的本地单 provider 注册表**，弃 pi 的多 provider 适配层（`providers/` 约 43 个 `*.models.ts`、`api/` 44 个适配器文件）与四家 SDK。配置字段仅 `baseUrl` / `apiKey` / `model` / 上下文窗口 / 最大输出 token。**凭据明文存**在本地配置里，**不做加密**：应用没有中间人，加密只增加"密钥从哪来"的问题，不改变威胁模型（能读配置文件的攻击者同样能读解密密钥）。**不做自建代理分发**（pi `proxy.ts` 那种"官方托管模型"模式）。

## Considered Options

- **保留 pi 的 `Models` 多 provider 注册表**：白拿兼容性，但要背几十个适配器与 4 个 SDK。
- **单 provider 重写（选定）**：代码量降到 ~100 行，依赖面缩到 `openai` + `partial-json` + `cross-spawn`。
- **自建代理**：只有推出"官方托管模型"付费模式才需要，v1 不做。

## Consequences

- **保留 `detectCompat`**（在 vendored 文件内，白拿）：兼容性探测仍可用。
- 多模态能力**只提示不判定**——UI 提示"图像诊断需要多模态模型"，不检测模型是否支持。
- 用户自行配置任意兼容端点，因此**不能假设任何特定 provider 的行为**。
