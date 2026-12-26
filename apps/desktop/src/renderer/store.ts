/**
 * 全局状态（zustand，只一个 store——票 02 Q4）。
 * view：chat / market / kb（市场与知识库为内容区整页，左栏保留——票 16 布局）。
 */
import { create } from "zustand";
import { request } from "./rpc";
import type {
  AppInfo,
  ArchiveStatus,
  ConversationRow,
  InstalledPack,
  KbEntity,
  KbCrop,
  KbMeta,
  MarketEntry,
  MemoryItem,
  M2rEventMessage,
  SessionSummary,
  SettingsDoc,
  SensorLive,
  Workspace,
} from "@agri/domain";
import { KB_CROPS } from "@agri/domain";

export type View = "chat" | "market" | "kb";
export type Flyout = "session" | "workspace" | null;

/** 官方知识库三方作物分区的展示名（与 pack.json 的 crop 文案一致，用于切换器与标题）。 */
export const KB_CROP_LABELS: Record<KbCrop, string> = { rice: "水稻", wheat: "小麦", maize: "玉米" };

/**
 * 从会话绑定的作物包解析官方知识库分区：优先已校验的 knowledgePointer，其次按 crop 文案/代码映射。
 * 无法识别（第三方包 / 自由文案）返回 null —— 不假装有官方分区。
 */
export function cropOfPack(pack: Pick<InstalledPack, "crop" | "knowledgePointer"> | null | undefined): KbCrop | null {
  if (!pack) return null;
  const pointer = pack.knowledgePointer;
  if (typeof pointer === "string" && (KB_CROPS as readonly string[]).includes(pointer)) return pointer as KbCrop;
  const raw = pack.crop.trim().toLowerCase();
  if ((KB_CROPS as readonly string[]).includes(raw)) return raw as KbCrop;
  if (raw === "水稻") return "rice";
  if (raw === "小麦") return "wheat";
  if (raw === "玉米") return "maize";
  return null;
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

interface Store {
  booted: boolean;
  appInfo: AppInfo | null;
  agentStatus: "starting" | "ready" | "restarting" | "failed";
  agentMessage?: string;
  mcpStatus: Record<string, { status: string; message?: string }>;
  settings: SettingsDoc | null;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  rows: Record<string, ConversationRow[]>;
  sessionStatus: Record<string, "idle" | "streaming" | "error">;
  /** 最近一轮用量（composer 上下文圆环，票 05）。 */
  lastUsage: Record<string, { promptTokens: number; contextWindow: number }>;
  usageWarnings: Record<string, number>;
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
  toast: string | null;
  /** 右栏工作台折叠（组件级卸载——窗控与折叠按钮随所有权迁移，参照 ZCode）。 */
  paneCollapsed: boolean;
  /** composer 附件条（摄像头抓帧与右栏共用）。 */
  attachments: Attachment[];
  /** 记忆确认卡状态（rowId → saved / dismissed）。 */
  memCards: Record<number, "saved" | "dismissed">;
  /** 右栏打开的标签与当前标签（折叠右栏会卸载组件，状态放 store 以便恢复）。 */
  paneTabs: string[];
  paneActive: string;
  /** Ctrl+K 信号（Sidebar 监听自增以打开会话搜索框）。 */
  sessionSearchNonce: number;

  // actions
  boot(): Promise<void>;
  refreshSessions(): Promise<void>;
  openSession(id: string): Promise<void>;
  newSession(workspaceId: string | null, cropPackId: string): Promise<void>;
  send(text: string, assetIds: string[]): Promise<void>;
  abort(): Promise<void>;
  renameSession(id: string, title: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  setView(v: View): void;
  openSettings(page: string): void;
  closeSettings(): void;
  togglePane(): void;
  setFlyout(f: Flyout): void;
  addAttachment(a: Attachment): void;
  removeAttachment(assetId: string): void;
  clearAttachments(): void;
  setMemCard(rowId: number, state: "saved" | "dismissed"): void;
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
  refreshSensor(): Promise<void>;
  saveSettings(patch: Partial<SettingsDoc>): Promise<void>;
  handleEvent(evt: M2rEventMessage): void;
  showToast(msg: string): void;
}

/** toast 计时器（模块级：连续 toast 时旧计时器不能提前清掉新 toast）。 */
let toastTimer: ReturnType<typeof setTimeout> | null = null;

/** 界面偏好（字号/显示开关）：localStorage 持久化，不走后端。 */
export const uiPrefs = {
  get(key: string, fallback: string): string {
    try {
      return localStorage.getItem(`agri.ui.${key}`) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`agri.ui.${key}`, value);
    } catch {
      /* 忽略 */
    }
  },
};

export const useStore = create<Store>((set, get) => ({
  booted: false,
  appInfo: null,
  agentStatus: "starting",
  mcpStatus: {},
  settings: null,
  sessions: [],
  activeSessionId: null,
  rows: {},
  sessionStatus: {},
  lastUsage: {},
  usageWarnings: {},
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
  toast: null,
  // 右栏看板默认收起：点标题栏的「展开右栏」键才拉出（ZCode 侧栏同理）
  paneCollapsed: true,
  attachments: [],
  memCards: {},
  paneTabs: ["dash", "kb"],
  paneActive: "dash",
  sessionSearchNonce: 0,

  async boot() {
    const appInfo = await request<AppInfo>("app.info");
    const settings = await request<SettingsDoc>("settings.get");
    const [sessions, workspaces, packs, market] = await Promise.all([
      request<SessionSummary[]>("session.list"),
      request<Workspace[]>("workspace.list"),
      request<InstalledPack[]>("pack.list"),
      request<MarketEntry[]>("market.list"),
    ]);
    set({ booted: true, appInfo, settings, sessions, workspaces, packs, market, agentStatus: appInfo.agentStatus });
    get().refreshKb(get().kbCrop).catch(() => undefined);
    get().refreshArchive().catch(() => undefined);
  },

  async refreshSessions() {
    set({ sessions: await request<SessionSummary[]>("session.list") });
  },
  async openSession(id: string) {
    const res = await request<{ meta: SessionSummary; rows: ConversationRow[] }>("session.open", { id });
    set((s) => ({
      activeSessionId: id,
      rows: { ...s.rows, [id]: res.rows },
      view: "chat",
      sessionStatus: { ...s.sessionStatus, [id]: "idle" },
    }));
    get().refreshSessions().catch(() => undefined);
  },
  async newSession(workspaceId: string | null, cropPackId: string) {
    const { id } = await request<{ id: string }>("session.create", { workspaceId, cropPackId });
    await get().openSession(id);
    set({ flyout: null });
  },
  async send(text: string, assetIds: string[]) {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    await request("session.send", { sessionId, text, assetIds });
  },
  async abort() {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    await request("session.abort", { sessionId });
  },
  async renameSession(id: string, title: string) {
    await request("session.rename", { id, title });
    get().refreshSessions().catch(() => undefined);
  },
  async deleteSession(id: string) {
    await request("session.delete", { id });
    set((s) => {
      const rows = { ...s.rows };
      delete rows[id];
      return { rows, activeSessionId: s.activeSessionId === id ? null : s.activeSessionId };
    });
    get().refreshSessions().catch(() => undefined);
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
    set((s) => ({ paneCollapsed: !s.paneCollapsed }));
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
  setMemCard(rowId, state) {
    set((s) => ({ memCards: { ...s.memCards, [rowId]: state } }));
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
    set({ workspaces: await request<Workspace[]>("workspace.list") });
  },
  async refreshMemories() {
    set({ memories: await request<MemoryItem[]>("memory.list", { workspaceId: null }) });
  },
  async refreshPacks() {
    set({ packs: await request<InstalledPack[]>("pack.list") });
  },
  async refreshArchive() {
    set({ archive: await request<ArchiveStatus>("archive.status") });
  },
  async refreshKb(crop) {
    const target = crop ?? get().kbCrop;
    const [entities, meta] = await Promise.all([
      request<KbEntity[]>("kb.entities", { crop: target }),
      request<KbMeta>("kb.meta", { crop: target }),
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
  async refreshSensor() {
    try {
      set({ sensorLive: await request<SensorLive | { error: string }>("device.sensorLive") });
    } catch (err) {
      set({ sensorLive: { error: err instanceof Error ? err.message : String(err) } });
    }
  },
  async saveSettings(patch) {
    const next = await request<SettingsDoc>("settings.set", { patch });
    set({ settings: next });
  },
  handleEvent(evt) {
    switch (evt.type) {
      case "rows": {
        const { sessionId, transport } = evt;
        set((s) => {
          let current = s.rows[sessionId] ?? [];
          if (transport.mode === "snapshot") {
            current = transport.rows;
          } else {
            for (const d of transport.deltas) {
              if (d.op === "appended") {
                current = [...current, d.row];
              } else {
                current = current.map((r) => (r.rowId === d.row.rowId ? d.row : r));
              }
            }
          }
          return { rows: { ...s.rows, [sessionId]: current } };
        });
        break;
      }
      case "session.status": {
        set((s) => ({ sessionStatus: { ...s.sessionStatus, [evt.sessionId]: evt.status } }));
        break;
      }
      case "usage": {
        const { sessionId, usage, contextWindow } = evt;
        set((s) => ({ lastUsage: { ...s.lastUsage, [sessionId]: { promptTokens: usage.promptTokens, contextWindow } } }));
        if (contextWindow > 0 && usage.promptTokens / contextWindow > 0.8) {
          set((s) => ({ usageWarnings: { ...s.usageWarnings, [sessionId]: Date.now() } }));
        }
        break;
      }
      case "agent": {
        set({ agentStatus: evt.status, agentMessage: evt.message });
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
}));
