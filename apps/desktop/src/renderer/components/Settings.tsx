/**
 * 设置（居中模态框）：左栏导航 + 右侧内容区。
 * 各页共用 Row / scard / sfield / sform 一套组件语言。
 */
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePopover } from "../lib/popover";
import { useStore, uiPrefs } from "../store";
import { cropLabel, deviceClientKey, emptyMcpFormDraft, mcpFormToSetting, settingToMcpForm, type InstalledPack, type McpFormDraft, type McpServerSetting, type ModelEntry, type ProviderConfig, type Workspace, type MemoryItem, type MemoryBody } from "@agri/domain";
import { Search, ModelLayers, CropPack, McpServer, Sliders, ThemeSun, Keyboard, MemoryCase, CameraIcon, Lock, Info, Plus, Edit, Trash, X } from "./icons";

type PageId = "appearance" | "general" | "model" | "packs" | "memory" | "search" | "devices" | "device-mcp" | "privacy" | "shortcuts" | "about";

const PAGES: Array<{ id: PageId; label: string; icon: React.ReactNode; group: string }> = [
  { id: "general", label: "常规", icon: <Sliders size={18} />, group: "基础设置" },
  { id: "appearance", label: "外观", icon: <ThemeSun size={18} />, group: "基础设置" },
  { id: "shortcuts", label: "键盘快捷键", icon: <Keyboard size={18} />, group: "基础设置" },
  { id: "model", label: "模型设置", icon: <ModelLayers size={18} />, group: "模型与检测" },
  { id: "packs", label: "作物技能包", icon: <CropPack size={18} />, group: "模型与检测" },
  { id: "device-mcp", label: "传感器与摄像头", icon: <CameraIcon size={18} />, group: "数据与设备" },
  { id: "memory", label: "记忆", icon: <MemoryCase size={18} />, group: "数据与设备" },
  { id: "search", label: "联网搜索", icon: <Search size={18} />, group: "数据与设备" },
  { id: "devices", label: "MCP 服务器", icon: <McpServer size={18} />, group: "数据与设备" },
  { id: "privacy", label: "数据与隐私", icon: <Lock size={18} />, group: "数据与设备" },
  { id: "about", label: "关于", icon: <Info size={18} />, group: "其他" },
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
    <div
      className="settings open"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="s-frame" role="dialog" aria-modal="true" aria-label="设置">
        <button className="icon-btn settings-close" aria-label="关闭设置" title="关闭设置（Esc）" onClick={close}>
          <X size={14} />
        </button>
        <aside className="s-nav">
          <div className="s-nav-top">
            <div className="s-head">
              <span className="s-head-title">设置</span>
            </div>
            <div className="s-search">
              <Search size={16} />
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
        </aside>
        <div className="s-body scroll" ref={bodyRef}>
          <div className="s-inner">
            {page === "appearance" && <AppearancePage />}
            {page === "general" && <GeneralPage />}
            {page === "model" && <ModelPage />}
            {page === "packs" && <PacksPage />}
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

function Field({ label, children }: { label: string; children: React.ReactNode }): React.ReactNode {
  return (
    <label className="sfield">
      <span>{label}</span>
      {children}
    </label>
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

function ChevDown(): React.ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function Dropdown<T extends string>({ value, options, onChange, className }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; className?: string }): React.ReactNode {
  const ddId = useId();
  const pop = usePopover(`settings:dd:${ddId}`);
  const btnRef = useRef<HTMLButtonElement>(null);
  const cur = options.find((o) => o.value === value) ?? options[0];
  // portal 到 body 并按触发按钮定位：卡片 overflow:hidden 不再裁剪菜单
  const rect = pop.open ? btnRef.current?.getBoundingClientRect() : undefined;
  // 界面字号缩放（html zoom）下 getBoundingClientRect 已是设备像素，直接用它即可
  const below = rect ? rect.bottom + 4 + Math.min(options.length * 30 + 8, 260) <= window.innerHeight : true;
  return (
    <div className={`sdd ${pop.open ? "open" : ""}`} data-popover-root>
      <button ref={btnRef} type="button" className={`sel ${className ?? ""}`} data-popover-trigger onClick={() => pop.toggle()}>
        <span className="v">{cur?.label ?? ""}</span>
        <span className="cv">
          <ChevDown />
        </span>
      </button>
      {pop.open && rect
        ? createPortal(
            <div
              className="sdd-menu"
              style={{
                position: "fixed",
                left: Math.max(8, Math.min(rect.left, window.innerWidth - 168)),
                top: below ? rect.bottom + 4 : undefined,
                bottom: below ? undefined : window.innerHeight - rect.top + 4,
                maxHeight: below ? Math.min(260, window.innerHeight - rect.bottom - 12) : Math.min(260, rect.top - 12),
                minWidth: rect.width,
              }}
            >
              {options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={`sdd-item ${o.value === value ? "on" : ""}`}
                  onClick={() => {
                    onChange(o.value);
                    pop.close();
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 常规
// ---------------------------------------------------------------------------

function GeneralPage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const packs = useStore((s) => s.packs);
  const saveSettings = useStore((s) => s.saveSettings);
  const [, force] = useState(0);
  const [todayDraft, setTodayDraft] = useState<string>("");
  useEffect(() => {
    setTodayDraft(settings?.simulatedToday ?? "");
  }, [settings?.simulatedToday]);
  if (!settings) return null;
  const builtin = packs.find((p) => p.official) ?? packs[0];
  const startup = uiPrefs.get("startup");
  const defaultPack = uiPrefs.get("defaultPack") || builtin?.id || "";
  const todayValid = todayDraft === "" || /^\d{4}-\d{2}-\d{2}$/.test(todayDraft);
  return (
    <div>
      <h1>常规</h1>
      <h2>界面</h2>
      <div className="scard">
        <Row label="界面语言" control={<Dropdown value="zh-CN" options={[{ value: "zh-CN", label: "简体中文" }]} onChange={() => undefined} />} />
        <Row
          label="启动时打开"
          control={
            <Dropdown
              value={startup}
              options={[
                { value: "home", label: "首页" },
                { value: "last", label: "上次的会话" },
                { value: "new", label: "新建会话" },
              ]}
              onChange={(v) => {
                uiPrefs.set("startup", v as "home" | "last" | "new");
                force((n) => n + 1);
              }}
            />
          }
        />
        <Row
          label="默认作物技能包"
          control={
            <Dropdown
              value={defaultPack}
              options={packs.map((p) => ({ value: p.id, label: `${p.name} v${p.version}` }))}
              onChange={(v) => {
                uiPrefs.set("defaultPack", v);
                force((n) => n + 1);
              }}
            />
          }
        />
      </div>
      <h2>情境日期</h2>
      <div className="scard">
        <Row
          label="情境日期（YYYY-MM-DD）"
          control={
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                className="inp"
                value={todayDraft}
                placeholder="留空 = 用系统日期"
                maxLength={10}
                spellCheck={false}
                style={{ width: 140 }}
                onChange={(e) => setTodayDraft(e.target.value.trim())}
                onBlur={() => {
                  if (!todayValid) {
                    useStore.getState().showToast("情境日期格式应为 YYYY-MM-DD，例如 2026-08-06");
                    setTodayDraft(settings.simulatedToday ?? "");
                    return;
                  }
                  const next = todayDraft === "" ? null : todayDraft;
                  if (next !== (settings.simulatedToday ?? null)) void saveSettings({ simulatedToday: next });
                }}
              />
              <button
                className="bs"
                onClick={() => {
                  setTodayDraft("");
                  if (settings.simulatedToday) void saveSettings({ simulatedToday: null });
                }}
              >
                恢复系统日期
              </button>
            </div>
          }
        />
      </div>
      <div className="mnote" style={{ marginTop: 6 }}>
        用于回放历史资料与测试：系统提示词的「今天」与禁限用名录生效日判定都按此日期计算；新建/重开会话生效。留空即用系统当天日期。
      </div>
      <h2>版本</h2>
      <div className="scard">
        <Row label="当前版本" control={<span className="badge mute">0.1.0 · 源码运行</span>} />
      </div>
    </div>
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
  const uiSize = uiPrefs.get("uiSize");
  return (
    <div>
      <h1>外观</h1>
      <h2>界面</h2>
      <div className="scard">
        <Row
          label="界面主题"
          control={
            <Dropdown
              value={settings.theme}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
              onChange={(v) => void saveSettings({ theme: v })}
            />
          }
        />
        <Row
          label="界面字号"
          control={
            <Dropdown
              value={String(uiSize)}
              options={[12, 13, 14, 15, 16, 17, 18].map((size) => ({ value: String(size), label: `${size} px` }))}
              onChange={(value) => {
                const size = Number(value);
                uiPrefs.set("uiSize", size);
                window.agri.setUiSize(size);
                force((n) => n + 1);
              }}
            />
          }
        />
      </div>
      <h2>内容</h2>
      <div className="scard">
        <Row label="显示思考过程" control={<Toggle checked={uiPrefs.get("showReasoning")} onChange={(v) => { uiPrefs.set("showReasoning", v); force((n) => n + 1); }} />} />
        <Row
          label="传感器数值精度"
          control={
            <Dropdown
              className="sm"
              value={String(uiPrefs.get("sensorPrecision"))}
              options={[
                { value: "0", label: "0 位小数" },
                { value: "1", label: "1 位小数" },
                { value: "2", label: "2 位小数" },
              ]}
              onChange={(v) => {
                uiPrefs.set("sensorPrecision", Number(v) as 0 | 1 | 2);
                force((n) => n + 1);
              }}
            />
          }
        />
        <Row
          label="时间显示格式"
          control={
            <Dropdown
              className="sm"
              value={uiPrefs.get("timeFormat")}
              options={[
                { value: "relative", label: "相对时间" },
                { value: "absolute", label: "绝对时间" },
              ]}
              onChange={(v) => {
                uiPrefs.set("timeFormat", v as "relative" | "absolute");
                force((n) => n + 1);
              }}
            />
          }
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 模型设置（供应商管理）
// ---------------------------------------------------------------------------

function ModelPage(): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const showToast = useStore((s) => s.showToast);
  const [selId, setSelId] = useState<string | null>(null);
  const [keyVis, setKeyVis] = useState<Record<string, boolean>>({});
  const [editingModel, setEditingModel] = useState<{ providerId: string; index: number; draft: ModelEntry } | null>(null);
  const [addingModel, setAddingModel] = useState<string | null>(null);
  type ProviderDraft = Pick<ProviderConfig, "id" | "name" | "baseUrl" | "apiKey">;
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
    setDraft(cur ? { id: cur.id, name: cur.name, baseUrl: cur.baseUrl, apiKey: cur.apiKey } : null);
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
    void state.saveSettings({ model: { providers: latest.map((p) => mergeDraft(p, edit)) } });
  };
  useEffect(() => flush, [selId]);

  function mergeDraft(p: ProviderConfig, edit: ProviderDraft): ProviderConfig {
    if (p.id !== edit.id) return p;
    const baseUrl = edit.baseUrl.trim();
    const apiKey = edit.apiKey.trim();
    const status = p.baseUrl === baseUrl && p.apiKey === apiKey ? p.status : "untested";
    return { ...p, name: edit.name.trim() || p.name, baseUrl, apiKey, status };
  }

  const editProvider = (patch: Partial<ProviderDraft>): void => {
    if (!sel) return;
    const base = draft?.id === sel.id ? draft : { id: sel.id, name: sel.name, baseUrl: sel.baseUrl, apiKey: sel.apiKey };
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

  const formatTokens = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}K`;
    return String(n);
  };

  const submitModelDraft = async (nextDraft: ModelEntry, editIndex: number | null): Promise<boolean> => {
    if (!sel) return false;
    const id = nextDraft.id.trim();
    const name = nextDraft.name?.trim();
    if (!id) {
      showToast("模型 ID 不能为空");
      return false;
    }
    if (sel.models.some((m, i) => m.id === id && (editIndex !== null ? i !== editIndex : true))) {
      showToast("该供应商已存在同名模型 ID");
      return false;
    }
    if (!Number.isSafeInteger(nextDraft.contextWindow) || nextDraft.contextWindow < 1 || !Number.isSafeInteger(nextDraft.maxOutputTokens) || nextDraft.maxOutputTokens < 1) {
      showToast("上下文窗口和最大输出需要填写正整数");
      return false;
    }
    if (nextDraft.maxOutputTokens >= nextDraft.contextWindow) {
      showToast("最大输出需要小于上下文窗口");
      return false;
    }
    const clean: ModelEntry = {
      id,
      ...(name ? { name } : {}),
      contextWindow: nextDraft.contextWindow,
      maxOutputTokens: nextDraft.maxOutputTokens,
    };
    if (editIndex !== null) {
      const prevId = sel.models[editIndex]?.id;
      const next = sel.models.map((m, i) => (i === editIndex ? clean : m));
      const ok = await saveModels(sel.id, next);
      if (ok && ms.activeProviderId === sel.id && ms.activeModelId === prevId && prevId !== id) {
        await saveSettings({ model: { activeModelId: id } });
      }
      if (ok) setEditingModel(null);
      return ok;
    }
    const ok = await saveModels(sel.id, [...sel.models, clean]);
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
                  <span className="ms-tab-name">{p.name || "未命名"}</span>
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
                          <b>{formatTokens(m.contextWindow)}</b>
                          <small>ctx</small>
                        </span>
                        <span className="ms-col-num">
                          <b>{formatTokens(m.maxOutputTokens)}</b>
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

// ---------------------------------------------------------------------------
// 作物技能包
// ---------------------------------------------------------------------------

function PacksPage(): React.ReactNode {
  const packs = useStore((s) => s.packs);
  const showToast = useStore((s) => s.showToast);
  const setView = useStore((s) => s.setView);
  const openMarket = () => setView("market");
  const [busy, setBusy] = useState("");
  const [gitUrl, setGitUrl] = useState("");

  const installDir = async (): Promise<void> => {
    setBusy("dir");
    try {
      const r = await useStore.getState().installPackFromDir();
      showToast(r.message);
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
      const r = await useStore.getState().installPackFromGit(gitUrl.trim());
      showToast(r.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const uninstall = async (p: InstalledPack): Promise<void> => {
    if (!(await useStore.getState().askConfirm(`卸载技能包「${p.name}」？`, { okText: "卸载" }))) return;
    try {
      const r = await useStore.getState().uninstallPack(p.id);
      showToast(r.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div>
      <h1>作物技能包</h1>
      <h2>已安装</h2>
      <div className="scard">
        {packs.map((p) => (
          <div className="packrow" key={p.id}>
            <div className="packic">
              <CropPack size={17} />
            </div>
            <div className="pn">
              <b>
                {p.name}
                {p.builtin ? (
                  <span className="badge mute" style={{ marginLeft: 6 }}>
                    内置
                  </span>
                ) : null}
              </b>
              <span>
                v{p.version} · {p.official ? "官方" : "第三方"}
                {p.scriptsIgnored ? " · 已忽略 scripts" : ""}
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
        {packs.length === 0 && <div className="mempty">暂无技能包</div>}
      </div>
      <h2>获取技能包</h2>
      <div className="scard">
        <Row
          label="Skill 市场"
          control={
            <button className="bp" onClick={openMarket}>
              打开 Skill 市场
            </button>
          }
        />
      </div>
      <h2>导入第三方包</h2>
      <div className="scard">
        <Row label="本地目录" control={<button className="bs" disabled={busy === "dir"} onClick={() => void installDir()}>{busy === "dir" ? "…" : "选择目录…"}</button>} />
        <Row
          label="Git 仓库"
          control={
            <>
              <div className="tx">
                <input placeholder="https://…/rice-pack.git" value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} />
              </div>
              <button className="bs" disabled={busy === "git" || !gitUrl.trim()} onClick={() => void installGit()}>
                {busy === "git" ? "…" : "安装"}
              </button>
            </>
          }
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 记忆
// ---------------------------------------------------------------------------

function MemoryPage(): React.ReactNode {
  const memories = useStore((s) => s.memories);
  const refresh = useStore((s) => s.refreshMemories);
  const workspaces = useStore((s) => s.workspaces);
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [draft, setDraft] = useState({ title: "", brief: "", body: "{}" });
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const saveEdit = async (): Promise<void> => {
    if (!editing) return;
    if (!draft.title.trim()) {
      showToast("记忆标题不能为空");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft.body || "{}");
    } catch {
      showToast("正文不是合法 JSON");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      showToast("正文必须是 JSON 对象");
      return;
    }
    try {
      // 就地更新：保留 id、创建时间与来源（ADR-0021：可删可编辑）
      await useStore.getState().updateMemory({ id: editing.id, title: draft.title.trim(), brief: draft.brief, body: parsed as MemoryBody });
      setEditing(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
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
      <div className="scard">
        <Row label="启用长期记忆" control={<Toggle checked={on} onChange={(v) => void saveSettings({ memoryEnabled: v })} />} />
      </div>
      <div style={on ? undefined : ({ opacity: 0.4, pointerEvents: "none" } as React.CSSProperties)}>
        {[...groups.entries()].map(([key, items]) => {
          const ws = key === "__default__" ? null : wsOf(key);
          return (
            <div className="scard" key={key}>
              <div className="memgroup-h">
                <b>{ws ? ws.name : "默认区"}</b>
                <small>{ws ? `${ws.province} · ${items.length} 条` : "不存记忆"}</small>
                {ws && items.length > 0 ? (
                  <button
                    className="bs"
                    type="button"
                    onClick={async () => {
                      if (!(await useStore.getState().askConfirm(`清空「${ws.name}」的全部 ${items.length} 条记忆？`, { okText: "清空" }))) return;
                      await useStore.getState().clearWorkspaceMemories(ws.id);
                      if (editing?.workspaceId === ws.id) setEditing(null);
                    }}
                  >
                    清空
                  </button>
                ) : null}
              </div>
              {items.length === 0 && key !== "__default__" ? <div className="mem-off">暂无记忆</div> : null}
              {items.map((m) =>
                editing?.id === m.id ? (
                  <div className="memrow" key={m.id}>
                    <div className="mn">
                      <input className="inp" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                      <textarea className="inp" style={{ height: 60, marginTop: 6, paddingTop: 6 }} value={draft.brief} onChange={(e) => setDraft({ ...draft, brief: e.target.value })} />
                      <textarea
                        className="inp"
                        title="结构化病例正文（JSON）"
                        style={{ height: 140, marginTop: 6, paddingTop: 6, fontFamily: "monospace", fontSize: 11 }}
                        value={draft.body}
                        onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                      />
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
                      <small>
                        {cropLabel(m.crop)} · {new Date(m.createdAt).toLocaleDateString("zh-CN")}
                      </small>
                    </div>
                    <div className="sctl">
                      <button
                        className="bs"
                        onClick={() => {
                          setEditing(m);
                          setDraft({ title: m.title, brief: m.brief, body: JSON.stringify(m.body ?? {}, null, 2) });
                        }}
                      >
                        编辑
                      </button>
                      <button
                        className="bs"
                        onClick={async () => {
                          if (!(await useStore.getState().askConfirm(`删除记忆「${m.title}」？`, { okText: "删除" }))) return;
                          await useStore.getState().deleteMemory(m.id);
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
        {memories.length === 0 && (
          <div className="scard">
            <div className="mem-off">暂无记忆</div>
          </div>
        )}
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
  if (!settings) return null;
  const ws = settings.webSearch;
  return (
    <div>
      <h1>联网搜索</h1>
      <h2>搜索出口</h2>
      <div className="scard">
        <Row label="启用联网搜索" control={<Toggle checked={ws.enabled} onChange={(v) => void saveSettings({ webSearch: { enabled: v } })} />} />
        <Row
          label="当前出口"
          control={
            <>
              <span className={`badge ${ws.enabled ? "" : "mute"}`}>{ws.enabled ? (ws.mode === "custom" ? "自建 SearXNG" : "degoog · Exa") : "已停用"}</span>
            </>
          }
        />
      </div>
      <h2>自建服务</h2>
      <div className="scard">
        <Row
          label="SearXNG 地址"
          control={
            <div className="tx">
              <input
                placeholder="https://searx.example.com"
                value={ws.customSearxngUrl ?? ""}
                onChange={(e) => void saveSettings({ webSearch: { mode: e.target.value ? "custom" : "default", customSearxngUrl: e.target.value || undefined } })}
              />
            </div>
          }
        />
        <Row label="商业搜索 API" control={<span className="badge mute">经 MCP 接入</span>} />
      </div>
      <h2>失败时</h2>
      <div className="scard">
        <Row label="自动互备" control={<span className="badge">始终启用</span>} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 传感器与摄像头
// ---------------------------------------------------------------------------

/**
 * 传感器与摄像头（设备属于田，不属于应用）。
 * 每个工作区各自配置传感器与摄像头；默认区没有设备配置。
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
  const [editing, setEditing] = useState<{ role: "sensor" | "camera"; mode: "virtual" | "stdio" | "http"; command: string; url: string } | null>(null);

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
    return (
      <span className={`badge ${cls}`} title={mcpStatus[key]?.message}>
        {label}
      </span>
    );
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
      showToast(connected ? `${role === "sensor" ? "传感器" : "摄像头"}已连接` : `${role === "sensor" ? "传感器" : "摄像头"}已保存，但连接未成功`);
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

  const openEditor = (role: "sensor" | "camera"): void => {
    const s = roleOf(role);
    if (!s) {
      setEditing({ role, mode: "virtual", command: "", url: "" });
    } else if (s.transport === "http") {
      setEditing({ role, mode: "http", command: "", url: s.url ?? "" });
    } else if (s.command?.trim()) {
      setEditing({ role, mode: "stdio", command: s.command, url: "" });
    } else {
      setEditing({ role, mode: "virtual", command: "", url: "" });
    }
  };

  const submitDevice = async (): Promise<void> => {
    if (!editing) return;
    await saveDevice(editing.role, editing.mode === "virtual", editing.mode === "http" ? "http" : "stdio", editing.command, editing.url);
    setEditing(null);
  };

  const endpointOf = (role: "sensor" | "camera"): string | null => {
    const s = roleOf(role);
    if (!s) return null;
    if (s.transport === "stdio") {
      if (!s.command?.trim()) return null;
      return `stdio · ${s.command} ${(s.args ?? []).join(" ")}`.trim();
    }
    return `HTTP · ${s.url ?? ""}`;
  };

  const deviceRow = (role: "sensor" | "camera", label: string): React.ReactNode => {
    const s = roleOf(role);
    return (
      <Row
        label={label}
        control={
          <>
            {badgeOf(role)}
            {s ? <Toggle checked={s.enabled} onChange={() => void toggleDevice(role)} /> : null}
            <button className="bs" disabled={busy === role} onClick={() => openEditor(role)}>
              {s ? "配置" : "添加"}
            </button>
            {s ? (
              <button className="bs" onClick={() => void removeDevice(role)}>
                删除
              </button>
            ) : null}
          </>
        }
      />
    );
  };

  return (
    <div>
      <h1>传感器与摄像头</h1>
      <div className="scard">
        <Row
          label="工作区"
          control={
            <select className="sel" value={wsId} onChange={(e) => setWsId(e.target.value)} disabled={workspaces.length === 0}>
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
          <h2>设备</h2>
          <div className="scard">
            {deviceRow("sensor", "传感器")}
            {endpointOf("sensor") ? (
              <div className="srow">
                <span className="mmono">{endpointOf("sensor")}</span>
              </div>
            ) : null}
            {deviceRow("camera", "摄像头")}
            {endpointOf("camera") ? (
              <div className="srow">
                <span className="mmono">{endpointOf("camera")}</span>
              </div>
            ) : null}
            <Row
              label="刷新间隔"
              control={
                <div className="num">
                  <input
                    defaultValue={String(settings?.sensorPollSeconds ?? 2.5)}
                    inputMode="decimal"
                    onBlur={(e) => {
                      const v = Math.max(1, Math.min(60, parseFloat(e.target.value) || 2.5));
                      if (v !== (settings?.sensorPollSeconds ?? 2.5)) void saveSettings({ sensorPollSeconds: v });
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
              control={
                <button
                  className="bs"
                  onClick={() =>
                    void useStore
                      .getState()
                      .readSensorOnce(wsId)
                      .then(() => {
                        const r = useStore.getState().sensorLive;
                        showToast(r && "error" in r ? r.error : "已读取一次传感器");
                      })
                  }
                >
                  读取一次
                </button>
              }
            />
          </div>
        </>
      ) : null}

      {editing && (
        <div className="sform">
          <div className="sform-h">
            <b>{editing.role === "sensor" ? "传感器" : "摄像头"}配置</b>
          </div>
          <div className="sform-b">
            <div className="sfield">
              <span>类型</span>
              <div className="seg" style={{ width: 280 }}>
                <button className={editing.mode === "virtual" ? "on" : ""} onClick={() => setEditing({ ...editing, mode: "virtual" })}>
                  虚拟设备
                </button>
                <button className={editing.mode === "stdio" ? "on" : ""} onClick={() => setEditing({ ...editing, mode: "stdio" })}>
                  本地进程
                </button>
                <button className={editing.mode === "http" ? "on" : ""} onClick={() => setEditing({ ...editing, mode: "http" })}>
                  HTTP
                </button>
              </div>
            </div>
            {editing.mode === "stdio" ? (
              <Field label="启动命令">
                <input className="inp" value={editing.command} onChange={(e) => setEditing({ ...editing, command: e.target.value })} placeholder="node / npx / 可执行文件" />
              </Field>
            ) : null}
            {editing.mode === "http" ? (
              <Field label="端点 URL">
                <input className="inp" value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://example.com/mcp" />
              </Field>
            ) : null}
          </div>
          <div className="sform-acts">
            <button className="bs" onClick={() => setEditing(null)}>
              取消
            </button>
            <button className="bp" disabled={busy !== ""} onClick={() => void submitDevice()}>
              保存
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MCP 服务器
// ---------------------------------------------------------------------------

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
    setForm(s ? settingToMcpForm(s) : emptyMcpFormDraft());
  };

  const save = async (): Promise<void> => {
    if (!form) return;
    if (!form.name.trim()) {
      showToast("请填写服务器名称");
      return;
    }
    const setting = mcpFormToSetting(form);
    try {
      await useStore.getState().saveMcpServer(setting);
      setForm(null);
      showToast("已保存");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const test = async (): Promise<void> => {
    if (!form) return;
    setTestState("连接中…");
    try {
      const r = await useStore.getState().testMcpServer(mcpFormToSetting(form));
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
      <div className="s-pagehead">
        <h1>MCP 服务器</h1>
        <button className="bp" onClick={() => openForm()}>
          <Plus size={15} strokeWidth={2} />
          添加服务器
        </button>
      </div>

      <div className="scard">
        {servers.length === 0 ? (
          <div className="srow">
            <div className="slab">
              <b>暂无服务器</b>
            </div>
          </div>
        ) : (
          servers.map((s) => (
            <Row
              key={s.id}
              label={s.name}
              hint={<span className="mmono">{s.transport === "stdio" ? `stdio · ${s.command ?? ""} ${s.args.join(" ")}`.trim() : `HTTP · ${s.url ?? ""}`}</span>}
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

      {form && (
        <div className="sform">
          <div className="sform-h">
            <b>{form.id ? "编辑服务器" : "添加服务器"}</b>
          </div>
          <div className="sform-b">
            <Field label="名称">
              <input className="inp" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：天气数据" />
            </Field>
            <div className="sfield">
              <span>传输类型</span>
              <div className="seg" style={{ width: 280 }}>
                <button className={form.transport === "stdio" ? "on" : ""} onClick={() => setForm({ ...form, transport: "stdio" })}>
                  stdio
                </button>
                <button className={form.transport === "http" ? "on" : ""} onClick={() => setForm({ ...form, transport: "http" })}>
                  streamable-HTTP
                </button>
              </div>
            </div>
            {form.transport === "stdio" ? (
              <>
                <Field label="启动命令">
                  <input className="inp" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="node / npx / 可执行文件" />
                </Field>
                <Field label="参数">
                  <input className="inp" value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} placeholder="-y @example/sensor-mcp.mjs" />
                </Field>
                <Field label="环境变量">
                  <input className="inp" value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} placeholder="KEY=VALUE; KEY2=VALUE2" />
                </Field>
              </>
            ) : (
              <>
                <Field label="端点 URL">
                  <input className="inp" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/mcp" />
                </Field>
                <Field label="凭据">
                  <input className="inp" value={form.cred} onChange={(e) => setForm({ ...form, cred: e.target.value })} placeholder="Authorization: Bearer …" />
                </Field>
              </>
            )}
            <div className="sform-grid">
              <Field label="超时">
                <div className="num">
                  <input value={form.timeoutMs} inputMode="numeric" onChange={(e) => setForm({ ...form, timeoutMs: Math.max(1000, parseInt(e.target.value, 10) || 30000) })} />
                  <span>ms</span>
                </div>
              </Field>
              <div className="sfield">
                <span>工具暴露</span>
                <div className="seg" style={{ width: 220 }}>
                  <button className={form.exposure === "direct" ? "on" : ""} onClick={() => setForm({ ...form, exposure: "direct" })}>
                    直接注入
                  </button>
                  <button className={form.exposure === "hidden" ? "on" : ""} onClick={() => setForm({ ...form, exposure: "hidden" })}>
                    隐藏
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div className="sform-acts">
            <button className="bs" onClick={() => void test()}>
              测试连接
            </button>
            {testState ? <span className={testState.includes("成功") ? "badge" : "badge warn"}>{testState}</span> : null}
            <span style={{ flex: 1 }} />
            <button className="bs" onClick={() => setForm(null)}>
              取消
            </button>
            <button className="bp" onClick={() => void save()}>
              保存
            </button>
          </div>
        </div>
      )}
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
      <div className="scard">
        <Row label="数据目录" hint={appInfo?.dataDirDisplay ?? "—"} control={<button className="bs" onClick={() => void window.agri.revealUserData()}>打开目录</button>} />
        <Row label="本地占用" control={<span className="badge mute">{appInfo ? `${(appInfo.usageBytes / 1024 / 1024).toFixed(1)} MB` : "—"}</span>} />
        <Row label="图像 EXIF 清除" control={<span className="badge">始终启用</span>} />
      </div>
      <h2>上传范围</h2>
      <div className="scard">
        <Row label="对话与图像" control={<span className="badge">必需</span>} />
        <Row label="本地资料片段" control={<span className="badge">必需</span>} />
        <Row
          label="联网搜索"
          control={
            <>
              <span className="badge">默认开启</span>
              <button className="bs" onClick={() => setPage("search")}>
                更改
              </button>
            </>
          }
        />
        <Row label="匿名统计" control={<span className="badge mute">不收集</span>} />
      </div>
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
      <div className="scard">
        {keys.map(([label, k]) => (
          <Row key={k} label={label} control={<kbd className="kbd">{k}</kbd>} />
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
      <div className="about-hero">
        <img className="about-mark" src="./favicon.png" alt="" width={32} height={32} />
        <div>
          <b>Agshield</b>
          <span>版本 0.1.0</span>
        </div>
      </div>
      <div className="scard">
        <Row label="运行时" control={<span className="badge mute">{appInfo?.platform ?? "—"} · Electron</span>} />
        <Row label="内置技能包" control={<span className="badge mute">水稻 1.0.0</span>} />
        <Row label="数据存储" control={<span className="badge mute">仅本机</span>} />
      </div>
      <p className="s-footnote">诊断结果仅供参考，用药请以标签登记与当地植保指导为准。</p>
    </div>
  );
}
