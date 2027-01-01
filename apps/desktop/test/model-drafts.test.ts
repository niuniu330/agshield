import fc from "fast-check";
import { expect, it } from "vitest";
import { providerConfigSchema, resolveModelConfig, validateModelEntry, type ModelSettings } from "@agri/domain";
import { draftFromProvider, mergeProviderDraft } from "../src/renderer/model/model-drafts.js";

it("3653ab6 · e4633e5 · 957b793 · 供应商草稿仅修改本条连接字段，保留最新模型列表，端点变化使测试状态失效", () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), fc.boolean(), fc.boolean(), fc.boolean(), (id, model, changeUrl, changeKey, enabled) => {
    const initial = providerConfigSchema.parse({ id, name: "名称", baseUrl: "https://old.example", apiKey: "demo", status: "ok" });
    const other = { ...initial, id: id + "2" };
    const draft = { ...draftFromProvider(initial), name: " ", baseUrl: changeUrl ? "https://new.example" : initial.baseUrl, apiKey: changeKey ? "changed" : " demo " };
    const entry = { id: model, contextWindow: 8192, maxOutputTokens: 2048 };
    const latest = { ...initial, enabled, models: [entry] };
    const merged = mergeProviderDraft(latest, draft);
    expect(mergeProviderDraft(other, draft)).toBe(other);
    expect(merged).toEqual({ ...latest, baseUrl: draft.baseUrl, apiKey: draft.apiKey.trim(), status: changeUrl || changeKey ? "untested" : "ok" });
    expect(mergeProviderDraft(merged, draft)).toEqual(merged);
    expect(validateModelEntry({ ...entry, id: " " + model }, merged.models, null)).toBeTruthy();
    expect(validateModelEntry(entry, merged.models, 0)).toBeNull();
    const selection: ModelSettings = { providers: [other, merged], activeProviderId: id, activeModelId: model, think: "high" };
    const config = resolveModelConfig({ model: selection });
    if (enabled) expect(config).toMatchObject({ model, baseUrl: merged.baseUrl, apiKey: merged.apiKey, think: "high" });
    else expect(config).toBeNull();
  }));
});
