/**
 * 设置持久化（ADR-0004：凭据明文存本地配置，不做加密——无中间人，加密不改变威胁模型）。
 * 含旧版单供应商 model 结构 → 供应商列表的迁移（票 07 UI 定稿）。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { settingsSchema, type SettingsDoc } from "@agri/domain";

export const DEFAULT_SETTINGS: SettingsDoc = settingsSchema.parse({});

/** 旧版 model: ModelConfig 单对象 → providers[0]（只在检测到旧形状时执行一次）。 */
function migrateRawModel(raw: unknown): unknown {
  const obj = raw as { model?: Record<string, unknown> };
  const m = obj?.model;
  if (!m || typeof m !== "object" || Array.isArray(m) || "providers" in m) return raw;
  const baseUrl = typeof m["baseUrl"] === "string" ? m["baseUrl"] : "";
  const apiKey = typeof m["apiKey"] === "string" ? m["apiKey"] : "";
  const modelId = typeof m["model"] === "string" ? m["model"] : "";
  const provider = {
    id: "p_default",
    name: "默认供应商",
    baseUrl,
    apiKey,
    status: "untested",
    enabled: true,
    models: modelId
      ? [
          {
            id: modelId,
            contextWindow: typeof m["contextWindow"] === "number" ? m["contextWindow"] : 131072,
            maxOutputTokens: typeof m["maxOutputTokens"] === "number" ? m["maxOutputTokens"] : 8192,
            vision: false,
          },
        ]
      : [],
  };
  return {
    ...obj,
    model: {
      providers: [provider],
      activeProviderId: provider.models.length > 0 ? provider.id : undefined,
      activeModelId: modelId || undefined,
      think: "mid",
    },
  };
}

export function loadSettings(file: string): SettingsDoc {
  if (!existsSync(file)) return structuredClone(DEFAULT_SETTINGS);
  try {
    const raw = migrateRawModel(JSON.parse(readFileSync(file, "utf8")) as unknown);
    return settingsSchema.parse(raw);
  } catch {
    // 坏配置回默认（不覆盖文件，留给用户修）
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(file: string, doc: SettingsDoc): void {
  writeFileSync(file, JSON.stringify(doc, null, 2), "utf8");
}

/** 增量合并（键级整体替换，不深合并——协议语义与 zcode state.updated 一致）。 */
export function patchSettings(doc: SettingsDoc, patch: Record<string, unknown>): SettingsDoc {
  return settingsSchema.parse({
    ...doc,
    ...patch,
    model: { ...doc.model, ...((patch.model as object) ?? {}) },
    webSearch: { ...doc.webSearch, ...((patch.webSearch as object) ?? {}) },
  });
}
