/**
 * 模型规格自动识别（main）：
 * 1. 先查供应商 OpenAI 兼容端点 GET /models（若返回了该模型的上下文/输出字段）；
 * 2. 端点未提供或无字段时，按内置常见模型表做正则匹配（优先 longest/exact）。
 */

export interface DetectedModelMeta {
  found: boolean;
  source?: "endpoint" | "builtin";
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  message?: string;
}

interface BuiltinSpec {
  pattern: RegExp;
  contextWindow: number;
  maxOutputTokens: number;
}

/** 常见模型上下文窗口与最大输出参考表（按具体度从高到低匹配）。 */
const BUILTIN_SPECS: BuiltinSpec[] = [
  // DeepSeek
  { pattern: /deepseek[-_/]?r1/i, contextWindow: 131072, maxOutputTokens: 16384 },
  { pattern: /deepseek[-_/]?v3(\.\d+)?/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /deepseek/i, contextWindow: 65536, maxOutputTokens: 8192 },
  // Qwen
  { pattern: /qwen[-_]?3([-_.a-z0-9]*)?/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /qwen[-_]?2\.5[-_]?vl/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /qwen[-_]?vl[-_]?(max|plus)/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /qwen[-_]?(max|plus|turbo)/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /qwen[-_]?long/i, contextWindow: 1000000, maxOutputTokens: 8192 },
  { pattern: /qwen/i, contextWindow: 131072, maxOutputTokens: 8192 },
  // GLM / Zhipu
  { pattern: /glm[-_]?5(\.\d+)?/i, contextWindow: 200000, maxOutputTokens: 16384 },
  { pattern: /glm[-_]?4\.5/i, contextWindow: 131072, maxOutputTokens: 16384 },
  { pattern: /glm[-_]?4v/i, contextWindow: 131072, maxOutputTokens: 4096 },
  { pattern: /glm[-_]?4/i, contextWindow: 131072, maxOutputTokens: 8192 },
  // OpenAI
  { pattern: /gpt[-_]?5/i, contextWindow: 400000, maxOutputTokens: 32768 },
  { pattern: /gpt[-_]?4\.1/i, contextWindow: 1047576, maxOutputTokens: 32768 },
  { pattern: /gpt[-_]?4o/i, contextWindow: 128000, maxOutputTokens: 16384 },
  { pattern: /gpt[-_]?4[-_]?turbo/i, contextWindow: 128000, maxOutputTokens: 4096 },
  { pattern: /\bo3([-_]?mini)?/i, contextWindow: 200000, maxOutputTokens: 100000 },
  { pattern: /\bo4[-_]?mini/i, contextWindow: 200000, maxOutputTokens: 100000 },
  { pattern: /\bo1([-_]?mini)?/i, contextWindow: 128000, maxOutputTokens: 32768 },
  // Anthropic Claude
  { pattern: /claude[-_]?(opus|sonnet|haiku)?[-_]?4/i, contextWindow: 200000, maxOutputTokens: 64000 },
  { pattern: /claude[-_]?3[.-]7/i, contextWindow: 200000, maxOutputTokens: 64000 },
  { pattern: /claude[-_]?3[.-]5/i, contextWindow: 200000, maxOutputTokens: 8192 },
  { pattern: /claude/i, contextWindow: 200000, maxOutputTokens: 8192 },
  // Google Gemini
  { pattern: /gemini[-_]?2\.5/i, contextWindow: 1048576, maxOutputTokens: 65536 },
  { pattern: /gemini[-_]?2\.0/i, contextWindow: 1048576, maxOutputTokens: 8192 },
  { pattern: /gemini[-_]?1\.5/i, contextWindow: 1048576, maxOutputTokens: 8192 },
  { pattern: /gemini/i, contextWindow: 1048576, maxOutputTokens: 8192 },
  // Kimi / Moonshot
  { pattern: /kimi[-_]?k2/i, contextWindow: 131072, maxOutputTokens: 16384 },
  { pattern: /moonshot[-_]?v1[-_]?128k/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /moonshot[-_]?v1[-_]?32k/i, contextWindow: 32768, maxOutputTokens: 8192 },
  { pattern: /moonshot|kimi/i, contextWindow: 131072, maxOutputTokens: 8192 },
  // MiniMax / Doubao / Baichuan / Yi / Llama / Mistral / Grok
  { pattern: /minimax/i, contextWindow: 200000, maxOutputTokens: 16384 },
  { pattern: /doubao/i, contextWindow: 128000, maxOutputTokens: 16384 },
  { pattern: /grok[-_]?3/i, contextWindow: 131072, maxOutputTokens: 16384 },
  { pattern: /grok/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /llama[-_]?4/i, contextWindow: 1048576, maxOutputTokens: 16384 },
  { pattern: /llama[-_]?3(\.\d)?/i, contextWindow: 131072, maxOutputTokens: 8192 },
  { pattern: /mistral|pixtral/i, contextWindow: 128000, maxOutputTokens: 8192 },
];

function asPosInt(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v);
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return undefined;
}

function extractFromRecord(rec: Record<string, unknown>): { name?: string; contextWindow?: number; maxOutputTokens?: number } {
  const top = rec.top_provider && typeof rec.top_provider === "object" && !Array.isArray(rec.top_provider) ? (rec.top_provider as Record<string, unknown>) : undefined;
  const limit = rec.limit && typeof rec.limit === "object" && !Array.isArray(rec.limit) ? (rec.limit as Record<string, unknown>) : undefined;
  const ctx =
    asPosInt(rec["context_length"]) ??
    asPosInt(rec["context_window"]) ??
    asPosInt(rec["max_context_length"]) ??
    asPosInt(rec["max_input_tokens"]) ??
    asPosInt(rec["input_token_limit"]) ??
    asPosInt(top?.["context_length"]) ??
    asPosInt(limit?.["context"]);
  const out =
    asPosInt(rec["max_output_tokens"]) ??
    asPosInt(rec["max_completion_tokens"]) ??
    asPosInt(rec["max_tokens"]) ??
    asPosInt(rec["output_token_limit"]) ??
    asPosInt(top?.["max_completion_tokens"]) ??
    asPosInt(limit?.["output"]);
  const rawName = rec["name"] ?? rec["display_name"] ?? rec["displayName"];
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, 60) : undefined;
  return { name, contextWindow: ctx, maxOutputTokens: out };
}

/** 根据内置参考表匹配常见模型。 */
export function matchBuiltinModelMeta(modelId: string): DetectedModelMeta {
  const clean = modelId.trim();
  if (!clean) return { found: false };
  const hit = BUILTIN_SPECS.find((s) => s.pattern.test(clean));
  if (!hit) return { found: false };
  return {
    found: true,
    source: "builtin",
    contextWindow: hit.contextWindow,
    maxOutputTokens: hit.maxOutputTokens,
  };
}

/**
 * 识别单个模型的显示名 / 上下文窗口 / 最大输出。
 * 优先请求供应商 `/models` 元数据；未命中或缺失字段再用内置表补齐。
 */
export async function detectModelMeta(p: { baseUrl: string; apiKey: string; model: string }): Promise<DetectedModelMeta> {
  const modelId = p.model.trim();
  const baseUrl = p.baseUrl.trim().replace(/\/+$/, "");
  const builtin = matchBuiltinModelMeta(modelId);

  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    return builtin.found
      ? { ...builtin, message: "按内置模型表识别（未填写 Base URL）" }
      : { found: false, message: "未填写 Base URL，且内置模型表未匹配到该模型" };
  }

  let endpointHit: { name?: string; contextWindow?: number; maxOutputTokens?: number } | undefined;
  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: "GET",
      headers: p.apiKey.trim() ? { authorization: `Bearer ${p.apiKey.trim()}` } : undefined,
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const rawJson: unknown = await res.json();
      const json = rawJson && typeof rawJson === "object" && !Array.isArray(rawJson) ? (rawJson as Record<string, unknown>) : undefined;
      const data = Array.isArray(json?.data) ? (json.data as unknown[]) : [];
      const targetLower = modelId.toLowerCase();
      const matched = data.find((item): item is Record<string, unknown> => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const id = typeof (item as Record<string, unknown>).id === "string" ? ((item as Record<string, unknown>).id as string).trim().toLowerCase() : "";
        return id === targetLower;
      });
      if (matched) endpointHit = extractFromRecord(matched);
    }
  } catch {
    // 端点不支持 /models 或网络不可达时静默回退到内置表
  }

  const contextWindow = endpointHit?.contextWindow ?? builtin.contextWindow;
  const maxOutputTokens = endpointHit?.maxOutputTokens ?? builtin.maxOutputTokens;
  const name = endpointHit?.name;

  if (contextWindow || maxOutputTokens || name) {
    const source = endpointHit?.contextWindow || endpointHit?.maxOutputTokens ? "endpoint" : "builtin";
    return {
      found: true,
      source,
      ...(name ? { name } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      message: source === "endpoint" ? "已从供应商 /models 接口识别" : "供应商未返回规格，已按内置模型表识别",
    };
  }

  return { found: false, message: "未能自动识别该模型规格，请手动填写" };
}
