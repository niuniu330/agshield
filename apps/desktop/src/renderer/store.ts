/**
 * 全局状态（zustand，只一个 store——票 02 Q4）。
 * view：chat / market / kb（市场与知识库为内容区整页，左栏保留——票 16 布局）。
 */
import { create } from "zustand";
import { activeWorkspaceIdOf, applyRowDeltas, createUiPrefs, deviceSaveParams, type DeviceConfigInput } from "@agri/domain";
import { request } from "./rpc";
import type {
  AppInfo,
  ArchiveStatus,
  ConversationRow,
  DeviceAvailability,
  DeviceRole,
  InstalledPack,
  KbEntity,
  KbCrop,
  KbMeta,
  MarketEntry,
  McpServerSetting,
  MemoryItem,
  M2rEventMessage,
  SessionSummary,
  SettingsDoc,
  SettingsPatch,
  SensorLive,
  Workspace,
} from "@agri/domain";

/** 界面偏好：localStorage 持久化，模块在 @agri/domain（有类型 + 夹取 + 旧键兼容）。 */
export const uiPrefs = createUiPrefs();

export type View = "chat" | "market" | "kb";
export type Flyout = "workspace" | null;

/** 新建会话草稿默认选中的作物包：偏好设置里的默认包，否则官方/首个可用包。 */
function preferredPackId(packs: InstalledPack[]): string {
  const preferred = uiPrefs.get("defaultPack");
  const found = preferred ? packs.find((p) => p.id === preferred) : undefined;
  const fallback = packs.find((p) => p.official) ?? packs[0];
  return found?.id ?? fallback?.id ?? "";
}

/** 官方知识库某作物的实体清单（按需加载；null 表示尚未加载）。 */
export interface KbCropData {
  crop: KbCrop;
  entities: KbEntity[];
  meta: KbMeta | null;
}

export interface Attachment {
  assetId: string;
  mimeType: string;
  kind: "image" | "camera" | "sensor";
}

/** 运行中排队的下一条消息（本轮结束后自动发送）。 */
export interface QueuedMessage {
  id: string;
  text: string;
  assetIds: string[];
}

export interface SessionState {
  rows: ConversationRow[];
  status: "idle" | "streaming" | "error";
  /** 最近一轮用量（composer 上下文圆环，票 05）。 */
  usage?: { promptTokens: number; contextWindow: number };
  queue: QueuedMessage[];
}

interface Store {
  booted: boolean;
  appInfo: AppInfo | null;
  mcpStatus: Record<string, { status: string; message?: string }>;
  settings: SettingsDoc | null;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  /** 新建会话草稿页选择的工作区（null = 默认区）与作物技能包；发送时才真正建会话。 */
  draftWorkspaceId: string | null;
  draftPackId: string;
  /** 按会话聚合的状态：一增一删都只清这一本字典。 */
  bySession: Record<string, SessionState>;
  view: View;
  settingsOpen: boolean;
  settingsPage: string;
  flyout: Flyout;
  workspaces: Workspace[];
  memories: MemoryItem[];
  packs: InstalledPack[];
  market: MarketEntry[];
  archive: ArchiveStatus | null;
  kbEntities: KbEntity[];
  kbMeta: KbMeta | null;
  /** 当前查看的官方知识库作物分区（三作物切换器 / 会话包跟随的目标）。 */
  kbCrop: KbCrop;
  /** 各作物分区已加载的实体与元数据（按 crop 独立缓存，切换不覆盖他人）。 */
  kbByCrop: Partial<Record<KbCrop, KbCropData>>;
  sensorLive: SensorLive | { error: string } | null;
  /** 看板所选工作区（null = 跟随当前会话；票 43：默认区/未配设备显示空态）。 */
  dashWorkspaceId: string | null;
  /** 会话工作区已配置且连接成功的设备（session.open 返回值；默认区恒 false）。 */
  sessionDevices: DeviceAvailability;
  /** 已配置传感器的工作区（看板选择器选项；默认区不在列表里）。 */
  deviceWorkspaces: string[];
  toast: string | null;
  /** 右栏工作台折叠（组件级卸载——窗控与折叠按钮随所有权迁移，参照 ZCode）。 */
  paneCollapsed: boolean;
  /** composer 附件条（摄像头抓帧与右栏共用）。 */
  attachments: Attachment[];
  /** 记忆确认卡状态（`${sessionId}:${rowId}` → saved / dismissed；rowId 跨会话与重新生成后会复用，必须带会话前缀）。 */
  memCards: Record<string, "saved" | "dismissed">;
  /** 右栏打开的标签与当前标签（折叠右栏会卸载组件，状态放 store 以便恢复）。 */
  paneTabs: string[];
  paneActive: string;
  /** Ctrl+K 信号（Sidebar 监听自增以打开会话搜索框）。 */
  sessionSearchNonce: number;
  /** 应用内确认框请求（替代原生 window.confirm：沙箱/失焦窗口下原生框可能不弹或直接返回 false）。 */
  confirmReq: { message: string; okText: string; danger: boolean; resolve: (ok: boolean) => void } | null;

  // actions
  boot(): Promise<void>;
  refreshSessions(): Promise<void>;
  openSession(id: string): Promise<void>;
  /** 进入新建会话草稿页（不建会话；发送时按草稿选择建会话）。 */
  startNewSession(): void;
  setDraftWorkspace(id: string | null): void;
  setDraftPack(id: string): void;
  send(text: string, assetIds: string[]): Promise<string | null>;
  abort(): Promise<void>;
  /** 删除该回合及之后的行并用原消息重新生成。 */
  regenerate(turnId: string): Promise<void>;
  enqueue(sessionId: string, text: string, assetIds: string[]): void;
  removeQueued(sessionId: string, id: string): void;
  /** 取出队首消息（没有则返回 null）。 */
  shiftQueued(sessionId: string): QueuedMessage | null;
  renameSession(id: string, title: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  /** 删除工作区（连带其会话与记忆），并同步清理本地会话/记忆缓存。 */
  deleteWorkspace(id: string): Promise<void>;
  setView(v: View): void;
  openSettings(page: string): void;
  closeSettings(): void;
  togglePane(): void;
  setFlyout(f: Flyout): void;
  addAttachment(a: Attachment): void;
  removeAttachment(assetId: string): void;
  clearAttachments(): void;
  setMemCard(key: string, state: "saved" | "dismissed"): void;
  setPaneTabs(tabs: string[]): void;
  setPaneActive(a: string): void;
  pingSessionSearch(): void;
  refreshWorkspaces(): Promise<void>;
  refreshMemories(): Promise<void>;
  refreshPacks(): Promise<void>;
  refreshArchive(): Promise<void>;
  refreshKb(crop?: KbCrop): Promise<void>;
  /** 切换知识库作物分区：先显示缓存（若有），无缓存则加载；不清空其他作物。 */
  selectKbCrop(crop: KbCrop): Promise<void>;
  /** 读一次传感器：不传 workspaceId 时按看板选择（跟随当前会话工作区）。 */
  refreshSensor(workspaceId?: string | null): Promise<void>;
  setDashWorkspace(id: string | null): void;
  refreshDeviceWorkspaces(): Promise<void>;
  /** 设备配置变更后刷新当前会话的设备可用性（输入条设备入口显隐）。 */
  refreshSessionDevices(): Promise<void>;
  /** 保存/重连工作区设备：写回 settings、刷新设备工作区与当前会话可用性，返回该角色是否已连接。 */
  saveDeviceConfig(p: DeviceConfigInput): Promise<boolean>;
  /** 删除工作区设备配置：写回 settings 并刷新设备相关状态。 */
  removeDeviceConfig(p: { workspaceId: string; role: DeviceRole }): Promise<void>;
  /** 停用/启用已配置的设备：写回 settings 并刷新当前会话设备可用性。 */
  toggleDeviceConfig(server: McpServerSetting): Promise<void>;
  /** 保存第三方 MCP 服务器：写回 settings（main 侧同步连接）。 */
  saveMcpServer(server: McpServerSetting): Promise<void>;
  /** 删除第三方 MCP 服务器：写回 settings。 */
  deleteMcpServer(id: string): Promise<void>;
  saveSettings(patch: SettingsPatch): Promise<void>;
  handleEvent(evt: M2rEventMessage): void;
  showToast(msg: string): void;
  /** 弹出应用内确认框，返回用户是否确认。 */
  askConfirm(message: string, opts?: { okText?: string; danger?: boolean }): Promise<boolean>;
  /** 关闭确认框并回传结果。 */
  resolveConfirm(ok: boolean): void;
}

/** toast 计时器（模块级：连续 toast 时旧计时器不能提前清掉新 toast）。 */
let toastTimer: ReturnType<typeof setTimeout> | null = null;
/** openSession 竞态序号：快速连点 A→B 时，晚到的 A 响应不能把 activeSessionId 抢回 A。 */
let openSessionSeq = 0;


export const useStore = create<Store>((set, get) => ({
  booted: false,
  appInfo: null,
  mcpStatus: {},
  settings: null,
  sessions: [],
  activeSessionId: null,
  draftWorkspaceId: null,
  draftPackId: "",
  bySession: {},
  view: "chat",
  settingsOpen: false,
  settingsPage: "model",
  flyout: null,
  workspaces: [],
  memories: [],
  packs: [],
  market: [],
  archive: null,
  kbEntities: [],
  kbMeta: null,
  kbCrop: "rice",
  kbByCrop: {},
  sensorLive: null,
  dashWorkspaceId: null,
  sessionDevices: { sensor: false, camera: false },
  deviceWorkspaces: [],
  toast: null,
  // 右栏看板默认收起：点标题栏的「展开右栏」键才拉出（ZCode 侧栏同理）
  paneCollapsed: true,
  attachments: [],
  memCards: {},
  paneTabs: ["new"],
  paneActive: "new",
  sessionSearchNonce: 0,
  confirmReq: null,

  async boot() {
    const appInfo = await request("app.info");
    const settings = await request("settings.get");
    const [sessions, workspaces, packs, market] = await Promise.all([
      request("session.list"),
      request("workspace.list"),
      request("pack.list"),
      request("market.list"),
    ]);
    set({ booted: true, appInfo, settings, sessions, workspaces, packs, market, draftPackId: preferredPackId(packs) });
    get().refreshKb(get().kbCrop).catch(() => undefined);
    get().refreshArchive().catch(() => undefined);
  },

  async refreshSessions() {
    set({ sessions: await request("session.list") });
  },
  async openSession(id: string) {
    const seq = ++openSessionSeq;
    const res = await request("session.open", { id });
    set((s) => {
      const prev = s.bySession[id];
      const next: SessionState = {
        rows: res.rows,
        status: res.status ?? prev?.status ?? "idle",
        usage: res.lastUsage ?? undefined,
        queue: prev?.queue ?? [],
      };
      // 确认卡状态以主进程持久化记录为准（重启后恢复「已记住/不用」）
      const memCards = { ...s.memCards };
      for (const key of Object.keys(memCards)) {
        if (key.startsWith(`${id}:`)) delete memCards[key];
      }
      for (const [rowId, state] of Object.entries(res.memoryCards ?? {})) {
        memCards[`${id}:${rowId}`] = state;
      }
      return {
        ...(seq === openSessionSeq ? { activeSessionId: id, view: "chat" as const } : {}),
        bySession: { ...s.bySession, [id]: next },
        memCards,
        ...(seq === openSessionSeq ? { sessionDevices: res.devices ?? { sensor: false, camera: false } } : {}),
      };
    });
    get().refreshSessions().catch(() => undefined);
  },
  startNewSession() {
    set((s) => ({
      view: "chat",
      flyout: null,
      activeSessionId: null,
      sessionDevices: { sensor: false, camera: false },
      draftWorkspaceId: null,
      draftPackId: preferredPackId(s.packs) || s.draftPackId,
    }));
  },
  setDraftWorkspace(id) {
    set({ draftWorkspaceId: id });
  },
  setDraftPack(id) {
    set({ draftPackId: id });
  },
  async send(text: string, assetIds: string[]) {
    let sessionId = get().activeSessionId;
    let createdId: string | null = null;
    if (!sessionId) {
      // 草稿页首次发送：按所选作物包与工作区建会话（行号从 1 开始，发送后草稿态自然结束）
      const s = get();
      const packId = s.draftPackId || preferredPackId(s.packs);
      if (!packId) throw new Error("请先安装作物技能包");
      const created = await request("session.create", { workspaceId: s.draftWorkspaceId, cropPackId: packId });
      await s.openSession(created.id);
      sessionId = created.id;
      createdId = created.id;
    }
    try {
      const res = await request("session.send", { sessionId, text, assetIds });
      // autoTitle 在 main 落库；刷新列表让侧栏立刻显示新标题与 updated_at 排序
      get().refreshSessions().catch(() => undefined);
      return res.turnId;
    } catch (err) {
      if (createdId) {
        // 发送失败：回滚刚建的会话，留在草稿页保留所选作物包与工作区
        await request("session.delete", { id: createdId }).catch(() => undefined);
        set((st) => {
          const bySession = { ...st.bySession };
          delete bySession[createdId as string];
          return {
            activeSessionId: null,
            bySession,
            sessions: st.sessions.filter((x) => x.id !== createdId),
          };
        });
        get().refreshSessions().catch(() => undefined);
      }
      throw err;
    }
  },
  async abort() {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    await request("session.abort", { sessionId });
  },
  async regenerate(turnId) {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    await request("session.regenerate", { sessionId, turnId });
    get().refreshSessions().catch(() => undefined);
  },
  enqueue(sessionId, text, assetIds) {
    const item: QueuedMessage = { id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, text, assetIds };
    set((s) => {
      const cur = s.bySession[sessionId] ?? { rows: [], status: "idle" as const, queue: [] };
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, queue: [...cur.queue, item] } } };
    });
  },
  removeQueued(sessionId, id) {
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur) return {};
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, queue: cur.queue.filter((q) => q.id !== id) } } };
    });
  },
  shiftQueued(sessionId) {
    const cur = get().bySession[sessionId];
    const first = cur?.queue[0] ?? null;
    if (first && cur) {
      set((s) => ({ bySession: { ...s.bySession, [sessionId]: { ...cur, queue: cur.queue.slice(1) } } }));
    }
    return first;
  },
  async renameSession(id: string, title: string) {
    await request("session.rename", { id, title });
    get().refreshSessions().catch(() => undefined);
  },
  async deleteSession(id: string) {
    await request("session.delete", { id });
    set((s) => {
      const bySession = { ...s.bySession };
      delete bySession[id];
      const memCards = { ...s.memCards };
      for (const key of Object.keys(memCards)) {
        if (key.startsWith(`${id}:`)) delete memCards[key];
      }
      return { bySession, memCards, activeSessionId: s.activeSessionId === id ? null : s.activeSessionId };
    });
    get().refreshSessions().catch(() => undefined);
  },
  async deleteWorkspace(id: string) {
    await request("workspace.delete", { id });
    set((s) => {
      const gone = new Set(s.sessions.filter((x) => x.workspaceId === id).map((x) => x.id));
      const bySession = { ...s.bySession };
      for (const sid of gone) delete bySession[sid];
      const memCards = { ...s.memCards };
      for (const key of Object.keys(memCards)) {
        if (gone.has(key.split(":")[0] ?? "")) delete memCards[key];
      }
      return {
        sessions: s.sessions.filter((x) => x.workspaceId !== id),
        workspaces: s.workspaces.filter((w) => w.id !== id),
        memories: s.memories.filter((m) => m.workspaceId !== id),
        bySession,
        memCards,
        activeSessionId: s.activeSessionId && gone.has(s.activeSessionId) ? null : s.activeSessionId,
        // 看板所选田块被删 → 回到跟随当前会话（票 43）
        dashWorkspaceId: s.dashWorkspaceId === id ? null : s.dashWorkspaceId,
        draftWorkspaceId: s.draftWorkspaceId === id ? null : s.draftWorkspaceId,
      };
    });
    await Promise.all([get().refreshWorkspaces(), get().refreshSessions(), get().refreshMemories(), get().refreshDeviceWorkspaces()]).catch(() => undefined);
    void get().refreshSensor();
  },
  setView(v) {
    // 显隐全部由组件级条件渲染负责；此前这里还切 body 类，
    // 但 openSession 直接改 view 绕过本方法，残留 body.market-open 会把中栏藏成白屏
    set({ view: v, flyout: null });
  },
  openSettings(page) {
    set({ settingsOpen: true, settingsPage: page });
  },
  closeSettings() {
    set({ settingsOpen: false });
  },
  togglePane() {
    set((s) => {
      if (!s.paneCollapsed) return { paneCollapsed: true };
      // 展开右栏：标签被删光时自动补一个新标签页
      if (s.paneTabs.length === 0) return { paneCollapsed: false, paneTabs: ["new"], paneActive: "new" };
      return { paneCollapsed: false };
    });
  },
  setFlyout(f) {
    set({ flyout: f });
  },
  addAttachment(a) {
    set((s) => ({ attachments: [...s.attachments.filter((x) => x.assetId !== a.assetId), a].slice(0, 4) }));
  },
  removeAttachment(assetId) {
    set((s) => ({ attachments: s.attachments.filter((x) => x.assetId !== assetId) }));
  },
  clearAttachments() {
    set({ attachments: [] });
  },
  setMemCard(key, state) {
    set((s) => ({ memCards: { ...s.memCards, [key]: state } }));
  },
  setPaneTabs(tabs) {
    set({ paneTabs: tabs });
  },
  setPaneActive(a) {
    set({ paneActive: a });
  },
  pingSessionSearch() {
    set((s) => ({ sessionSearchNonce: s.sessionSearchNonce + 1 }));
  },
  async refreshWorkspaces() {
    set({ workspaces: await request("workspace.list") });
  },
  async refreshMemories() {
    set({ memories: await request("memory.list", { workspaceId: null }) });
  },
  async refreshPacks() {
    const packs = await request("pack.list");
    set((s) => ({ packs, draftPackId: packs.some((p) => p.id === s.draftPackId) ? s.draftPackId : preferredPackId(packs) }));
  },
  async refreshArchive() {
    set({ archive: await request("archive.status") });
  },
  async refreshKb(crop) {
    const target = crop ?? get().kbCrop;
    const [entities, meta] = await Promise.all([
      request("kb.entities", { crop: target }),
      request("kb.meta", { crop: target }),
    ]);
    // 每次加载独立写回自己的分区缓存：切换作物不覆盖其他分区，也不把别人的数据写错作物。
    const data: KbCropData = {
      crop: target,
      entities: entities.map((e) => ({ ...e, crop: e.crop ?? target })),
      meta: meta ? { ...meta, crop: meta.crop ?? target } : null,
    };
    set((s) => {
      const next: Partial<Record<KbCrop, KbCropData>> = { ...s.kbByCrop, [target]: data };
      return {
        kbByCrop: next,
        ...(s.kbCrop === target ? { kbEntities: data.entities, kbMeta: data.meta } : {}),
      };
    });
  },
  async selectKbCrop(crop) {
    // 立即切换视图；若已有该作物缓存先展示缓存，再从后端刷新（不阻塞切换，也不清空其他分区）。
    const cached = get().kbByCrop[crop];
    set({
      kbCrop: crop,
      ...(cached ? { kbEntities: cached.entities, kbMeta: cached.meta } : {}),
    });
    await get().refreshKb(crop);
  },
  setDashWorkspace(id) {
    set({ dashWorkspaceId: id, sensorLive: null });
    void get().refreshSensor(id);
  },
  async refreshDeviceWorkspaces() {
    try {
      set({ deviceWorkspaces: await request("device.workspaces") });
    } catch {
      /* 忽略 */
    }
  },
  async refreshSessionDevices() {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      set({ sessionDevices: await request("session.devices", { sessionId }) });
    } catch {
      /* 忽略 */
    }
  },
  async refreshSensor(workspaceId) {
    // 目标工作区 = 显式传入 / 看板选择 / 当前会话所属工作区；默认区（null）没有设备，直接给空态不发请求
    const s = get();
    const activeWs = activeWorkspaceIdOf(s.sessions, s.activeSessionId);
    const target = workspaceId !== undefined ? workspaceId : s.dashWorkspaceId ?? activeWs;
    if (!target) {
      set({ sensorLive: { error: "当前会话在默认区，没有设备配置。请在工作区中配置传感器与摄像头。" } });
      return;
    }
    try {
      set({ sensorLive: await request("device.sensorLive", { workspaceId: target }) });
    } catch (err) {
      set({ sensorLive: { error: err instanceof Error ? err.message : String(err) } });
    }
  },
  async saveDeviceConfig(p) {
    const r = await request("device.save", deviceSaveParams(p));
    set({ settings: r.settings });
    await Promise.all([get().refreshDeviceWorkspaces(), get().refreshSessionDevices()]);
    return r.devices[p.role];
  },
  async removeDeviceConfig(p) {
    const r = await request("device.delete", { workspaceId: p.workspaceId, role: p.role });
    set({ settings: r.settings });
    await Promise.all([get().refreshDeviceWorkspaces(), get().refreshSessionDevices()]);
  },
  async toggleDeviceConfig(server) {
    if (!server.workspaceId) return;
    if (server.id !== "sensor" && server.id !== "camera") return;
    const r = await request("device.save", {
      workspaceId: server.workspaceId,
      role: server.id,
      transport: server.transport,
      command: server.command,
      args: server.args,
      env: server.env,
      url: server.url,
      headers: server.headers,
      timeoutMs: server.timeoutMs,
      enabled: !server.enabled,
    });
    set({ settings: r.settings });
    await get().refreshSessionDevices();
  },
  async saveMcpServer(server) {
    const r = await request("mcp.save", { server });
    set({ settings: r.settings });
  },
  async deleteMcpServer(id) {
    const r = await request("mcp.delete", { id });
    set({ settings: r.settings });
  },
  async saveSettings(patch) {
    const next = await request("settings.set", { patch });
    set({ settings: next });
  },
  handleEvent(evt) {
    switch (evt.type) {
      case "rows": {
        const { sessionId, transport } = evt;
        set((s) => {
          const cur = s.bySession[sessionId] ?? { rows: [], status: "idle" as const, queue: [] };
          const rows = transport.mode === "snapshot" ? transport.rows : applyRowDeltas(cur.rows, transport.deltas);
          return { bySession: { ...s.bySession, [sessionId]: { ...cur, rows } } };
        });
        break;
      }
      case "session.status": {
        set((s) => {
          const cur = s.bySession[evt.sessionId] ?? { rows: [], status: "idle" as const, queue: [] };
          return { bySession: { ...s.bySession, [evt.sessionId]: { ...cur, status: evt.status } } };
        });
        break;
      }
      case "usage": {
        const { sessionId, usage, contextWindow } = evt;
        set((s) => {
          const cur = s.bySession[sessionId] ?? { rows: [], status: "idle" as const, queue: [] };
          return {
            bySession: {
              ...s.bySession,
              [sessionId]: { ...cur, usage: { promptTokens: usage.promptTokens, contextWindow } },
            },
          };
        });
        break;
      }
      case "mcp": {
        set((s) => ({ mcpStatus: { ...s.mcpStatus, [evt.serverId]: { status: evt.status, message: evt.message } } }));
        break;
      }
      default:
        break;
    }
  },
  showToast(msg) {
    set({ toast: msg });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 4000);
  },
  askConfirm(message, opts) {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const prev = get().confirmReq;
    if (prev) prev.resolve(false);
    set({ confirmReq: { message, okText: opts?.okText ?? "确定", danger: opts?.danger ?? true, resolve } });
    return promise;
  },
  resolveConfirm(ok) {
    const req = get().confirmReq;
    if (!req) return;
    set({ confirmReq: null });
    req.resolve(ok);
  },
}));
