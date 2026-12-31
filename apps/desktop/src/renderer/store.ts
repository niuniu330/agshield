/**
 * 全局状态（zustand，只一个 store——票 02 Q4）。
 * view：chat / market / kb（市场与知识库为内容区整页，左栏保留——票 16 布局）。
 * 本 module 是 renderer 的数据 seam：组件只读快照、只调动作；所有 RPC 调用与写入后的状态刷新都在这里。
 */
import { create } from "zustand";
import {
  applyRowDeltas,
  createUiPrefs,
  deviceSaveParams,
  deviceSaveParamsFromSetting,
  resolveModelConfig,
  type DeviceConfigInput,
} from "@agri/domain";
import { request } from "./rpc";
import {
  createChatController,
  type Attachment,
  type ChatController,
  type ChatSnapshot,
  type Draft,
  type QueuedMessage,
  type SubmitOptions,
  type SubmitResult,
} from "./chat-controller";
import type {
  AppInfo,
  ArchiveScanResult,
  ArchiveStatus,
  CameraFrameResult,
  ConversationRow,
  DeviceAvailability,
  DeviceRole,
  DiagnosisRecentItem,
  IngestedAsset,
  InstalledPack,
  KbCrop,
  KbEntity,
  KbMeta,
  MarketEntry,
  McpServerSetting,
  MemoryBody,
  MemoryItem,
  M2rEventMessage,
  SessionMatch,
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
  /** 记忆确认卡状态（`${sessionId}:${rowId}` → saved / dismissed；rowId 跨会话与重新生成后会复用，必须带会话前缀）。 */
  memCards: Record<string, "saved" | "dismissed">;
  /** 右栏打开的标签与当前标签（折叠右栏会卸载组件，状态放 store 以便恢复）。 */
  paneTabs: string[];
  paneActive: string;
  /** 输入条草稿（含首页 "" 键）：切换会话各自恢复，发送成功后清空。 */
  drafts: Record<string, Draft>;
  /** 搜索命中后要定位并高亮的回合（openSession(id, turnId) 设置）。 */
  focusTurn: { id: string } | null;
  /** Ctrl+K 信号（Sidebar 监听自增以打开会话搜索框）。 */
  sessionSearchNonce: number;
  /** 应用内确认框请求（替代原生 window.confirm：沙箱/失焦窗口下原生框可能不弹或直接返回 false）。 */
  confirmReq: { message: string; okText: string; danger: boolean; resolve: (ok: boolean) => void } | null;

  // actions
  boot(): Promise<void>;
  refreshSessions(): Promise<void>;
  openSession(id: string, turnId?: string): Promise<void>;
  /** 进入新建会话草稿页（不建会话；发送时按草稿选择建会话）。 */
  startNewSession(): void;
  /** 回到诊断首页草稿页（点击左栏品牌）。 */
  goHome(): void;
  setDraftWorkspace(id: string | null): void;
  setDraftPack(id: string): void;
  /** 发送 / 排队 / 回滚统一入口（由聊天控制器拥有状态机）。 */
  submit(text: string, assetIds: string[], opts?: SubmitOptions): Promise<SubmitResult>;
  abort(): Promise<void>;
  /** 删除该回合及之后的行并用原消息重新生成。 */
  regenerate(turnId: string): Promise<void>;
  removeQueued(sessionId: string, id: string): void;
  /** 清除队首失败标记并恢复自动发送。 */
  retryQueued(sessionId: string): void;
  /** 更新某会话（或首页 ""）的输入草稿。 */
  updateDraft(key: string, patch: Partial<Draft>): void;
  addDraftAttachment(key: string, a: Attachment): void;
  removeDraftAttachment(key: string, assetId: string): void;
  clearDraft(key: string): void;
  /** 导出会话为 Markdown（toast 汇报成功/失败）。 */
  exportSession(id: string): Promise<void>;
  renameSession(id: string, title: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  /** 删除工作区（连带其会话与记忆），并同步清理本地会话/记忆缓存。 */
  deleteWorkspace(id: string): Promise<void>;
  setView(v: View): void;
  openSettings(page: string): void;
  closeSettings(): void;
  togglePane(): void;
  setFlyout(f: Flyout): void;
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
  /** 读一次传感器（看板轮询循环调用；store 只落结果）。 */
  setSensorLive(live: SensorLive | { error: string }): void;
  /** 设置页单次读取（结果进 sensorLive 并返回）。 */
  readSensorOnce(workspaceId: string): Promise<void>;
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
  saveSettings(patch: SettingsPatch): Promise<boolean>;
  // 组件通过动作使用 RPC，不直接 import request（renderer 数据 seam）
  ingestImage(p: { dataBase64: string; mimeType?: string; name?: string }): Promise<IngestedAsset>;
  grabCameraFrame(workspaceId: string): Promise<CameraFrameResult>;
  readSensorLive(workspaceId: string | null): Promise<SensorLive | { error: string }>;
  loadRecentDiagnoses(workspaceId?: string | null): Promise<DiagnosisRecentItem[]>;
  createWorkspace(p: { name: string; province: string; address?: string }): Promise<Workspace>;
  searchSessions(query: string): Promise<SessionMatch[]>;
  previewWorkspaceDelete(id: string): Promise<{ sessions: number; memories: number }>;
  testModel(p: { baseUrl: string; apiKey: string; model: string }): Promise<{ ok: boolean; latencyMs: number; message: string }>;
  testMcpServer(server: McpServerSetting): Promise<{ ok: boolean; message: string }>;
  installPackFromDir(): Promise<{ ok: boolean; message: string; pack?: InstalledPack }>;
  installPackFromGit(url: string): Promise<{ ok: boolean; message: string; pack?: InstalledPack }>;
  uninstallPack(id: string): Promise<{ ok: boolean; message: string }>;
  createMemory(p: {
    workspaceId: string | null;
    crop: string;
    title: string;
    brief: string;
    body: MemoryBody;
    sourceSessionId?: string;
    rowId?: number;
  }): Promise<MemoryItem>;
  updateMemory(p: { id: string; title: string; brief: string; body: MemoryBody }): Promise<MemoryItem>;
  deleteMemory(id: string): Promise<void>;
  clearWorkspaceMemories(workspaceId: string): Promise<void>;
  dismissMemory(sessionId: string, rowId: number): Promise<void>;
  scanArchiveDir(): Promise<ArchiveScanResult>;
  rescanArchive(): Promise<ArchiveScanResult>;
  addArchiveFiles(): Promise<ArchiveScanResult>;
  removeArchiveDoc(docId: string): Promise<ArchiveStatus>;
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
/** 聊天控制器（模块级单例）：store 动作委托它，状态变化经 syncChatState 回写。 */
let chatController: ChatController | null = null;
const chat = (): ChatController => {
  if (!chatController) throw new Error("聊天控制器尚未就绪");
  return chatController;
};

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
  kbCrop: "rice",
  kbByCrop: {},
  sensorLive: null,
  dashWorkspaceId: null,
  sessionDevices: { sensor: false, camera: false },
  deviceWorkspaces: [],
  toast: null,
  // 右栏看板默认收起：点标题栏的「展开右栏」键才拉出（ZCode 侧栏同理）
  paneCollapsed: true,
  drafts: {},
  focusTurn: null,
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
  async openSession(id: string, turnId?: string) {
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
        ...(seq === openSessionSeq ? { sessionDevices: res.devices ?? { sensor: false, camera: false }, focusTurn: turnId ? { id: turnId } : null } : {}),
      };
    });
    chatController?.onStatus(id, res.status ?? "idle");
    get().refreshSessions().catch(() => undefined);
  },
  goHome() {
    ++openSessionSeq;
    set({ view: "chat", flyout: null, activeSessionId: null, focusTurn: null, sessionDevices: { sensor: false, camera: false } });
  },
  startNewSession() {
    set((s) => ({
      view: "chat",
      flyout: null,
      activeSessionId: null,
      focusTurn: null,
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
  async submit(text, assetIds, opts) {
    return await chat().submit(text, assetIds, opts);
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
  removeQueued(sessionId, id) {
    chat().removeQueued(sessionId, id);
  },
  retryQueued(sessionId) {
    chat().retryQueued(sessionId);
  },
  updateDraft(key, patch) {
    chat().updateDraft(key, patch);
  },
  addDraftAttachment(key, a) {
    chat().addDraftAttachment(key, a);
  },
  removeDraftAttachment(key, assetId) {
    chat().removeDraftAttachment(key, assetId);
  },
  clearDraft(key) {
    chat().clearDraft(key);
  },
  async exportSession(id: string) {
    try {
      const r = await request("session.export", { id });
      if (!r.path) return;
      const details = [];
      if (r.images > 0) details.push(`含 ${r.images} 张图片`);
      if (r.missing !== undefined && r.missing > 0) details.push(`缺少 ${r.missing} 张原图`);
      get().showToast(`已导出${details.length > 0 ? `（${details.join("，")}）` : ""}：${r.path}`);
    } catch (err) {
      get().showToast("导出失败，" + (err instanceof Error ? err.message : String(err)));
    }
  },
  async renameSession(id: string, title: string) {
    await request("session.rename", { id, title });
    get().refreshSessions().catch(() => undefined);
  },
  async deleteSession(id: string) {
    await request("session.delete", { id });
    chat().forgetSession(id);
    set((s) => {
      const bySession = { ...s.bySession };
      delete bySession[id];
      const drafts = { ...s.drafts };
      delete drafts[id];
      const memCards = { ...s.memCards };
      for (const key of Object.keys(memCards)) {
        if (key.startsWith(`${id}:`)) delete memCards[key];
      }
      return { bySession, drafts, memCards, activeSessionId: s.activeSessionId === id ? null : s.activeSessionId, focusTurn: s.focusTurn?.id && s.activeSessionId === id ? null : s.focusTurn };
    });
    get().refreshSessions().catch(() => undefined);
  },
  async deleteWorkspace(id: string) {
    const gone = new Set(get().sessions.filter((x) => x.workspaceId === id).map((x) => x.id));
    await request("workspace.delete", { id });
    chat().forgetSessions(gone);
    set((s) => {
      const bySession = { ...s.bySession };
      for (const sid of gone) delete bySession[sid];
      const drafts = { ...s.drafts };
      for (const sid of gone) delete drafts[sid];
      const memCards = { ...s.memCards };
      for (const key of Object.keys(memCards)) {
        if (gone.has(key.split(":")[0] ?? "")) delete memCards[key];
      }
      return {
        sessions: s.sessions.filter((x) => x.workspaceId !== id),
        workspaces: s.workspaces.filter((w) => w.id !== id),
        memories: s.memories.filter((m) => m.workspaceId !== id),
        bySession,
        drafts,
        memCards,
        activeSessionId: s.activeSessionId && gone.has(s.activeSessionId) ? null : s.activeSessionId,
        // 看板所选田块被删 → 回到跟随当前会话（票 43）
        dashWorkspaceId: s.dashWorkspaceId === id ? null : s.dashWorkspaceId,
        draftWorkspaceId: s.draftWorkspaceId === id ? null : s.draftWorkspaceId,
      };
    });
    await Promise.all([get().refreshWorkspaces(), get().refreshSessions(), get().refreshMemories(), get().refreshDeviceWorkspaces()]).catch(() => undefined);
  },
  setView(v) {
    // 显隐全部由组件级条件渲染负责；此前这里还切 body 类，
    // 但 openSession 直接改 view 绕过本方法，残留 body.market-open 会把中栏藏成白屏
    set({ view: v, flyout: null, focusTurn: null });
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
    set((s) => ({ kbByCrop: { ...s.kbByCrop, [target]: data } }));
  },
  async selectKbCrop(crop) {
    // 立即切换视图；若已有该作物缓存先展示缓存，再从后端刷新（不阻塞切换，也不清空其他分区）。
    set({ kbCrop: crop });
    await get().refreshKb(crop);
  },
  setDashWorkspace(id) {
    set({ dashWorkspaceId: id, sensorLive: null });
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
  setSensorLive(live) {
    set({ sensorLive: live });
  },
  /** 读一次传感器（设置页「读取一次」用），结果落到 sensorLive。 */
  async readSensorOnce(workspaceId: string): Promise<void> {
    set({ sensorLive: await get().readSensorLive(workspaceId) });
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
    const r = await request("device.save", deviceSaveParamsFromSetting(server, !server.enabled));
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
    try {
      const next = await request("settings.set", { patch });
      set({ settings: next });
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },
  async ingestImage(p) {
    return await request("asset.ingestImage", p);
  },
  async grabCameraFrame(workspaceId) {
    return await request("device.cameraFrame", { workspaceId });
  },
  async readSensorLive(workspaceId) {
    try {
      return await request("device.sensorLive", { workspaceId });
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  },
  async loadRecentDiagnoses(workspaceId) {
    return await request("diagnosis.recent", { workspaceId });
  },
  async createWorkspace(p) {
    const created = await request("workspace.create", p);
    await get().refreshWorkspaces();
    return created;
  },
  async searchSessions(query) {
    return await request("session.search", { query });
  },
  async previewWorkspaceDelete(id) {
    return await request("workspace.deletePreview", { id });
  },
  async testModel(p) {
    return await request("model.test", p);
  },
  async testMcpServer(server) {
    return await request("mcp.test", { server });
  },
  async installPackFromDir() {
    const r = await request("pack.installFromDir");
    if (r.ok) await get().refreshPacks();
    return r;
  },
  async installPackFromGit(url) {
    const r = await request("pack.installFromGit", { url });
    if (r.ok) await get().refreshPacks();
    return r;
  },
  async uninstallPack(id) {
    const r = await request("pack.uninstall", { id });
    if (r.ok) await get().refreshPacks();
    return r;
  },
  async createMemory(p) {
    const item = await request("memory.create", p);
    await get().refreshMemories();
    return item;
  },
  async updateMemory(p) {
    const item = await request("memory.update", p);
    await get().refreshMemories();
    return item;
  },
  async deleteMemory(id) {
    await request("memory.delete", { id });
    await get().refreshMemories();
  },
  async clearWorkspaceMemories(workspaceId) {
    await request("memory.clearWorkspace", { workspaceId });
    await get().refreshMemories();
  },
  async dismissMemory(sessionId, rowId) {
    await request("memory.dismiss", { sessionId, rowId });
  },
  async scanArchiveDir() {
    const r = await request("archive.scanDir");
    await get().refreshArchive();
    return r;
  },
  async rescanArchive() {
    const r = await request("archive.rescan");
    await get().refreshArchive();
    return r;
  },
  async addArchiveFiles() {
    const r = await request("archive.addFiles");
    await get().refreshArchive();
    return r;
  },
  async removeArchiveDoc(docId) {
    const archive = await request("archive.removeDoc", { docId });
    set({ archive });
    return archive;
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
        chatController?.onStatus(evt.sessionId, evt.status);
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

/** 把聊天控制器的草稿 / 队列镜像回 store（组件只读 store 快照）。 */
function syncChatState(snap: ChatSnapshot): void {
  useStore.setState((s) => {
    const bySession = { ...s.bySession };
    for (const id of Object.keys(bySession)) {
      const queue = snap.queues[id] ?? [];
      if (bySession[id]!.queue !== queue) bySession[id] = { ...bySession[id]!, queue };
    }
    return { drafts: snap.drafts, bySession };
  });
}

chatController = createChatController({
  transport: {
    createSession: (p) => request("session.create", p),
    sendMessage: (p) => request("session.send", p),
    deleteSession: (id) =>
      request("session.delete", { id }).then(() => undefined),
  },
  getContext: () => {
    const s = useStore.getState();
    return {
      activeSessionId: s.activeSessionId,
      draftWorkspaceId: s.draftWorkspaceId,
      draftPackId: s.draftPackId || preferredPackId(s.packs),
      modelConfigured: Boolean(s.settings && resolveModelConfig({ model: s.settings.model })),
      statusOf: (id) => s.bySession[id]?.status ?? "idle",
    };
  },
  openSession: (id) => useStore.getState().openSession(id),
  onSessionRollback: (id) => {
    useStore.setState((st) => {
      const bySession = { ...st.bySession };
      delete bySession[id];
      return {
        activeSessionId: st.activeSessionId === id ? null : st.activeSessionId,
        bySession,
        sessions: st.sessions.filter((x) => x.id !== id),
      };
    });
  },
  refreshSessions: () => {
    void useStore.getState().refreshSessions().catch(() => undefined);
  },
  openSettings: (page) => useStore.getState().openSettings(page),
  showToast: (msg) => useStore.getState().showToast(msg),
  onChange: () => {
    if (chatController) syncChatState(chatController.snapshot());
  },
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
