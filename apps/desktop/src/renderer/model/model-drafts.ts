/**
 * 模型供应商草稿（纯 TS，无 React）：编辑中草稿 → 持久化 ProviderConfig 的合并规则。
 * 只有 baseUrl / apiKey 真正变化才把 status 退回 untested；name 留空保留旧名。
 */
import type { ProviderConfig } from "@agri/domain";

export type ProviderDraft = Pick<ProviderConfig, "id" | "name" | "baseUrl" | "apiKey">;

export function draftFromProvider(p: ProviderConfig): ProviderDraft {
  return { id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey };
}

export function mergeProviderDraft(p: ProviderConfig, edit: ProviderDraft): ProviderConfig {
  if (p.id !== edit.id) return p;
  const baseUrl = edit.baseUrl.trim();
  const apiKey = edit.apiKey.trim();
  const status = p.baseUrl === baseUrl && p.apiKey === apiKey ? p.status : "untested";
  return { ...p, name: edit.name.trim() || p.name, baseUrl, apiKey, status };
}
