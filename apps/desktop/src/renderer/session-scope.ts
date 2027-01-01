/**
 * 会话作用域 module（renderer，纯 TS）：按 sessionId 聚合的全部渲染态与生命周期动作的唯一归属。
 * - bySession（rows / status / usage）、memCards（按会话前缀隔离）、focusTurn；
 * - 打开、遗忘（单会话删除 / 工作区级联删除 / 首条建会话失败回滚）、行增量、状态与用量事件都从这里更新；
 * - store 只把动作转接过来；chatController 的草稿/队列仍由自己的 module 管，通过 forget 回调同步。
 * 纯函数形态便于在无 React 环境下直接测试。
 */
import { applyRowDeltas, type ConversationRow, type RowDelta } from "@agri/domain";

export type MemCardState = "saved" | "dismissed";
export type SessionStatus = "idle" | "streaming" | "error";

export interface SessionView {
  rows: ConversationRow[];
  status: SessionStatus;
  usage?: { promptTokens: number; contextWindow: number };
}

export interface SessionScopeState {
  bySession: Record<string, SessionView>;
  memCards: Record<string, MemCardState>;
  focusTurn: { id: string } | null;
}

export interface SessionOpenPayload {
  rows: ConversationRow[];
  status?: SessionStatus;
  lastUsage?: { promptTokens: number; contextWindow: number } | null;
  memoryCards?: Record<string, MemCardState>;
}

export type RowsTransport = { mode: "snapshot"; rows: ConversationRow[] } | { mode: "deltas"; deltas: RowDelta[] };

const EMPTY_VIEW: SessionView = { rows: [], status: "idle" };

export function emptySessionScope(): SessionScopeState {
  return { bySession: {}, memCards: {}, focusTurn: null };
}

/** 记忆确认卡键：rowId 跨会话与重新生成后会复用，必须带会话前缀。 */
export function memCardKey(sessionId: string, rowId: number): string {
  return `${sessionId}:${rowId}`;
}

/** 打开会话：写入 rows/status/usage、以主进程持久化记录重置该会话的确认卡状态；latest 时置焦点回合。 */
export function scopeOpen(
  state: SessionScopeState,
  sessionId: string,
  payload: SessionOpenPayload,
  opts: { latest: boolean; turnId?: string },
): SessionScopeState {
  const prev = state.bySession[sessionId];
  const next: SessionView = {
    rows: payload.rows,
    status: payload.status ?? prev?.status ?? "idle",
    usage: payload.lastUsage ?? undefined,
  };
  const memCards = { ...state.memCards };
  for (const key of Object.keys(memCards)) {
    if (key.slice(0, key.lastIndexOf(":")) === sessionId) delete memCards[key];
  }
  for (const [rowId, s] of Object.entries(payload.memoryCards ?? {})) {
    memCards[memCardKey(sessionId, Number(rowId))] = s;
  }
  return {
    bySession: { ...state.bySession, [sessionId]: next },
    memCards,
    focusTurn: opts.latest ? (opts.turnId ? { id: opts.turnId } : null) : state.focusTurn,
  };
}

export function scopeRows(state: SessionScopeState, sessionId: string, transport: RowsTransport): SessionScopeState {
  const cur = state.bySession[sessionId] ?? EMPTY_VIEW;
  const rows = transport.mode === "snapshot" ? transport.rows : applyRowDeltas(cur.rows, transport.deltas);
  return { ...state, bySession: { ...state.bySession, [sessionId]: { ...cur, rows } } };
}

export function scopeStatus(state: SessionScopeState, sessionId: string, status: SessionStatus): SessionScopeState {
  const cur = state.bySession[sessionId] ?? EMPTY_VIEW;
  return { ...state, bySession: { ...state.bySession, [sessionId]: { ...cur, status } } };
}

export function scopeUsage(state: SessionScopeState, sessionId: string, usage: { promptTokens: number; contextWindow: number }): SessionScopeState {
  const cur = state.bySession[sessionId] ?? EMPTY_VIEW;
  return { ...state, bySession: { ...state.bySession, [sessionId]: { ...cur, usage } } };
}

/**
 * 遗忘一组会话（单会话删除 / 工作区级联 / 首条建会话失败回滚）：
 * 删 bySession 与 memCards；activeSessionId 在其中则清空并清焦点回合。
 */
export function scopeForget(
  state: SessionScopeState,
  ids: ReadonlyArray<string>,
  activeSessionId: string | null,
): { state: SessionScopeState; activeSessionId: string | null } {
  if (ids.length === 0) return { state, activeSessionId };
  const gone = new Set(ids);
  const bySession = { ...state.bySession };
  for (const id of gone) delete bySession[id];
  const memCards = { ...state.memCards };
  for (const key of Object.keys(memCards)) {
    if (gone.has(key.slice(0, key.lastIndexOf(":")))) delete memCards[key];
  }
  const activeGone = activeSessionId !== null && gone.has(activeSessionId);
  return {
    state: {
      bySession,
      memCards,
      focusTurn: activeGone ? null : state.focusTurn,
    },
    activeSessionId: activeGone ? null : activeSessionId,
  };
}

export function scopeSetMemCard(state: SessionScopeState, sessionId: string, rowId: number, value: MemCardState): SessionScopeState {
  return { ...state, memCards: { ...state.memCards, [memCardKey(sessionId, rowId)]: value } };
}

export function scopeClearFocus(state: SessionScopeState): SessionScopeState {
  return state.focusTurn === null ? state : { ...state, focusTurn: null };
}
