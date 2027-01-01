import { afterEach, describe, expect, it, vi } from "vitest";
import { detectModelMeta, matchBuiltinModelMeta } from "./model-meta.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("model-meta 自动识别", () => {
  it("内置表可识别常见模型规格", () => {
    expect(matchBuiltinModelMeta("autoclaw-cn/zai_glm-5.3-flash")).toMatchObject({
      found: true,
      source: "builtin",
      contextWindow: 200000,
      maxOutputTokens: 16384,
    });
    expect(matchBuiltinModelMeta("qwen-vl-max")).toMatchObject({
      found: true,
      source: "builtin",
      contextWindow: 131072,
      maxOutputTokens: 8192,
    });
    expect(matchBuiltinModelMeta("my-private-model-xyz")).toEqual({ found: false });
  });

  it("优先使用供应商 /models 返回的元数据，缺失字段用内置表补齐", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "autoclaw-cn/zai_glm-5.3-flash", name: "GLM 5.3 Flash", context_length: 512000, max_completion_tokens: 8192 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const res = await detectModelMeta({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "autoclaw-cn/zai_glm-5.3-flash",
    });
    expect(res).toMatchObject({
      found: true,
      source: "endpoint",
      name: "GLM 5.3 Flash",
      contextWindow: 512000,
      maxOutputTokens: 8192,
    });
  });

  it("供应商接口失败时回退到内置表", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    const res = await detectModelMeta({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "deepseek-r1",
    });
    expect(res).toMatchObject({
      found: true,
      source: "builtin",
      contextWindow: 131072,
      maxOutputTokens: 16384,
    });
  });

  it("未填 Base URL 时直接走内置表", async () => {
    const res = await detectModelMeta({ baseUrl: "", apiKey: "", model: "gpt-4o" });
    expect(res).toMatchObject({
      found: true,
      source: "builtin",
      contextWindow: 128000,
      maxOutputTokens: 16384,
    });
  });
});
