/**
 * 全局状态（zustand，只一个 store——票 02 Q4）。
 * view：chat / market / kb（市场与知识库为内容区整页，左栏保留——票 16 布局）。
 */
import { create } from "zustand";
import { request } from "./rpc";
import type {
  AppInfo,
  ArchiveScanResult,
  ArchiveStatus,
  ConversationRow,
  DetectorStatus,
  InstalledPack,
  KbEntity,
  MarketEntry,
  MemoryItem,
  ModelConfig,
  RowDelta,
  RowTransport,
  SessionSummary,
  SettingsDoc,
  SensorLive,
  Workspace,
} from "@agri/domain";

export type View = "chat" | "market" | "kb";
export type Flyout = "session" | "workspace" | null;

export interface Attachment {
  assetId: string;
  mimeType: string;
  kind: "image" | "camera" | "sensor";
  detection?: { boxes: number };
}

interface PendingConfirm {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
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
  detector: DetectorStatus | null;
  archive: ArchiveStatus | null;
  kbEntities: KbEntity[];
  sensorLive: SensorLive | { error: string } | null;
  pendingConfirm: PendingConfirm | null;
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
  refreshKb(): Promise<void>;
  refreshSensor(): Promise<void>;
  refreshFootprints(): Promise<void>;
  saveSettings(patch: Partial<SettingsDoc>): Promise<void>;
  handleEvent(evt: Record<string, unknown>): void;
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
  detector: null,
  archive: null,
  kbEntities: [],
  sensorLive: null,
  pendingConfirm: null,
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
    get().refreshKb().catch(() => undefined);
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
  async refreshKb() {
    set({ kbEntities: await request<KbEntity[]>("kb.entities") });
  },
  async refreshSensor() {
    try {
      set({ sensorLive: await request<SensorLive | { error: string }>("device.sensorLive") });
    } catch (err) {
      set({ sensorLive: { error: err instanceof Error ? err.message : String(err) } });
    }
  },
  async refreshFootprints() {
    // 诊断足迹由调用方直接 request("diagnosis.recent")；此处留空保持接口完整
  },
  async saveSettings(patch) {
    const next = await request<SettingsDoc>("settings.set", { patch });
    set({ settings: next });
  },
  handleEvent(evt) {
    const type = evt["type"] as string;
    switch (type) {
      case "rows": {
        const sessionId = evt["sessionId"] as string;
        const transport = evt["transport"] as RowTransport;
        set((s) => {
          let current = s.rows[sessionId] ?? [];
          if (transport.mode === "snapshot") {
            current = transport.rows;
          } else {
            for (const d of transport.deltas as RowDelta[]) {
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
        set((s) => ({ sessionStatus: { ...s.sessionStatus, [evt["sessionId"] as string]: evt["status"] as "idle" | "streaming" | "error" } }));
        break;
      }
      case "usage": {
        const sessionId = evt["sessionId"] as string;
        const usage = evt["usage"] as { promptTokens: number };
        const contextWindow = evt["contextWindow"] as number;
        set((s) => ({ lastUsage: { ...s.lastUsage, [sessionId]: { promptTokens: usage.promptTokens, contextWindow } } }));
        if (contextWindow > 0 && usage.promptTokens / contextWindow > 0.8) {
          set((s) => ({ usageWarnings: { ...s.usageWarnings, [sessionId]: Date.now() } }));
        }
        break;
      }
      case "agent": {
        set({ agentStatus: evt["status"] as "starting" | "ready" | "restarting" | "failed", agentMessage: evt["message"] as string | undefined });
        break;
      }
      case "mcp": {
        set((s) => ({ mcpStatus: { ...s.mcpStatus, [evt["serverId"] as string]: { status: evt["status"] as string, message: evt["message"] as string | undefined } } }));
        break;
      }
      case "tool.confirm": {
        set({
          pendingConfirm: {
            sessionId: evt["sessionId"] as string,
            toolCallId: evt["toolCallId"] as string,
            toolName: evt["toolName"] as string,
            args: (evt["args"] as Record<string, unknown>) ?? {},
          },
        });
        break;
      }
      case "detector": {
        set({ detector: evt["status"] as DetectorStatus });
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

export type { ModelConfig };
