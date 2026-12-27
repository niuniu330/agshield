/**
 * 设置（全窗口视图，原型 1:1）：s-nav 三组 12 页。
 * 模型页 = 自定义供应商 D1 双栏（票 07）；MCP 页 = 官方预置 + 第三方表单（票 06/24）。
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore, uiPrefs } from "../store";
import { request } from "../rpc";
import { deviceClientKey, type InstalledPack, type McpServerSetting, type ModelEntry, type ProviderConfig, type Workspace, type MemoryItem } from "@agri/domain";
import { Leaf, Search, Layers, Cube, Sliders, Smile, Keyboard, Bookmark, CameraIcon, Lock, Info, Back, Plus, Star, Bolt, Edit, Trash } from "./icons";

type PageId = "appearance" | "general" | "model" | "packs" | "workspace" | "memory" | "search" | "devices" | "device-mcp" | "privacy" | "shortcuts" | "about";

const PAGES: Array<{ id: PageId; label: string; icon: React.ReactNode; group: string }> = [
  { id: "model", label: "模型设置", icon: <Layers size={15} />, group: "模型与检测" },
  { id: "packs", label: "作物技能包", icon: <Cube size={15} />, group: "模型与检测" },
  { id: "general", label: "常规", icon: <Sliders size={15} />, group: "基础设置" },
  { id: "appearance", label: "外观", icon: <Smile size={15} />, group: "基础设置" },
  { id: "shortcuts", label: "键盘快捷键", icon: <Keyboard size={15} />, group: "基础设置" },
  { id: "workspace", label: "工作区", icon: <Sliders size={15} />, group: "数据与设备" },
  { id: "device-mcp", label: "传感器与摄像头", icon: <CameraIcon size={15} />, group: "数据与设备" },
  { id: "memory", label: "记忆", icon: <Bookmark size={15} />, group: "数据与设备" },
  { id: "search", label: "联网搜索", icon: <Search size={15} />, group: "数据与设备" },
  { id: "devices", label: "MCP 服务器", icon: <Cube size={15} />, group: "数据与设备" },
  { id: "privacy", label: "数据与隐私", icon: <Lock size={15} />, group: "数据与设备" },
  { id: "about", label: "关于", icon: <Info size={15} />, group: "数据与设备" },
];

export function Settings(): React.ReactNode {
  const open = useStore((s) => s.settingsOpen);
  // settingsPage 支持 "device-mcp:<workspaceId>" 携带设备页要选中的工作区
  const rawPage = useStore((s) => s.settingsPage);
  const page = (rawPage.startsWith("device-mcp") ? "device-mcp" : rawPage) as PageId;
  const deviceWsParam = rawPage.startsWith("device-mcp:") ? rawPage.slice("device-mcp:".length) : "";
  const close = useStore((s) => s.closeSettings);
  const setPage = useStore((s) => s.openSettings);
  const [filter, setFilter] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) void useStore.getState().refreshMemories();
  }, [open, page]);

  // 每次打开设置清掉上次留下的搜索词；切页时内容区回到顶部
  useEffect(() => {
    if (open) setFilter("");
  }, [open]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [page]);

  if (!open) return null;
  const visible = PAGES.filter((p) => !filter.trim() || p.label.toLowerCase().includes(filter.trim().toLowerCase()));
  const groups = [...new Set(visible.map((p) => p.group))];

  return (
    <div className="settings open">
      <aside className="s-nav">
        <div className="s-nav-top">
          <div className="s-logo">
            <Leaf size={20} strokeWidth={2} />
          </div>
          <button className="s-back" onClick={close}>
            <Back size={15} />
            返回工作区
          </button>
          <div className="s-search">
            <Search size={14} />
            <input placeholder="搜索设置" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
        <nav className="s-menu">
          {groups.map((g) => (
            <React.Fragment key={g}>
              <div className="s-group">{g}</div>
              {visible
                .filter((p) => p.group === g)
                .map((p) => (
                  <button key={p.id} className={`s-item ${page === p.id ? "active" : ""}`} onClick={() => setPage(p.id)}>
                    {p.icon}
                    {p.label}
                  </button>
                ))}
            </React.Fragment>
          ))}
        </nav>
        <div className="s-nav-bottom">
          <div className="ava2">农</div>
          <span className="who">农田小助手</span>
        </div>
      </aside>
      <div className="s-body scroll" ref={bodyRef}>
        <div className="s-dragbar" />
        <div className="s-win">
          <button className="icon-btn" style={{ width: 30, height: 30 }} title="关于" onClick={() => setPage("about")}>
            <Info size={15} strokeWidth={1.7} />
          </button>
        </div>
        <div className="s-inner">
          {page === "appearance" && <AppearancePage />}
          {page === "general" && <GeneralPage />}
          {page === "model" && <ModelPage />}
          {page === "packs" && <PacksPage />}
          {page === "workspace" && <WorkspacePage />}
          {page === "memory" && <MemoryPage />}
          {page === "search" && <SearchPage />}
          {page === "device-mcp" && <DeviceMcpPage initialWorkspaceId={deviceWsParam} />}
          {page === "devices" && <DevicesPage />}
          {page === "privacy" && <PrivacyPage />}
          {page === "shortcuts" && <ShortcutsPage />}
          {page === "about" && <AboutPage />}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 通用小件
// ---------------------------------------------------------------------------

function Row({ label, hint, control }: { label: React.ReactNode; hint?: React.ReactNode; control?: React.ReactNode }): React.ReactNode {
  return (
    <div className="srow">
      <div className="slab">
        <b>{label}</b>
        {hint ? <span>{hint}</span> : null}
      </div>
      {control ? <div className="sctl">{control}</div> : null}
    </div>
  );
}

function Toggle({ checked, onChange, title }: { checked: boolean; onChange: (v: boolean) => void; title?: string }): React.ReactNode {
  return (
    <label className="tg" title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i />
    </label>
  );
}

// ---------------------------------------------------------------------------
// 外观
// ---------------------------------------------------------------------------

function AppearancePage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const [, force] = useState(0);
  if (!settings) return null;
  const themeLabel = settings.theme === "dark" ? "深色" : settings.theme === "light" ? "浅色" : "跟随系统";
  const cycleTheme = (): void => {
    const next = settings.theme === "light" ? "dark" : settings.theme === "dark" ? "system" : "light";
    void saveSettings({ theme: next });
  };
  const uiSize = Number(uiPrefs.get("uiSize", "14"));
  const pref = (k: string, def: string): boolean => uiPrefs.get(k, def) === "on";
  const setPref = (k: string, v: boolean): void => {
    uiPrefs.set(k, v ? "on" : "off");
    force((n) => n + 1);
  };

  return (
    <div>
      <h1>外观</h1>
      <h2>界面设置</h2>
      <p className="sdesc">设置应用主题和界面文字大小。</p>
      <div className="scard">
        <Row label="界面主题" hint="选择浅色、深色或跟随系统主题。" control={<button className="sel" onClick={cycleTheme}><span className="v">{themeLabel}</span><span className="cv"><ChevDown /></span></button>} />
        <Row
          label="界面字号"
          hint="调整应用界面的文字大小，图标和布局尺寸不受影响。"
          control={
            <div className="num">
              <input
                value={uiSize}
                inputMode="numeric"
                onChange={(e) => {
                  const v = Math.min(18, Math.max(12, parseInt(e.target.value, 10) || 14));
                  uiPrefs.set("uiSize", String(v));
                  document.documentElement.style.zoom = String(v / 14);
                  force((n) => n + 1);
                }}
              />
              <span>px</span>
            </div>
          }
        />
      </div>
      <h2>内容设置</h2>
      <p className="sdesc">设置对话与诊断内容的显示方式，不受界面字号影响。</p>
      <div className="scard">
        <Row label="显示思考过程" hint="在对话中显示模型的推理过程（可展开折叠）。" control={<Toggle checked={pref("showReasoning", "on")} onChange={(v) => setPref("showReasoning", v)} />} />
        <Row label="传感器数值精度" hint="看板与快照中传感器数值保留的小数位数。" control={
          <button className="sel sm" onClick={() => { const cur = uiPrefs.get("sensorPrecision", "1"); const next = cur === "1" ? "0" : cur === "0" ? "2" : "1"; uiPrefs.set("sensorPrecision", next); force((n) => n + 1); }}>
            <span className="v">{uiPrefs.get("sensorPrecision", "1")} 位小数</span>
            <span className="cv"><ChevDown /></span>
          </button>
        } />
        <Row label="时间显示格式" hint="会话列表与对话中时间的显示方式。" control={
          <button className="sel sm" onClick={() => { const cur = uiPrefs.get("timeFormat", "relative"); uiPrefs.set("timeFormat", cur === "relative" ? "absolute" : "relative"); force((n) => n + 1); }}>
            <span className="v">{uiPrefs.get("timeFormat", "relative") === "relative" ? "相对时间" : "绝对时间"}</span>
            <span className="cv"><ChevDown /></span>
          </button>
        } />
      </div>
    </div>
  );
}

function ChevDown(): React.ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 常规
// ---------------------------------------------------------------------------

function GeneralPage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const packs = useStore((s) => s.packs);
  if (!settings) return null;
  const builtin = packs.find((p) => p.official) ?? packs[0];
  return (
    <div>
      <h1>常规</h1>
      <h2>启动与语言</h2>
      <p className="sdesc">设置应用的启动行为与界面语言。</p>
      <div className="scard">
        <Row label="界面语言" hint="应用界面使用的语言。" control={<div className="sel"><span className="v">简体中文</span><span className="cv"><ChevDown /></span></div>} />
        <Row label="启动时打开" hint="应用启动后默认进入的界面。" control={<div className="sel"><span className="v">上次的会话</span><span className="cv"><ChevDown /></span></div>} />
        <Row label="默认作物技能包" hint="新建会话浮层中默认选中的作物包（建会话仍必选，见 ADR-0020）。" control={<div className="sel"><span className="v">{builtin ? `${builtin.name}（内置）` : "—"}</span><span className="cv"><ChevDown /></span></div>} />
      </div>
      <h2>长期记忆</h2>
      <p className="sdesc">病例记忆的全局开关。</p>
      <div className="scard">
        <Row label="启用长期记忆" hint="全局开关，默认开启。关闭时 agent 不会提议保存，也不会注入任何记忆。" control={<Toggle checked={settings.memoryEnabled} onChange={(v) => void saveSettings({ memoryEnabled: v })} />} />
      </div>
      <h2>更新</h2>
      <p className="sdesc">本应用不做自动更新（ADR-0011）：交付源码、由你自行编译运行。</p>
      <div className="scard">
        <Row label="当前版本" hint="0.1.0（源码运行）· 已是最新" control={<span className="badge mute">不做自更新</span>} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 模型设置（D1 双栏供应商管理，票 07）
// ---------------------------------------------------------------------------

function ModelPage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const showToast = useStore((s) => s.showToast);
  const [selId, setSelId] = useState<string | null>(null);
  const [keyVis, setKeyVis] = useState<Record<string, boolean>>({});
  const [editingModel, setEditingModel] = useState<{ providerId: string; index: number; draft: ModelEntry } | null>(null);
  const [addingModel, setAddingModel] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  // Base URL / API Key 本地草稿：受控值直接经 settings.set IPC 回写会在快速输入时丢字符
  const [urlDraft, setUrlDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const urlDraftRef = useRef(urlDraft);
  const keyDraftRef = useRef(keyDraft);
  urlDraftRef.current = urlDraft;
  keyDraftRef.current = keyDraft;

  // 切换选中供应商时同步草稿（只依赖 selId：落库回写 settings 时不能覆盖正在输入的草稿）
  const [nameDraft, setNameDraft] = useState("");
  useEffect(() => {
    const st = useStore.getState();
    const cur = (st.settings?.model.providers ?? []).find((p) => p.id === selId) ?? st.settings?.model.providers[0];
    setNameDraft(cur?.name ?? "");
    setUrlDraft(cur?.baseUrl ?? "");
    setKeyDraft(cur?.apiKey ?? "");
  }, [selId]);

  // 草稿（名称 / Base URL / API Key）停顿 400ms 后落库（从 store 取最新设置，避开闭包过期）
  useEffect(() => {
    const t = setTimeout(() => {
      const st = useStore.getState();
      const msNow = st.settings?.model;
      const cur = msNow?.providers.find((p) => p.id === selId) ?? msNow?.providers[0];
      if (!msNow || !cur) return;
      const name = nameDraft.trim() || cur.name;
      if (cur.baseUrl !== urlDraft || cur.apiKey !== keyDraft || cur.name !== name) {
        void st.saveSettings({
          model: {
            ...msNow,
            providers: msNow.providers.map((p) => (p.id === cur.id ? { ...p, name, baseUrl: urlDraft, apiKey: keyDraft } : p)),
          },
        });
      }
    }, 400);
    return () => clearTimeout(t);
  }, [nameDraft, urlDraft, keyDraft, selId]);

  const ms = settings?.model;
  const providers = ms?.providers ?? [];
  const sel = providers.find((p) => p.id === selId) ?? providers[0];

  if (!settings || !ms) return null;

  const updateProviders = (next: ProviderConfig[]): Promise<void> => saveSettings({ model: { ...ms, providers: next } });

  const patchProvider = (id: string, patch: Partial<ProviderConfig>): Promise<void> => updateProviders(providers.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const addProvider = async (): Promise<void> => {
    const id = `p_${Date.now().toString(36)}`;
    await updateProviders([
      ...providers,
      { id, name: `供应商 ${providers.length + 1}`, baseUrl: "", apiKey: "", status: "untested", enabled: true, models: [] },
    ]);
    setSelId(id);
  };

  const removeProvider = async (id: string): Promise<void> => {
    if (!(await useStore.getState().askConfirm("删除该供应商？将连带删除其模型列表（二次确认）。", { okText: "删除" }))) return;
    await updateProviders(providers.filter((p) => p.id !== id));
    if (ms.activeProviderId === id) await saveSettings({ model: { ...ms, activeProviderId: undefined, activeModelId: undefined } });
    setSelId(null);
  };

  const saveModels = async (providerId: string, models: ModelEntry[]): Promise<void> => patchProvider(providerId, { models });

  const testProvider = async (p: ProviderConfig, modelId?: string): Promise<void> => {
    const m = modelId ?? p.models[0]?.id;
    // 用当前选中的供应商当前草稿值（400ms 去抖落库前的输入内容），避免测到旧端点
    const draftBaseUrl = p.id === sel?.id ? urlDraftRef.current : p.baseUrl;
    const draftApiKey = p.id === sel?.id ? keyDraftRef.current : p.apiKey;
    if (!draftBaseUrl || !m) {
      showToast("先填 Base URL 并至少添加一个模型");
      return;
    }
    setTesting(true);
    try {
      const r = await request<{ ok: boolean; message: string; latencyMs: number }>("model.test", {
        baseUrl: draftBaseUrl,
        apiKey: draftApiKey,
        model: m,
      });
      await patchProvider(p.id, { status: r.ok ? "ok" : "fail" });
      const detail = r.ok && r.message === "连接成功" ? "" : ` · ${r.message}`;
      showToast(`${r.ok ? "连接成功" : "连接失败"}${detail}${r.latencyMs ? ` · ${r.latencyMs}ms` : ""}`);
    } catch (err) {
      await patchProvider(p.id, { status: "fail" });
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const statusText = (s: string): string => (s === "ok" ? "已连接" : s === "fail" ? "连接失败" : "未测试");
  const statusColor = (s: string): string => (s === "ok" ? "var(--accent)" : s === "fail" ? "var(--danger)" : "var(--fg-3)");

  return (
    <div>
      <h1>模型设置</h1>
      <h2>供应商</h2>
      <p className="sdesc">
        添加 OpenAI Chat Completions 兼容服务：填 Base URL、API Key 和模型列表。启用的模型会出现在聊天可选列表里；带 ★ 的是默认模型，新会话初始选中。
      </p>
      <div className="mset">
        <div className="mprov">
          {providers.map((p) => {
            const active = sel?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className={`mprov-item ${active ? "on" : ""} ${p.enabled ? "" : "off"}`}
                onClick={() => setSelId(p.id)}
              >
                <span className="mprov-ic">{p.name.trim().slice(0, 1) || "?"}</span>
                <span className="mprov-tx">
                  <b>{p.name || "未命名"}</b>
                  <small>{p.models.length > 0 ? `${p.models.length} 个模型` : "还没有模型"}</small>
                </span>
                <i className="mprov-st" style={{ background: statusColor(p.status) }} title={statusText(p.status)} />
              </button>
            );
          })}
          <button type="button" className="mprov-add" onClick={() => void addProvider()}>
            <Plus size={14} strokeWidth={2} />
            添加供应商
          </button>
        </div>
        {sel ? (
          <div className="mpanel" key={sel.id}>
            <div className="mpanel-head">
              <span className="mprov-ic">{sel.name.trim().slice(0, 1) || "?"}</span>
              <div className="mpanel-title">
                <b>{sel.name || "未命名"}</b>
                <small>
                  <DotStat color={statusColor(sel.status)} /> {statusText(sel.status)}
                </small>
              </div>
              <button
                type="button"
                className="mpanel-del"
                title="删除该供应商"
                onClick={() => void removeProvider(sel.id)}
              >
                <Trash size={14} />
              </button>
              <Toggle checked={sel.enabled} title="启用后出现在聊天可选列表" onChange={(v) => void patchProvider(sel.id, { enabled: v })} />
            </div>
            <div className="mform">
              <label className="mfield">
                <span>名称</span>
                <div className="inp-wrap">
                  <input
                    className="inp"
                    value={nameDraft}
                    maxLength={40}
                    spellCheck={false}
                    placeholder="给这个供应商起个名字"
                    onChange={(e) => setNameDraft(e.target.value)}
                  />
                </div>
              </label>
              <label className="mfield">
                <span>Base URL</span>
                <div className="inp-wrap">
                  <input
                    className="inp"
                    value={urlDraft}
                    spellCheck={false}
                    placeholder="https://api.example.com/v1"
                    onChange={(e) => setUrlDraft(e.target.value)}
                  />
                </div>
              </label>
              <label className="mfield">
                <span>API Key</span>
                <div className="inp-wrap">
                  <input
                    className="inp"
                    type={keyVis[sel.id] ? "text" : "password"}
                    value={keyDraft}
                    spellCheck={false}
                    placeholder="sk-…"
                    onChange={(e) => setKeyDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="mfield-act"
                    onClick={() => setKeyVis((v) => ({ ...v, [sel.id]: !v[sel.id] }))}
                  >
                    {keyVis[sel.id] ? "隐藏" : "显示"}
                  </button>
                </div>
              </label>
            </div>
            <div className="mpanel-arm">
              <button type="button" className="bs" disabled={testing} onClick={() => void testProvider(sel)}>
                <Bolt size={13} />
                {testing ? "测试中…" : "测试连接"}
              </button>
              <span className="mpanel-hint">凭据仅存本机</span>
            </div>
            <div className="mlist-head">
              <span>模型列表</span>
              <button
                type="button"
                className="bs sm"
                onClick={() => {
                  setAddingModel(sel.id);
                  setEditingModel(null);
                }}
              >
                <Plus size={13} strokeWidth={2} />
                添加模型
              </button>
            </div>
            {(addingModel === sel.id || editingModel?.providerId === sel.id) && (
              <ModelDraft
                key={editingModel ? `edit-${editingModel.index}` : "add"}
                initial={editingModel?.draft ?? { id: "", contextWindow: 131072, maxOutputTokens: 8192 }}
                onCancel={() => {
                  setAddingModel(null);
                  setEditingModel(null);
                }}
                onSubmit={async (draft) => {
                  if (!draft.id.trim()) {
                    showToast("模型 id 不能为空");
                    return;
                  }
                  if (editingModel) {
                    const next = sel.models.map((m, i) => (i === editingModel.index ? draft : m));
                    await saveModels(sel.id, next);
                    setEditingModel(null);
                  } else {
                    await saveModels(sel.id, [...sel.models, draft]);
                    setAddingModel(null);
                  }
                }}
              />
            )}
            <div className="mlist-rows">
              {sel.models.map((m, mi) => {
                const isDefault = ms.activeProviderId === sel.id && ms.activeModelId === m.id;
                return (
                  <div className="mrow" key={`${m.id}-${mi}`}>
                    <button
                      type="button"
                      className={`star ${isDefault ? "on" : ""}`}
                      title={isDefault ? "默认模型（新会话初始选中）" : "设为默认"}
                      onClick={() => void saveSettings({ model: { ...ms, activeProviderId: sel.id, activeModelId: m.id } })}
                    >
                      <Star size={14} filled={isDefault} />
                    </button>
                    <span className="id">{m.id}</span>
                    <span className="mmeta">{Math.round(m.contextWindow / 1000)}K ctx</span>
                    <span className="mmeta">{Math.round(m.maxOutputTokens / 1000)}K out</span>
                    <div className="macts">
                      <button type="button" title="测试该模型" onClick={() => void testProvider(sel, m.id)}>
                        <Bolt size={13} />
                      </button>
                      <button
                        type="button"
                        title="编辑模型"
                        onClick={() => {
                          setEditingModel({ providerId: sel.id, index: mi, draft: { ...m } });
                          setAddingModel(null);
                        }}
                      >
                        <Edit size={13} />
                      </button>
                      <button
                        type="button"
                        title="删除模型"
                        onClick={() => {
                          if (sel.models.length <= 1) {
                            showToast("至少保留一个模型");
                            return;
                          }
                          void saveModels(sel.id, sel.models.filter((_, i) => i !== mi));
                        }}
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {sel.models.length === 0 && (
                <div className="mempty">还没有模型——点上方「添加模型」。</div>
              )}
            </div>
          </div>
        ) : (
          <div className="mpanel mempty">还没有供应商——点左侧「添加供应商」。</div>
        )}
      </div>
      <p className="snote">诊断结论由模型生成，仅供参考。用药请以标签登记与当地植保部门指导为准。</p>
    </div>
  );
}

function DotStat({ color }: { color: string }): React.ReactNode {
  return <i className="mstat-dot" style={{ background: color }} />;
}

function ModelDraft({ initial, onSubmit, onCancel }: { initial: ModelEntry; onSubmit: (m: ModelEntry) => void; onCancel: () => void }): React.ReactNode {
  const [draft, setDraft] = useState<ModelEntry>({ ...initial });
  return (
    <div className="mdraft">
      <label className="mfield">
        <span>模型 ID</span>
        <div className="inp-wrap">
          <input className="inp" placeholder="如 qwen-vl-max" value={draft.id} spellCheck={false} onChange={(e) => setDraft({ ...draft, id: e.target.value })} />
        </div>
      </label>
      <div className="mdraft-row">
        <label className="mfield">
          <span>上下文窗口</span>
          <div className="inp-wrap">
            <input
              className="inp"
              value={draft.contextWindow}
              inputMode="numeric"
              onChange={(e) => setDraft({ ...draft, contextWindow: Math.max(1024, parseInt(e.target.value, 10) || 131072) })}
            />
            <span className="mfield-unit">tokens</span>
          </div>
        </label>
        <label className="mfield">
          <span>最大输出</span>
          <div className="inp-wrap">
            <input
              className="inp"
              value={draft.maxOutputTokens}
              inputMode="numeric"
              onChange={(e) => setDraft({ ...draft, maxOutputTokens: Math.max(256, parseInt(e.target.value, 10) || 8192) })}
            />
            <span className="mfield-unit">tokens</span>
          </div>
        </label>
      </div>
      <div className="mdraft-acts">
        <button type="button" className="bs" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="bp" onClick={() => onSubmit(draft)}>
          保存
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 作物技能包
// ---------------------------------------------------------------------------

function PacksPage(): React.ReactNode {
  const packs = useStore((s) => s.packs);
  const refreshPacks = useStore((s) => s.refreshPacks);
  const showToast = useStore((s) => s.showToast);
  const setView = useStore((s) => s.setView);
  const openMarket = () => setView("market");
  const [busy, setBusy] = useState("");
  const [gitUrl, setGitUrl] = useState("");

  const installDir = async (): Promise<void> => {
    setBusy("dir");
    try {
      const r = await request<{ ok: boolean; message: string }>("pack.installFromDir");
      showToast(r.message);
      await refreshPacks();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const installGit = async (): Promise<void> => {
    if (!gitUrl.trim()) return;
    setBusy("git");
    try {
      const r = await request<{ ok: boolean; message: string }>("pack.installFromGit", { url: gitUrl.trim() });
      showToast(r.message);
      await refreshPacks();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const uninstall = async (p: InstalledPack): Promise<void> => {
    if (!(await useStore.getState().askConfirm(`卸载技能包「${p.name}」？官方知识库不受影响（包不携带知识）。`, { okText: "卸载" }))) return;
    try {
      const r = await request<{ ok: boolean; message: string }>("pack.uninstall", { id: p.id });
      showToast(r.message);
      await refreshPacks();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div>
      <h1>作物技能包</h1>
      <h2>已安装</h2>
      <p className="sdesc">技能包提供作物诊断方法论与指向官方知识库的索引（包本身不携带知识）。</p>
      <div className="scard">
        {packs.map((p) => (
          <div className="packrow" key={p.id}>
            <div className="packic">
              <Cube size={17} />
            </div>
            <div className="pn">
              <b>
                {p.name}
                {p.builtin ? <span className="badge mute" style={{ marginLeft: 6 }}>内置</span> : null}
              </b>
              <span>
                v{p.version} · {p.official ? "官方包：可检索官方库三值全允许" : "第三方包：检索面收窄为仅本地知识库"}
                {p.scriptsIgnored ? " · 包内 scripts/ 已忽略并警告" : ""}
              </span>
            </div>
            <div className="sctl">
              {p.builtin ? null : (
                <button className="bs" onClick={() => void uninstall(p)}>
                  卸载
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <h2>获取更多技能包</h2>
      <p className="sdesc">市场只做浏览与介绍；安装统一在本页以本地导入完成。</p>
      <div className="scard">
        <Row label="Skill 市场" hint="官方包静态清单（票 16）：浏览包的介绍与内容，不承担安装。" control={<button className="bp" onClick={openMarket}>打开 Skill 市场</button>} />
      </div>
      <h2>导入第三方包</h2>
      <p className="sdesc">
        第三方包不在市场列出。导入是唯一的安装方式：选择本地 pack 目录 → 校验是否符合 skill 包格式（pack.json + SKILL.md + references/）→ 通过后出现在上方已安装列表；不符合则明确报错并说明原因。git 仓库安装需要本机有 git。
      </p>
      <div className="scard">
        <Row label="选择本地 pack 目录" hint="包为纯声明式内容，不含可执行脚本；发现 scripts/ 目录将被忽略并警告（票 16）。" control={<button className="bs" disabled={busy === "dir"} onClick={() => void installDir()}>{busy === "dir" ? "…" : "选择目录…"}</button>} />
        <Row label="从 Git 仓库安装" hint="技能包是一个含 pack.json 的目录。" control={
          <div className="tx" style={{ width: 340 }}>
            <input placeholder="https://…/rice-pack.git" value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} />
          </div>
        } />
        <Row label="安装" control={<button className="bs" disabled={busy === "git" || !gitUrl.trim()} onClick={() => void installGit()}>{busy === "git" ? "…" : "从 Git 安装"}</button>} />
      </div>
      <p className="snote">技能包为纯声明式内容，不包含可执行脚本；若包内存在 scripts/ 目录将被忽略并提示。第三方内容的正确性与安全后果由使用者自担（ADR-0003 责任边界）。</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 工作区（票 33/39：不可变实体 + 删除连带）
// ---------------------------------------------------------------------------

function WorkspacePage(): React.ReactNode {
  const workspaces = useStore((s) => s.workspaces);
  const refresh = useStore((s) => s.refreshWorkspaces);
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);
  const setFlyout = useStore((s) => s.setFlyout);
  const closeSettings = useStore((s) => s.closeSettings);
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const del = async (w: Workspace): Promise<void> => {
    let preview: { sessions: number; memories: number };
    try {
      preview = await request<{ sessions: number; memories: number }>("workspace.deletePreview", { id: w.id });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
      return;
    }
    if (
      !(await useStore
        .getState()
        .askConfirm(`删除工作区「${w.name}」将连带删除 ${preview.sessions} 条会话、${preview.memories} 条记忆。\n该操作不可恢复，确定删除？`, {
          okText: "删除",
        }))
    ) {
      return;
    }
    try {
      await deleteWorkspace(w.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div>
      <h1>工作区</h1>
      <p className="sdesc" style={{ margin: "0 0 20px 16px" }}>
        纯领域实体：名字 + 省份 + 田址；创建后不可修改。删除工作区会连带删除其全部会话与记忆（二次确认）。
        <button
          className="bp"
          style={{ marginLeft: 10, verticalAlign: "middle" }}
          onClick={() => {
            closeSettings();
            setFlyout("workspace");
          }}
          data-flyout-trigger="workspace"
        >
          新建工作区
        </button>
      </p>
      <div className="scard">
        {workspaces.map((w) => (
          <Row
            key={w.id}
            label={
              <>
                {w.name}
                <span className="badge mute" style={{ marginLeft: 6 }}>
                  {w.province}
                </span>
              </>
            }
            hint={`${w.address ? `${w.address} · ` : ""}${w.sessionCount ?? 0} 条会话 · ${w.memoryCount ?? 0} 条记忆`}
            control={
              <button className="bs danger" onClick={() => void del(w)}>
                删除
              </button>
            }
          />
        ))}
        <Row label="默认区" hint="不属于任何田块的会话所在区域。可以正常诊断，但没有长期记忆（记忆按田存储）。" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 记忆（票 34）
// ---------------------------------------------------------------------------

function MemoryPage(): React.ReactNode {
  const memories = useStore((s) => s.memories);
  const refresh = useStore((s) => s.refreshMemories);
  const workspaces = useStore((s) => s.workspaces);
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [draft, setDraft] = useState({ title: "", brief: "" });

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const saveEdit = async (): Promise<void> => {
    if (!editing) return;
    const body = (editing.body as Record<string, unknown>) ?? {};
    await request("memory.delete", { id: editing.id }).catch(() => undefined);
    await request("memory.create", {
      workspaceId: editing.workspaceId,
      crop: editing.crop,
      title: draft.title,
      brief: draft.brief,
      body,
      sourceSessionId: editing.sourceSessionId,
    });
    setEditing(null);
    await refresh();
  };

  const wsOf = (id: string | null): Workspace | undefined => (id ? workspaces.find((w) => w.id === id) : undefined);
  const groups = useMemo(() => {
    const byWs = new Map<string, MemoryItem[]>();
    for (const m of memories) {
      const key = m.workspaceId ?? "__default__";
      (byWs.get(key) ?? byWs.set(key, []).get(key)!).push(m);
    }
    return byWs;
  }, [memories]);

  const on = settings?.memoryEnabled ?? false;

  return (
    <div>
      <h1>记忆</h1>
      <h2>长期记忆</h2>
      <p className="sdesc">agent 提议、你在对话中点击确认后才保存的病例记忆。按工作区（田）存储，新会话按作物过滤注入；全部保存在本机，不上传。</p>
      <div className="scard">
        <Row label="启用长期记忆" hint="全局开关，默认开启。关闭时 agent 不会提议保存，也不会注入任何记忆。" control={<Toggle checked={on} onChange={(v) => void saveSettings({ memoryEnabled: v })} />} />
      </div>
      {!on && <p className="snote" style={{ display: "block" }}>记忆系统已关闭：下方列表仅作展示。开启后 agent 可在低置信时提议保存，由你逐条确认。</p>}
      <div style={on ? undefined : { opacity: 0.4, pointerEvents: "none" } as React.CSSProperties}>
        {[...groups.entries()].map(([key, items]) => {
          const ws = key === "__default__" ? null : wsOf(key);
          return (
            <div className="scard" key={key}>
              <div className="memgroup-h">
                <b>{ws ? ws.name : "默认区"}</b>
                <small>{ws ? `${ws.province} · ${items.length} 条` : key === "__default__" ? "无记忆（默认区不存记忆）" : `${items.length} 条`}</small>
              </div>
              {items.length === 0 && key !== "__default__" ? <div className="mem-off">这块田还没有记忆</div> : null}
              {key === "__default__" && items.length === 0 ? <div className="mem-off">默认区不存记忆——记忆按工作区存储，默认区不带地域信息（票 39）。</div> : null}
              {items.map((m) =>
                editing?.id === m.id ? (
                  <div className="memrow" key={m.id}>
                    <div className="mn">
                      <input className="inp" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                      <textarea className="inp" style={{ height: 60, marginTop: 6, paddingTop: 6 }} value={draft.brief} onChange={(e) => setDraft({ ...draft, brief: e.target.value })} />
                    </div>
                    <div className="sctl">
                      <button className="bs" onClick={() => setEditing(null)}>
                        取消
                      </button>
                      <button className="bp" onClick={() => void saveEdit()}>
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="memrow" key={m.id}>
                    <div className="mn">
                      <b>{m.title}</b>
                      <p>{m.brief}</p>
                      <small>{m.crop} · {new Date(m.createdAt).toLocaleDateString("zh-CN")} 创建</small>
                    </div>
                    <div className="sctl">
                      <button
                        className="bs"
                        onClick={() => {
                          setEditing(m);
                          setDraft({ title: m.title, brief: m.brief });
                        }}
                      >
                        编辑
                      </button>
                      <button
                        className="bs"
                        onClick={async () => {
                          if (!(await useStore.getState().askConfirm(`删除记忆「${m.title}」？`, { okText: "删除" }))) return;
                          await request("memory.delete", { id: m.id });
                          await refresh();
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ),
              )}
            </div>
          );
        })}
        {memories.length === 0 && <div className="scard"><div className="mem-off">还没有记忆。在会话中 agent 提议保存病例、你点击确认后才会落库。</div></div>}
        <p className="snote">写入路径：对话中由 agent 提议 → 你点击确认卡「记住」才落库（宿主介导，agent 零副作用）。注入：新会话按本田存储、按会话作物过滤，每条带创建时间。采用记忆中的用药建议前，agent 必须先核对现行禁限用名录（ADR-0008）。</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 联网搜索
// ---------------------------------------------------------------------------

function SearchPage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const setPage = useStore((s) => s.openSettings);
  if (!settings) return null;
  const ws = settings.webSearch;
  return (
    <div>
      <h1>联网搜索</h1>
      <h2>当前出口</h2>
      <p className="sdesc">动态、当地、长尾、突发信息（天气、区域病虫情报、长尾病虫害）的主渠道；开箱即用、无需配置。</p>
      <div className="scard">
        <Row
          label="免费公共出口"
          hint={<>查询词会发送至公共搜索服务（degoog 优先、Exa 兜底）。这是我们选定的默认值，<b>不是你自己配置的服务</b>；不使用时可关闭或改用自己的服务商。</>}
          control={
            <>
              <span className={`badge ${ws.enabled ? "" : "mute"}`}>{ws.enabled ? (ws.mode === "default" ? "使用中" : "已改自配") : "已停用"}</span>
              <button className="bs" onClick={() => void saveSettings({ webSearch: { ...ws, enabled: !ws.enabled } })}>
                {ws.enabled ? "关闭" : "启用"}
              </button>
            </>
          }
        />
      </div>
      <h2>改用自己的服务商</h2>
      <p className="sdesc">可选。填写后查询词只发送至你自己的服务商，公共出口随之停用。</p>
      <div className="scard">
        <Row
          label="自建 degoog 实例 / 自建 SearXNG"
          hint="自托管元搜索；一条 Docker 命令即可自部署。填地址后公共出口自动停用。"
          control={
            <div className="tx" style={{ width: 300 }}>
              <input
                placeholder="https://searx.example.com"
                value={ws.customSearxngUrl ?? ""}
                onChange={(e) => void saveSettings({ webSearch: { ...ws, mode: e.target.value ? "custom" : "default", customSearxngUrl: e.target.value || undefined } })}
              />
            </div>
          }
        />
        <Row label="商业搜索 API" hint="Brave / Tavily / Serper / Exa 等——v1 走 MCP 接入（见「MCP 服务器」页），此处暂不单独配置。" control={<span className="badge mute">经 MCP 接入</span>} />
      </div>
      <h2>失败时</h2>
      <div className="scard">
        <Row label="自动互备" hint="degoog 失败时自动改用 Exa；两者皆失败则在对话中明确标注「未能联网」，由 agent 基于知识库作答，不静默跳过。" control={<span className="badge">始终启用</span>} />
      </div>
      <p className="snote">查询词与摘要只发往上列出口；正文抓取不做（票 08 边界）。相关隐私说明见「数据与隐私」页。</p>
      <button className="bs" style={{ marginLeft: 16 }} onClick={() => setPage("privacy")}>
        前往数据与隐私
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MCP 服务器（票 06/24：官方预置 + 任意第三方）
// ---------------------------------------------------------------------------

interface McpFormDraft {
  id: string | null;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string;
  env: string;
  url: string;
  cred: string;
  timeoutMs: number;
  exposure: "direct" | "hidden";
  enabled: boolean;
}

/**
 * 传感器与摄像头（票 43：设备属于田，不属于应用）。
 * 每个工作区各自配置传感器与摄像头，新建工作区默认空；默认区没有设备配置。
 * 应用自带的两个虚拟进程是该页的「用虚拟设备试用」选项（stdio 启动命令留空即用虚拟进程）。
 */
function DeviceMcpPage({ initialWorkspaceId }: { initialWorkspaceId: string }): React.ReactNode {
  const workspaces = useStore((s) => s.workspaces);
  const refreshWorkspaces = useStore((s) => s.refreshWorkspaces);
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const mcpStatus = useStore((s) => s.mcpStatus);
  const showToast = useStore((s) => s.showToast);
  const [wsId, setWsId] = useState<string>(initialWorkspaceId);
  const [busy, setBusy] = useState<string>("");

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);
  useEffect(() => {
    if (initialWorkspaceId && workspaces.some((w) => w.id === initialWorkspaceId)) setWsId(initialWorkspaceId);
  }, [initialWorkspaceId, workspaces]);
  useEffect(() => {
    if (!wsId && workspaces.length > 0) setWsId(workspaces[0]?.id ?? "");
  }, [wsId, workspaces]);

  const devConfigs = (settings?.mcpServers ?? []).filter((s) => s.kind === "device" && s.workspaceId === wsId);
  const roleOf = (role: "sensor" | "camera"): McpServerSetting | undefined => devConfigs.find((s) => s.id === role);

  const badgeOf = (role: "sensor" | "camera"): React.ReactNode => {
    const s = roleOf(role);
    if (!s) return <span className="badge mute">未配置</span>;
    if (!s.enabled) return <span className="badge mute">已停用</span>;
    const key = deviceClientKey(wsId, role);
    const st = mcpStatus[key]?.status ?? "connecting";
    const cls = st === "ready" ? "" : st === "error" ? "warn" : "mute";
    const label = st === "ready" ? "已就绪" : st === "error" ? "连接失败" : st === "connecting" ? "连接中" : st;
    return <span className={`badge ${cls}`} title={mcpStatus[key]?.message}>{label}</span>;
  };

  const saveDevice = async (role: "sensor" | "camera", useVirtual: boolean, transport: "stdio" | "http", command: string, url: string): Promise<void> => {
    if (!wsId) return;
    setBusy(role);
    try {
      const connected = await useStore.getState().saveDeviceConfig({
        workspaceId: wsId,
        role,
        transport: useVirtual ? "stdio" : transport,
        command: useVirtual ? undefined : command.trim() || undefined,
        url: useVirtual ? undefined : url.trim() || undefined,
      });
      showToast(connected ? `${role === "sensor" ? "传感器" : "摄像头"}已连接` : `${role === "sensor" ? "传感器" : "摄像头"}已保存，但连接未成功（见状态）`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const removeDevice = async (role: "sensor" | "camera"): Promise<void> => {
    if (!wsId) return;
    if (!(await useStore.getState().askConfirm(`删除该工作区的${role === "sensor" ? "传感器" : "摄像头"}配置？`, { okText: "删除" }))) return;
    await useStore.getState().removeDeviceConfig({ workspaceId: wsId, role });
  };

  const toggleDevice = async (role: "sensor" | "camera"): Promise<void> => {
    const s = roleOf(role);
    if (!s || !wsId) return;
    await useStore.getState().toggleDeviceConfig(s);
  };

  const saveSettingsDoc = saveSettings;

  return (
    <div>
      <h1>传感器与摄像头</h1>
      <p className="sdesc">
        设备属于田，不属于应用：每块田（工作区）各自配置传感器与摄像头，新建工作区默认空；<b>默认区没有设备配置</b>。会话只使用它所属工作区的设备（工具名固定为
        get_sensor_data / get_camera_snapshot）；没配置时模型看不到这两个工具，系统提示词也不提设备。
      </p>
      <div className="scard">
        <Row
          label="选择工作区"
          hint={workspaces.length === 0 ? "还没有工作区；先到「工作区」页新建一块田。" : "以下配置只属于所选工作区。"}
          control={
            <select
              className="sel"
              value={wsId}
              onChange={(e) => setWsId(e.target.value)}
              disabled={workspaces.length === 0}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}（{w.province}）
                </option>
              ))}
            </select>
          }
        />
      </div>

      {wsId ? (
        <>
          <h2>设备 MCP</h2>
          <p className="sdesc">
            走标准 MCP 协议：留空「启动命令」即用应用自带的虚拟设备（模拟数值 / 预置帧，数据假但协议路径真）；接真实硬件时把启动命令/端点换成真设备即可。
          </p>
          <div className="scard">
            <Row
              label="传感器 MCP"
              hint="get_sensor_data · 空气温湿度、叶面湿度、光照、土壤温湿度六字段，原始数值 + 单位。"
              control={
                <>
                  {badgeOf("sensor")}
                  {roleOf("sensor") ? <Toggle checked={roleOf("sensor")?.enabled ?? false} onChange={() => void toggleDevice("sensor")} /> : null}
                  <button
                    className="bs"
                    disabled={busy === "sensor"}
                    onClick={() => void saveDevice("sensor", true, "stdio", "", "")}
                    title="使用应用自带的虚拟传感器进程（stdio 命令留空）"
                  >
                    {roleOf("sensor") ? "重连虚拟设备" : "用虚拟设备试用"}
                  </button>
                  {roleOf("sensor") ? (
                    <button className="bs" onClick={() => void removeDevice("sensor")}>
                      删除
                    </button>
                  ) : null}
                </>
              }
            />
            {roleOf("sensor") && !(roleOf("sensor")?.transport === "stdio" && !roleOf("sensor")?.command?.trim()) ? (
              <div className="srow">
                <div className="slab">
                  <span className="mmono">
                    {roleOf("sensor")?.transport === "stdio" ? `stdio · ${roleOf("sensor")?.command ?? ""} ${(roleOf("sensor")?.args ?? []).join(" ")}` : `streamable-HTTP · ${roleOf("sensor")?.url ?? ""}`}
                  </span>
                </div>
              </div>
            ) : null}
            <Row
              label="摄像头 MCP"
              hint="get_camera_snapshot · 仅当前帧，base64 返回，由宿主落为本会话资产。"
              control={
                <>
                  {badgeOf("camera")}
                  {roleOf("camera") ? <Toggle checked={roleOf("camera")?.enabled ?? false} onChange={() => void toggleDevice("camera")} /> : null}
                  <button
                    className="bs"
                    disabled={busy === "camera"}
                    onClick={() => void saveDevice("camera", true, "stdio", "", "")}
                    title="使用应用自带的虚拟摄像头进程（预置帧）"
                  >
                    {roleOf("camera") ? "重连虚拟设备" : "用虚拟设备试用"}
                  </button>
                  {roleOf("camera") ? (
                    <button className="bs" onClick={() => void removeDevice("camera")}>
                      删除
                    </button>
                  ) : null}
                </>
              }
            />
            {roleOf("camera") && !(roleOf("camera")?.transport === "stdio" && !roleOf("camera")?.command?.trim()) ? (
              <div className="srow">
                <div className="slab">
                  <span className="mmono">
                    {roleOf("camera")?.transport === "stdio" ? `stdio · ${roleOf("camera")?.command ?? ""} ${(roleOf("camera")?.args ?? []).join(" ")}` : `streamable-HTTP · ${roleOf("camera")?.url ?? ""}`}
                  </span>
                </div>
              </div>
            ) : null}
            <Row
              label="看板刷新间隔"
              hint="实时看板 / 传感器实时读数的轮询间隔（秒）。"
              control={
                <div className="num">
                  <input
                    defaultValue={String(settings?.sensorPollSeconds ?? 2.5)}
                    inputMode="decimal"
                    onBlur={(e) => {
                      const v = Math.max(1, Math.min(60, parseFloat(e.target.value) || 2.5));
                      if (v !== (settings?.sensorPollSeconds ?? 2.5)) void saveSettingsDoc({ sensorPollSeconds: v });
                      e.target.value = String(v);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                  />
                  <span>s</span>
                </div>
              }
            />
            <Row
              label="测试读取"
              hint="立即按所选工作区读一次传感器（右栏看板共用此通路）。"
              control={
                <button
                  className="bs"
                  onClick={() =>
                    void useStore
                      .getState()
                      .refreshSensor(wsId)
                      .then(() => {
                        const r = useStore.getState().sensorLive;
                        showToast(r && "error" in r ? r.error : "已读取一次传感器");
                      })
                  }
                >
                  读一次传感器
                </button>
              }
            />
          </div>
        </>
      ) : null}
      <p className="snote">
        配了但握手/连接失败 → 不注册工具（模型看不到），状态在本页标红并提供重试；失败原因不写进系统提示词。删除工作区会连带删除其设备配置。
      </p>
    </div>
  );
}

function DevicesPage(): React.ReactNode {
  const mcpStatus = useStore((s) => s.mcpStatus);
  const settings = useStore((s) => s.settings);
  const showToast = useStore((s) => s.showToast);
  const [form, setForm] = useState<McpFormDraft | null>(null);
  const [testState, setTestState] = useState<string>("");

  // 只列第三方通用 MCP；设备 MCP 在「传感器与摄像头」页按工作区管理
  const servers = (settings?.mcpServers ?? []).filter((s) => s.kind !== "device");

  const openForm = (s?: McpServerSetting): void => {
    setTestState("");
    setForm(
      s
        ? {
            id: s.id,
            name: s.name,
            transport: s.transport,
            command: s.command ?? "",
            args: s.args.join(" "),
            env: Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join("; "),
            url: s.url ?? "",
            cred: Object.entries(s.headers).map(([k, v]) => `${k}: ${v}`).join("; "),
            timeoutMs: s.timeoutMs,
            exposure: s.exposure,
            enabled: s.enabled,
          }
        : { id: null, name: "", transport: "stdio", command: "", args: "", env: "", url: "", cred: "", timeoutMs: 30000, exposure: "direct", enabled: true },
    );
  };

  const draftToSetting = (f: McpFormDraft): McpServerSetting => ({
    id: f.id ?? `u_${Date.now().toString(36)}`,
    name: f.name.trim() || "未命名服务器",
    kind: "generic",
    workspaceId: null,
    transport: f.transport,
    command: f.command.trim() || undefined,
    args: f.args.trim() ? f.args.trim().split(/\s+/) : [],
    env: Object.fromEntries(
      f.env
        .split(";")
        .map((x) => x.trim())
        .filter((x) => x.includes("="))
        .map((x) => [x.slice(0, x.indexOf("=")).trim(), x.slice(x.indexOf("=") + 1).trim()]),
    ),
    url: f.url.trim() || undefined,
    headers: f.cred.trim().startsWith("authorization:")
      ? { authorization: f.cred.trim().slice("authorization:".length).trim() }
      : {},
    timeoutMs: f.timeoutMs,
    exposure: f.exposure,
    enabled: f.enabled,
  });

  const save = async (): Promise<void> => {
    if (!form) return;
    if (!form.name.trim()) {
      showToast("请填写服务器名称");
      return;
    }
    const setting = draftToSetting(form);
    try {
      await useStore.getState().saveMcpServer(setting);
      setForm(null);
      showToast("已保存并连接");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const test = async (): Promise<void> => {
    if (!form) return;
    setTestState("连接中…");
    try {
      const r = await request<{ ok: boolean; message: string }>("mcp.test", { server: draftToSetting(form) });
      setTestState(r.message);
    } catch (err) {
      setTestState(err instanceof Error ? err.message : String(err));
    }
  };

  const remove = async (id: string): Promise<void> => {
    if (!(await useStore.getState().askConfirm("删除该 MCP 服务器？", { okText: "删除" }))) return;
    await useStore.getState().deleteMcpServer(id);
    showToast("已删除");
  };

  const toggle = async (s: McpServerSetting): Promise<void> => {
    await useStore.getState().saveMcpServer({ ...s, enabled: !s.enabled });
  };

  const badgeOf = (id: string): React.ReactNode => {
    const st = mcpStatus[id]?.status ?? "connecting";
    const cls = st === "ready" ? "" : st === "error" || st === "closed" ? "warn" : "mute";
    return <span className={`badge ${cls}`}>{st === "ready" ? "已就绪" : st === "connecting" ? "连接中" : st === "closed" ? "已停用" : st}</span>;
  };

  return (
    <div>
      <h1>MCP 服务器</h1>
      <p className="sdesc">
        通过标准 MCP 协议接入外部工具：本地进程（stdio）或远程端点（streamable-HTTP）。接入后工具注入对话，可随时停用。
        传感器与摄像头是<b>按工作区配置</b>的设备 MCP，在「传感器与摄像头」页管理。
      </p>
      <p className="sdesc">
        <button className="bs" onClick={() => useStore.getState().openSettings("device-mcp")}>
          前往「传感器与摄像头」设置
        </button>
      </p>

      <h2>服务器列表</h2>
      <p className="sdesc">启用即注入工具清单，暴露方式可设为直接注入或隐藏。</p>
      <div className="scard">
        {servers.length === 0 ? (
          <div className="srow">
            <div className="slab">
              <b>还没有第三方服务器</b>
              <span>点下方按钮添加任意 stdio 进程或 streamable-HTTP 端点。</span>
            </div>
          </div>
        ) : (
          servers.map((s) => (
            <Row
              key={s.id}
              label={s.name}
              hint={
                <span className="mmono">
                  {s.transport === "stdio" ? `stdio · ${s.command ?? ""} ${s.args.join(" ")}` : `streamable-HTTP · ${s.url ?? ""}`}
                  {" · "}
                  {s.exposure === "hidden" ? "工具隐藏中" : "工具直接注入"}
                </span>
              }
              control={
                <>
                  {badgeOf(s.id)}
                  <Toggle checked={s.enabled} onChange={() => void toggle(s)} />
                  <button className="bs" onClick={() => openForm(s)}>
                    编辑
                  </button>
                  <button className="bs" onClick={() => void remove(s.id)}>
                    删除
                  </button>
                </>
              }
            />
          ))
        )}
      </div>
      <div style={{ marginTop: 10, marginBottom: 24 }}>
        <button className="bp" onClick={() => openForm()}>
          ＋ 添加服务器
        </button>
      </div>

      {form && (
        <div className="scard" style={{ marginTop: 14 }}>
          <div className="frow" style={{ borderTop: "none" }}>
            <span className="fl">名称</span>
            <div className="fv">
              <div className="tx" style={{ width: 300 }}>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：天气数据" />
              </div>
            </div>
          </div>
          <div className="frow">
            <span className="fl">传输类型</span>
            <div className="fv">
              <div className="seg" style={{ width: 240 }}>
                <button className={form.transport === "stdio" ? "on" : ""} onClick={() => setForm({ ...form, transport: "stdio" })}>
                  stdio · 本地进程
                </button>
                <button className={form.transport === "http" ? "on" : ""} onClick={() => setForm({ ...form, transport: "http" })}>
                  streamable-HTTP
                </button>
              </div>
            </div>
          </div>
          {form.transport === "stdio" ? (
            <>
              <div className="frow">
                <span className="fl">启动命令</span>
                <div className="fv">
                  <div className="tx" style={{ width: 400 }}>
                    <input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="node / npx / 可执行文件" />
                  </div>
                </div>
              </div>
              <div className="frow">
                <span className="fl">参数</span>
                <div className="fv">
                  <div className="tx" style={{ width: 400 }}>
                    <input value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} placeholder="-y @example/sensor-mcp.mjs" />
                  </div>
                </div>
              </div>
              <div className="frow">
                <span className="fl">环境变量</span>
                <div className="fv">
                  <div className="tx" style={{ width: 400 }}>
                    <input value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} placeholder="KEY=VALUE，多个用分号分隔" />
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="frow">
                <span className="fl">端点 URL</span>
                <div className="fv">
                  <div className="tx" style={{ width: 400 }}>
                    <input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/mcp" />
                  </div>
                </div>
              </div>
              <div className="frow">
                <span className="fl">凭据</span>
                <div className="fv">
                  <div className="tx" style={{ width: 400 }}>
                    <input value={form.cred} onChange={(e) => setForm({ ...form, cred: e.target.value })} placeholder="Authorization: Bearer …（明文存储在本机）" />
                  </div>
                </div>
              </div>
            </>
          )}
          <div className="frow">
            <span className="fl">超时</span>
            <div className="fv">
              <div className="num">
                <input value={form.timeoutMs} inputMode="numeric" onChange={(e) => setForm({ ...form, timeoutMs: Math.max(1000, parseInt(e.target.value, 10) || 30000) })} />
                <span>ms</span>
              </div>
            </div>
          </div>
          <div className="frow">
            <span className="fl">工具暴露</span>
            <div className="fv">
              <div className="seg" style={{ width: 240 }}>
                <button className={form.exposure === "direct" ? "on" : ""} onClick={() => setForm({ ...form, exposure: "direct" })}>
                  直接注入
                </button>
                <button className={form.exposure === "hidden" ? "on" : ""} onClick={() => setForm({ ...form, exposure: "hidden" })}>
                  隐藏
                </button>
              </div>
              <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>隐藏 = 工具保留登记但暂不下发</span>
            </div>
          </div>
          <div className="frow">
            <span className="fl" />
            <div className="fv">
                <button className="bp" onClick={() => void test()}>
                  测试连接
                </button>
              <button className="bp" onClick={() => void save()}>
                保存
              </button>
              <button className="bs" onClick={() => setForm(null)}>
                取消
              </button>
              {testState ? <span className={testState.includes("成功") ? "badge" : "badge warn"}>{testState}</span> : null}
            </div>
          </div>
        </div>
      )}

      <p className="snote">
        连接 MCP 本身就是副作用：stdio 会启动本机进程，HTTP 端点会产生网络请求。内置工具面的只读约束不覆盖第三方进程，接入前请自行确认来源可信；headers / 环境变量中的凭据明文存储在本机。
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 数据与隐私
// ---------------------------------------------------------------------------

function PrivacyPage(): React.ReactNode {
  const appInfo = useStore((s) => s.appInfo);
  const setPage = useStore((s) => s.openSettings);
  return (
    <div>
      <h1>数据与隐私</h1>
      <h2>本地存储</h2>
      <p className="sdesc">会话、图像与索引数据保存在本机。</p>
      <div className="scard">
        <Row label="数据目录" hint={appInfo?.dataDirDisplay ?? "—"} control={<button className="bs" onClick={() => void window.agri.revealUserData()}>打开目录</button>} />
        <Row label="本地占用" hint="图像按内容寻址存储原件 + 缩略图；配额软上限 2GB，只提示、绝不自动删（ADR-0005）。" control={<span className="badge mute">{appInfo ? `${(appInfo.usageBytes / 1024 / 1024).toFixed(1)} MB` : "—"}</span>} />
        <Row label="图像本地处理" hint="发往模型前重编码剥离 EXIF/GPS。" control={<span className="badge">始终启用</span>} />
      </div>
      <h2>上传范围</h2>
      <p className="sdesc">除模型调用外，是否向云端发送其他数据。</p>
      <div className="scard">
        <Row label="发送诊断上下文至云模型" hint="对话内容与所选图像会发送给所配置的模型服务商，用于生成诊断结论。" control={<span className="badge">必需</span>} />
        <Row label="本地资料片段随推理发送" hint="agent 检索到你本地资料并引用时，该片段会随推理发送至所配置的模型服务商；资料文件本身保存在本机。" control={<span className="badge">必需</span>} />
        <Row label="联网搜索（默认免费出口）" hint="开箱即用、无需配置：查询词发送至公共搜索服务（degoog / Exa）。可在「联网搜索」设置中关闭，或改用自己的服务商。" control={<><span className="badge">默认开启</span><button className="bs" onClick={() => setPage("search")}>更改</button></>} />
        <Row label="匿名使用统计" hint="本产品不收集任何使用数据与崩溃报告。" control={<span className="badge mute">不收集</span>} />
      </div>
      <p className="snote">会话、图像与本地索引数据均保存在本机；除上列出口外，本产品不向任何服务端发送数据。清除操作不可撤销。</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 快捷键 / 关于
// ---------------------------------------------------------------------------

function ShortcutsPage(): React.ReactNode {
  const keys: Array<[string, string]> = [
    ["新建对话", "Ctrl + N"],
    ["打开设置", "Ctrl + ,"],
    ["搜索会话", "Ctrl + K"],
    ["切换右栏工作台", "Ctrl + B"],
    ["上传图片", "Ctrl + U"],
  ];
  return (
    <div>
      <h1>键盘快捷键</h1>
      <h2>全局</h2>
      <p className="sdesc">常用操作的快捷键。</p>
      <div className="scard">
        {keys.map(([label, k]) => (
          <Row key={k} label={label} control={<span className="mono">{k}</span>} />
        ))}
      </div>
    </div>
  );
}

function AboutPage(): React.ReactNode {
  const appInfo = useStore((s) => s.appInfo);
  return (
    <div>
      <h1>关于</h1>
      <h2>Agshield</h2>
      <p className="sdesc">作物病虫害智能诊断与防治决策 · 0.1.0</p>
      <div className="scard">
        <Row label="版本" hint="开源毕设级项目；交付源码、不做打包（ADR-0011）。" control={<><span className="badge mute">不做自更新</span></>} />
        <Row label="运行时" hint={`${appInfo?.platform ?? ""} · Electron · Node · 自写 harness 底座`} />
        <Row label="内置技能包" hint="水稻 v1.0.0（35 个病虫害实体 + 水稻分区指针；YOLO 为 v2 可选扩展，v1 不含本地检测）" />
        <Row label="数据与隐私" hint="会话与图像保存在本机；仅推理时发送上下文至所配置的模型服务商。" />
      </div>
      <p className="snote">诊断结论由模型生成，仅供参考。用药请以农药标签登记与当地植保部门指导为准；超出知识范围时降级输出并说明缺少的依据。</p>
    </div>
  );
}
