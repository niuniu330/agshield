/**
 * 模型供应商设置面板（模型与检测 · 模型设置页）：供应商标签页 + 模型表格 + 模型草稿编辑。
 * 草稿合并与校验走纯函数（model-drafts / @agri/domain），本 module 只做状态编排与持久化。
 */
import React, { useEffect, useRef, useState } from "react";
import {
  cleanModelEntry,
  formatTokenCount,
  providerDisplayName,
  upsertModelEntry,
  validateModelEntry,
  type ModelEntry,
  type ProviderConfig,
} from "@agri/domain";
import { useStore } from "../store";
import { Edit, Plus, Trash } from "../components/icons";
import { Toggle } from "../components/settings-controls";
import { draftFromProvider, mergeProviderDraft, type ProviderDraft } from "./model-drafts";

export function ModelSettingsPanel(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const showToast = useStore((s) => s.showToast);
  const [selId, setSelId] = useState<string | null>(null);
  const [keyVis, setKeyVis] = useState<Record<string, boolean>>({});
  const [editingModel, setEditingModel] = useState<{ providerId: string; index: number; draft: ModelEntry } | null>(null);
  const [addingModel, setAddingModel] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  // 未显式选择时默认选中第一个供应商，避免进入页面时草稿为空看似在新建
  const effectiveSelId = selId ?? settings?.model.providers[0]?.id ?? null;
  const current = draft?.id === effectiveSelId ? draft : null;
  const pending = useRef<ProviderDraft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 切换选中供应商时同步草稿
  useEffect(() => {
    const st = useStore.getState();
    const cur = (st.settings?.model.providers ?? []).find((p) => p.id === effectiveSelId) ?? st.settings?.model.providers[0];
    setDraft(cur ? draftFromProvider(cur) : null);
    pending.current = null;
    clearTimeout(timer.current);
  }, [effectiveSelId]);

  // 只为真正编辑过的供应商写入；始终合并最新 providers，避免防抖回写覆盖刚添加的模型
  const flush = (): void => {
    clearTimeout(timer.current);
    const edit = pending.current;
    pending.current = null;
    if (!edit) return;
    const state = useStore.getState();
    const latest = state.settings?.model.providers;
    if (!latest?.some((p) => p.id === edit.id)) return;
    void state.saveSettings({ model: { providers: latest.map((p) => mergeProviderDraft(p, edit)) } });
  };
  useEffect(() => flush, [selId]);

  const editProvider = (patch: Partial<ProviderDraft>): void => {
    if (!sel) return;
    const base = draft?.id === sel.id ? draft : draftFromProvider(sel);
    const edit = { ...base, ...patch };
    setDraft(edit);
    pending.current = edit;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };

  const ms = settings?.model;
  const providers = ms?.providers ?? [];
  const sel = providers.find((p) => p.id === effectiveSelId) ?? providers[0];

  if (!settings || !ms) return null;

  const updateProviders = (next: ProviderConfig[]): Promise<boolean> => {
    flush();
    return saveSettings({ model: { providers: next } });
  };

  const patchProvider = (id: string, patch: Partial<ProviderConfig>): Promise<boolean> => {
    const latest = useStore.getState().settings?.model.providers ?? [];
    return updateProviders(latest.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const addProvider = async (): Promise<void> => {
    const id = `p_${Date.now().toString(36)}`;
    const ok = await updateProviders([...providers, { id, name: `供应商 ${providers.length + 1}`, baseUrl: "", apiKey: "", status: "untested", enabled: true, models: [] }]);
    if (ok) setSelId(id);
  };

  const removeProvider = async (id: string): Promise<void> => {
    if (!(await useStore.getState().askConfirm("删除该供应商及其模型列表？", { okText: "删除" }))) return;
    if (!(await updateProviders(providers.filter((p) => p.id !== id)))) return;
    if (ms.activeProviderId === id) await saveSettings({ model: { activeProviderId: undefined, activeModelId: undefined } });
    setSelId(null);
  };

  const saveModels = (providerId: string, models: ModelEntry[]): Promise<boolean> => patchProvider(providerId, { models });

  const submitModelDraft = async (nextDraft: ModelEntry, editIndex: number | null): Promise<boolean> => {
    if (!sel) return false;
    const invalid = validateModelEntry(nextDraft, sel.models, editIndex);
    if (invalid) {
      showToast(invalid);
      return false;
    }
    const clean = cleanModelEntry(nextDraft);
    const next = upsertModelEntry(sel.models, clean, editIndex);
    if (editIndex !== null) {
      const prevId = sel.models[editIndex]?.id;
      const ok = await saveModels(sel.id, next);
      if (ok && ms.activeProviderId === sel.id && ms.activeModelId === prevId && prevId !== clean.id) {
        await saveSettings({ model: { activeModelId: clean.id } });
      }
      if (ok) setEditingModel(null);
      return ok;
    }
    const ok = await saveModels(sel.id, next);
    if (ok) setAddingModel(null);
    return ok;
  };

  return (
    <div className="ms-page">
      <div className="ms-head">
        <h1>模型设置</h1>
        <p className="ms-sub">管理 OpenAI 兼容端点与可用模型；启用后的供应商会出现在聊天菜单中</p>
      </div>

      {providers.length > 0 ? (
        <div className="ms-tabs-row">
          <div className="ms-tabs" role="tablist" aria-label="模型供应商">
            {providers.map((p) => {
              const active = sel?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`ms-tab${active ? " on" : ""}${p.enabled ? "" : " off"}`}
                  onClick={() => {
                    setSelId(p.id);
                    setAddingModel(null);
                    setEditingModel(null);
                  }}
                >
                  <span className="ms-tab-name">{providerDisplayName(p)}</span>
                  <span className="ms-tab-cnt">{p.models.length}</span>
                </button>
              );
            })}
          </div>
          <button type="button" className="ms-new-prov" onClick={() => void addProvider()}>
            <Plus size={14} strokeWidth={2.2} />
            新建供应商
          </button>
        </div>
      ) : null}

      {sel ? (
        <div className="ms-stage" key={sel.id}>
          <div className="ms-prov-bar">
            <div className="ms-prov-id">
              <input
                className="ms-name-inp"
                value={current?.name ?? ""}
                maxLength={40}
                spellCheck={false}
                placeholder="供应商名称"
                aria-label="供应商名称"
                onChange={(e) => editProvider({ name: e.target.value })}
              />
            </div>
            <div className="ms-prov-acts">
              <label className="ms-switch-wrap">
                <span>{sel.enabled ? "已启用" : "已停用"}</span>
                <Toggle checked={sel.enabled} title={sel.enabled ? "停用供应商" : "启用供应商"} onChange={(v) => void patchProvider(sel.id, { enabled: v })} />
              </label>
              <button type="button" className="ms-icon-del" title="删除供应商" aria-label="删除供应商" onClick={() => void removeProvider(sel.id)}>
                <Trash size={15} />
              </button>
            </div>
          </div>

          <div className="ms-creds">
            <label className="ms-field">
              <span>Base URL</span>
              <input
                className="ms-inp mono"
                value={current?.baseUrl ?? ""}
                spellCheck={false}
                placeholder="https://api.example.com/v1"
                onChange={(e) => editProvider({ baseUrl: e.target.value })}
              />
            </label>
            <label className="ms-field">
              <span>API Key</span>
              <div className="ms-key-box">
                <input
                  className="ms-inp mono"
                  type={keyVis[sel.id] ? "text" : "password"}
                  value={current?.apiKey ?? ""}
                  spellCheck={false}
                  placeholder="sk-…"
                  onChange={(e) => editProvider({ apiKey: e.target.value })}
                />
                <button
                  type="button"
                  className="ms-inline-btn"
                  onClick={() => setKeyVis((v) => ({ ...v, [sel.id]: !v[sel.id] }))}
                >
                  {keyVis[sel.id] ? "隐藏" : "显示"}
                </button>
              </div>
            </label>
          </div>

          <div className="ms-sec">
            <div className="ms-sec-h">
              <div className="ms-sec-title">
                <b>可用模型</b>
                <span>{sel.models.length} 个</span>
              </div>
              <button
                type="button"
                className="ms-add-model"
                onClick={() => {
                  setAddingModel(sel.id);
                  setEditingModel(null);
                }}
              >
                <Plus size={14} strokeWidth={2.2} />
                添加模型
              </button>
            </div>

            {addingModel === sel.id && (
              <ModelDraft
                key="add"
                initial={{ id: "", name: "", contextWindow: 131072, maxOutputTokens: 8192 }}
                baseUrl={current?.baseUrl ?? sel.baseUrl}
                apiKey={current?.apiKey ?? sel.apiKey}
                onCancel={() => setAddingModel(null)}
                onSubmit={(nextDraft) => void submitModelDraft(nextDraft, null)}
              />
            )}

            <div className="ms-table">
              {sel.models.length > 0 ? (
                <>
                  <div className="ms-thead" aria-hidden="true">
                    <span>模型</span>
                    <span className="num-col">上下文</span>
                    <span className="num-col">最大输出</span>
                    <span className="act-col" />
                  </div>
                  {sel.models.map((m, mi) => {
                    const isEditing = editingModel?.providerId === sel.id && editingModel.index === mi;
                    if (isEditing) {
                      return (
                        <ModelDraft
                          key={`edit-${m.id}-${mi}`}
                          inline
                          initial={{ ...m, name: m.name ?? "" }}
                          baseUrl={current?.baseUrl ?? sel.baseUrl}
                          apiKey={current?.apiKey ?? sel.apiKey}
                          onCancel={() => setEditingModel(null)}
                          onSubmit={(nextDraft) => void submitModelDraft(nextDraft, mi)}
                        />
                      );
                    }
                    const displayName = m.name?.trim() || m.id;
                    const hasAlias = Boolean(m.name?.trim() && m.name.trim() !== m.id);
                    return (
                      <div className="ms-row" key={`${m.id}-${mi}`}>
                        <div className="ms-col-model">
                          <b>{displayName}</b>
                          <span className="ms-col-id">{hasAlias ? m.id : "未设置显示名称"}</span>
                        </div>
                        <span className="ms-col-num">
                          <b>{formatTokenCount(m.contextWindow)}</b>
                          <small>ctx</small>
                        </span>
                        <span className="ms-col-num">
                          <b>{formatTokenCount(m.maxOutputTokens)}</b>
                          <small>out</small>
                        </span>
                        <div className="ms-col-acts">
                          <button
                            type="button"
                            title="编辑"
                            aria-label={`编辑 ${displayName}`}
                            onClick={() => {
                              setEditingModel({ providerId: sel.id, index: mi, draft: { ...m, name: m.name ?? "" } });
                              setAddingModel(null);
                            }}
                          >
                            <Edit size={14} />
                          </button>
                          <button
                            type="button"
                            title="删除"
                            aria-label={`删除 ${displayName}`}
                            onClick={() => {
                              if (sel.models.length <= 1) {
                                showToast("至少保留一个模型");
                                return;
                              }
                              void saveModels(
                                sel.id,
                                sel.models.filter((_, i) => i !== mi),
                              );
                            }}
                          >
                            <Trash size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : (
                addingModel !== sel.id && (
                  <div className="ms-empty">
                    <span>还没有配置模型</span>
                    <button type="button" className="ms-add-model" onClick={() => setAddingModel(sel.id)}>
                      <Plus size={14} strokeWidth={2.2} />
                      添加第一个模型
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="ms-empty-page">
          <b>尚未添加任何模型供应商</b>
          <span>添加一个 OpenAI 兼容端点后即可开始对话与图像诊断</span>
          <button type="button" className="bp" onClick={() => void addProvider()}>
            <Plus size={14} strokeWidth={2.2} />
            添加供应商
          </button>
        </div>
      )}
    </div>
  );
}

function ModelDraft({
  initial,
  baseUrl,
  apiKey,
  inline,
  onSubmit,
  onCancel,
}: {
  initial: ModelEntry;
  baseUrl: string;
  apiKey: string;
  inline?: boolean;
  onSubmit: (m: ModelEntry) => void;
  onCancel: () => void;
}): React.ReactNode {
  const [draft, setDraft] = useState<ModelEntry>({ ...initial, name: initial.name ?? "" });
  const [detecting, setDetecting] = useState(false);
  const [detectHint, setDetectHint] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const reqSeq = useRef(0);

  const runDetect = async (rawId: string, silent = false): Promise<void> => {
    const modelId = rawId.trim();
    if (!modelId) {
      if (!silent) setDetectHint({ kind: "warn", text: "请先输入模型 ID" });
      return;
    }
    const seq = ++reqSeq.current;
    setDetecting(true);
    try {
      const r = await useStore.getState().detectModel({ baseUrl, apiKey, model: modelId });
      if (seq !== reqSeq.current) return;
      if (r.found) {
        setDraft((prev) => ({
          ...prev,
          name: prev.name?.trim() ? prev.name : r.name ?? prev.name,
          contextWindow: r.contextWindow ?? prev.contextWindow,
          maxOutputTokens: r.maxOutputTokens ?? prev.maxOutputTokens,
        }));
        setDetectHint({ kind: "ok", text: r.message ?? "已自动识别模型规格" });
      } else if (!silent) {
        setDetectHint({ kind: "warn", text: r.message ?? "未识别到规格，请手动填写" });
      }
    } catch {
      if (seq === reqSeq.current && !silent) {
        setDetectHint({ kind: "warn", text: "识别失败，请手动填写" });
      }
    } finally {
      if (seq === reqSeq.current) setDetecting(false);
    }
  };

  return (
    <div className={`ms-editor${inline ? " inline" : ""}`}>
      <div className="ms-ed-head">
        <b>{initial.id ? "编辑模型" : "添加模型"}</b>
        <button
          type="button"
          className="ms-inline-btn accent"
          disabled={detecting || !draft.id.trim()}
          onClick={() => void runDetect(draft.id)}
        >
          {detecting ? "识别中…" : "自动识别"}
        </button>
      </div>
      <div className="ms-ed-grid">
        <label className="ms-field">
          <span>模型 ID</span>
          <input
            className="ms-inp mono"
            placeholder="如 autoclaw-cn/zai_glm-5.3-flash"
            value={draft.id}
            spellCheck={false}
            autoFocus
            onChange={(e) => {
              setDraft({ ...draft, id: e.target.value });
              setDetectHint(null);
            }}
            onBlur={() => {
              if (!initial.id && draft.id.trim()) void runDetect(draft.id, true);
            }}
          />
        </label>
        <label className="ms-field">
          <span>显示名称</span>
          <input
            className="ms-inp"
            maxLength={60}
            placeholder="聊天中展示，留空则用模型 ID"
            value={draft.name ?? ""}
            spellCheck={false}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
      </div>
      <div className="ms-ed-bottom">
        <div className="ms-ed-nums">
          <label className="ms-num-field">
            <span>上下文窗口</span>
            <div className="ms-num-box">
              <input
                value={draft.contextWindow}
                inputMode="numeric"
                onChange={(e) => setDraft({ ...draft, contextWindow: Math.max(0, parseInt(e.target.value, 10) || 0) })}
              />
              <i>tok</i>
            </div>
          </label>
          <label className="ms-num-field">
            <span>最大输出</span>
            <div className="ms-num-box">
              <input
                value={draft.maxOutputTokens}
                inputMode="numeric"
                onChange={(e) => setDraft({ ...draft, maxOutputTokens: Math.max(0, parseInt(e.target.value, 10) || 0) })}
              />
              <i>tok</i>
            </div>
          </label>
        </div>
        <div className="ms-ed-acts">
          <button type="button" className="ms-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="bp" onClick={() => onSubmit(draft)}>
            {inline ? "更新" : "添加"}
          </button>
        </div>
      </div>
      {detectHint ? <div className={`ms-hint ${detectHint.kind}`}>{detectHint.text}</div> : null}
    </div>
  );
}
