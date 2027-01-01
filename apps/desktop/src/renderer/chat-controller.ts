/**
 * 聊天发送 / 排队控制器（renderer，纯 TS）：发送、排队、自动出队、失败重试、首条建会话回滚与 awaitingStream 的唯一归属，
 * 以及草稿附件 intake（选图 / 粘贴·拖拽图片文件 → 上限与错误提示的唯一动作）。
 * 注入 transport / 时钟 / 宿主回调，可在无 React 环境下直接测；Chat.tsx 与快捷键只订阅状态与触发动作。
 */
import { attachToDraft, filterImageFiles, imageAttachments, MAX_ATTACHMENTS, MAX_ATTACHMENTS_MESSAGE } from "./draft-intake";
export interface Attachment {
  assetId: string;
  mimeType: string;
  kind: "image" | "camera" | "sensor";
}

export interface QueuedMessage {
  id: string;
  text: string;
  assetIds: string[];
  /** 发送失败标记：暂停队列自动发送，等用户点重试。 */
  failed?: boolean;
}

export interface Draft {
  text: string;
  attachments: Attachment[];
}

export const EMPTY_DRAFT: Draft = { text: "", attachments: [] };

export type SessionStatus = "idle" | "streaming" | "error";

export interface ChatSnapshot {
  drafts: Record<string, Draft>;
  queues: Record<string, QueuedMessage[]>;
}

export interface ChatContext {
  activeSessionId: string | null;
  draftWorkspaceId: string | null;
  /** 已解析的当前 / 默认作物包 id（无可用包为空串）。 */
  draftPackId: string;
  modelConfigured: boolean;
  statusOf(sessionId: string): SessionStatus;
}

export interface ChatTransport {
  createSession(p: { workspaceId: string | null; cropPackId: string }): Promise<{ id: string }>;
  sendMessage(p: { sessionId: string; text: string; assetIds: string[] }): Promise<{ turnId: string }>;
  deleteSession(id: string): Promise<void>;
}

export interface PickedAssets {
  assets: Array<{ assetId: string; mimeType: string }>;
  errors: string[];
}

export interface AttachFilesResult {
  added: Attachment[];
  error?: string;
}

export interface ChatControllerDeps {
  transport: ChatTransport;
  getContext(): ChatContext;
  openSession(id: string): Promise<void>;
  /** 首条建会话后发送失败：清理刚建的会话（store 侧）。 */
  onSessionRollback(id: string): void;
  refreshSessions(): void;
  openSettings(page: string): void;
  showToast(msg: string): void;
  onChange(): void;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** 选图并入库（生产：系统选图对话框 + transcode + ingest）；返回逐文件结果与错误。 */
  pickImages(): Promise<PickedAssets>;
  /** 把浏览器文件入库（生产：读字节 + ingest）；返回成功项与错误。 */
  ingestFiles(files: File[]): Promise<PickedAssets>;
}

export interface SubmitOptions {
  draftKey?: string;
  fromComposer?: boolean;
}

export interface SubmitResult {
  status: "sent" | "queued" | "blocked" | "noop" | "error";
  turnId?: string;
  error?: string;
}

export interface ChatController {
  /** 稳定快照引用（仅状态变化时更新），可直接传给 useSyncExternalStore。 */
  snapshot(): ChatSnapshot;
  subscribe(listener: () => void): () => void;
  submit(text: string, assetIds: string[], opts?: SubmitOptions): Promise<SubmitResult>;
  updateDraft(key: string, patch: Partial<Draft>): void;
  addDraftAttachment(key: string, a: Attachment): void;
  removeDraftAttachment(key: string, assetId: string): void;
  clearDraft(key: string): void;
  /** 选图并挂到草稿：上限、入库错误提示与去重都在这一动作内。 */
  attachPickedImages(key: string): Promise<AttachFilesResult>;
  /** 粘贴 / 拖入的图片文件挂到草稿：只收图片，超限按剩余额度截断并提示。 */
  attachFiles(key: string, files: File[]): Promise<AttachFilesResult>;
  removeQueued(sessionId: string, id: string): void;
  retryQueued(sessionId: string): void;
  onStatus(sessionId: string, status: SessionStatus): void;
  forgetSession(sessionId: string): void;
  forgetSessions(sessionIds: Iterable<string>): void;
}

const AWAITING_FALLBACK_MS = 1500;
const AUTO_DEQUEUE_MS = 500;

export function createChatController(deps: ChatControllerDeps): ChatController {
  let drafts: Record<string, Draft> = {};
  let queues: Record<string, QueuedMessage[]> = {};
  let snapshot: ChatSnapshot = { drafts, queues };
  const listeners = new Set<() => void>();
  const awaiting = new Map<string, boolean>();
  const awaitingTimers = new Map<string, unknown>();
  const autoTimers = new Map<string, unknown>();
  let sending = false;
  let queueSeq = 0;

  const notify = (): void => {
    snapshot = { drafts, queues };
    deps.onChange();
    for (const listener of listeners) listener();
  };

  const clearTimer = (timers: Map<string, unknown>, key: string): void => {
    const handle = timers.get(key);
    if (handle === undefined) return;
    timers.delete(key);
    deps.clearTimeout(handle);
  };

  const clearAwaiting = (sessionId: string): void => {
    clearTimer(awaitingTimers, sessionId);
    if (awaiting.get(sessionId)) {
      awaiting.delete(sessionId);
      notify();
    }
  };

  const markAwaiting = (sessionId: string): void => {
    clearTimer(awaitingTimers, sessionId);
    awaiting.set(sessionId, true);
    const handle = deps.setTimeout(() => {
      awaitingTimers.delete(sessionId);
      if (!awaiting.get(sessionId)) return;
      awaiting.delete(sessionId);
      notify();
      scheduleAuto(sessionId);
    }, AWAITING_FALLBACK_MS);
    awaitingTimers.set(sessionId, handle);
  };

  const clearDraftInternal = (key: string): void => {
    if (!drafts[key]) return;
    const next = { ...drafts };
    delete next[key];
    drafts = next;
  };

  const updateDraftInternal = (key: string, patch: Partial<Draft>): void => {
    drafts = { ...drafts, [key]: { ...EMPTY_DRAFT, ...drafts[key], ...patch } };
  };

  const enqueueInternal = (sessionId: string, text: string, assetIds: string[]): void => {
    const item: QueuedMessage = {
      id: `q_${deps.now()}_${queueSeq++}_${Math.random().toString(36).slice(2, 7)}`,
      text,
      assetIds,
    };
    queues = { ...queues, [sessionId]: [...(queues[sessionId] ?? []), item] };
  };

  const sendToSession = async (sessionId: string, text: string, assetIds: string[]): Promise<{ turnId: string }> =>
    await deps.transport.sendMessage({ sessionId, text, assetIds });

  function scheduleAuto(sessionId: string): void {
    if (autoTimers.has(sessionId)) return;
    const ctx = deps.getContext();
    const first = queues[sessionId]?.[0];
    if (
      ctx.statusOf(sessionId) !== "idle" ||
      !first ||
      first.failed ||
      !ctx.modelConfigured ||
      awaiting.get(sessionId) === true ||
      sending
    ) {
      return;
    }
    const handle = deps.setTimeout(() => {
      autoTimers.delete(sessionId);
      const current = deps.getContext();
      const next = queues[sessionId]?.[0];
      if (
        !next ||
        next.failed ||
        awaiting.get(sessionId) === true ||
        sending ||
        current.statusOf(sessionId) !== "idle" ||
        !current.modelConfigured
      ) {
        return;
      }
      queues = { ...queues, [sessionId]: (queues[sessionId] ?? []).slice(1) };
      notify();
      markAwaiting(sessionId);
      sending = true;
      void sendToSession(sessionId, next.text, next.assetIds)
        .then(() => {
          deps.refreshSessions();
        })
        .catch((err: unknown) => {
          // 发送失败：消息回到队首并标记失败，暂停自动发送等用户重试
          queues = { ...queues, [sessionId]: [{ ...next, failed: true }, ...(queues[sessionId] ?? [])] };
          clearAwaiting(sessionId);
          sending = false;
          deps.showToast(err instanceof Error ? err.message : String(err));
          notify();
        })
        .finally(() => {
          sending = false;
        });
    }, AUTO_DEQUEUE_MS);
    autoTimers.set(sessionId, handle);
  }

  const controller: ChatController = {
    snapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async submit(text, assetIds, opts = {}) {
      const { draftKey, fromComposer = false } = opts;
      const msgText = text.trim();
      if (!msgText && assetIds.length === 0) return { status: "noop" };
      const ctx = deps.getContext();
      const activeId = ctx.activeSessionId;
      if (activeId && (ctx.statusOf(activeId) === "streaming" || awaiting.get(activeId) === true)) {
        enqueueInternal(activeId, msgText, assetIds);
        if (fromComposer && draftKey !== undefined) clearDraftInternal(draftKey);
        notify();
        return { status: "queued" };
      }
      if (sending) return { status: "noop" };
      if (!ctx.modelConfigured) {
        deps.openSettings("model");
        return { status: "blocked" };
      }

      const prevAttachments = fromComposer && draftKey !== undefined ? drafts[draftKey]?.attachments ?? [] : [];
      if (fromComposer && draftKey !== undefined) clearDraftInternal(draftKey);
      sending = true;
      let createdId: string | null = null;
      let sessionId = activeId;
      try {
        if (!sessionId) {
          if (!ctx.draftPackId) throw new Error("请先安装作物技能包");
          const created = await deps.transport.createSession({ workspaceId: ctx.draftWorkspaceId, cropPackId: ctx.draftPackId });
          createdId = created.id;
          await deps.openSession(created.id);
          sessionId = created.id;
        }
        markAwaiting(sessionId);
        const res = await sendToSession(sessionId, msgText, assetIds);
        deps.refreshSessions();
        return { status: "sent", turnId: res.turnId };
      } catch (err) {
        if (sessionId) clearAwaiting(sessionId);
        if (createdId) {
          await deps.transport.deleteSession(createdId).catch(() => undefined);
          deps.onSessionRollback(createdId);
        }
        if (fromComposer && draftKey !== undefined) {
          updateDraftInternal(draftKey, { text, attachments: prevAttachments });
        }
        return { status: "error", error: err instanceof Error ? err.message : String(err) };
      } finally {
        sending = false;
        notify();
      }
    },

    updateDraft(key, patch) {
      updateDraftInternal(key, patch);
      notify();
    },
    addDraftAttachment(key, a) {
      const cur = drafts[key] ?? EMPTY_DRAFT;
      const outcome = attachToDraft(cur, [a]);
      if (outcome.error) {
        deps.showToast(outcome.error);
        return;
      }
      drafts = { ...drafts, [key]: outcome.draft };
      notify();
    },
    async attachPickedImages(key) {
      const cur = drafts[key] ?? EMPTY_DRAFT;
      if (cur.attachments.length >= MAX_ATTACHMENTS) {
        deps.showToast(MAX_ATTACHMENTS_MESSAGE);
        return { added: [], error: MAX_ATTACHMENTS_MESSAGE };
      }
      const picked = await deps.pickImages();
      const outcome = attachToDraft(cur, imageAttachments(picked.assets));
      const messages = [...picked.errors, ...(outcome.error ? [outcome.error] : [])];
      const error = messages.length > 0 ? messages.join("；") : undefined;
      if (error) deps.showToast(error);
      if (outcome.added.length > 0 || outcome.draft !== cur) {
        drafts = { ...drafts, [key]: outcome.draft };
        notify();
      }
      return { added: outcome.added, ...(error ? { error } : {}) };
    },
    async attachFiles(key, files) {
      const filtered = filterImageFiles(files);
      if (filtered.error) {
        deps.showToast(filtered.error);
        return { added: [], error: filtered.error };
      }
      if (filtered.images.length === 0) return { added: [] };
      const cur = drafts[key] ?? EMPTY_DRAFT;
      const available = Math.max(0, MAX_ATTACHMENTS - cur.attachments.length);
      const accepted = filtered.images.slice(0, available);
      const overflow = filtered.images.length > available;
      const ingested = await deps.ingestFiles(accepted);
      const outcome = attachToDraft(cur, imageAttachments(ingested.assets));
      const messages = [...ingested.errors, ...(outcome.error ? [outcome.error] : []), ...(overflow ? [MAX_ATTACHMENTS_MESSAGE] : [])];
      const error = messages.length > 0 ? [...new Set(messages)].join("；") : undefined;
      if (error) deps.showToast(error);
      if (outcome.added.length > 0) {
        drafts = { ...drafts, [key]: outcome.draft };
        notify();
      }
      return { added: outcome.added, ...(error ? { error } : {}) };
    },
    removeDraftAttachment(key, assetId) {
      const cur = drafts[key];
      if (!cur) return;
      drafts = { ...drafts, [key]: { ...cur, attachments: cur.attachments.filter((x) => x.assetId !== assetId) } };
      notify();
    },
    clearDraft(key) {
      clearDraftInternal(key);
      notify();
    },
    removeQueued(sessionId, id) {
      const cur = queues[sessionId];
      if (!cur) return;
      queues = { ...queues, [sessionId]: cur.filter((q) => q.id !== id) };
      notify();
    },
    retryQueued(sessionId) {
      const cur = queues[sessionId];
      const first = cur?.[0];
      if (!cur || !first) return;
      queues = { ...queues, [sessionId]: [{ ...first, failed: false }, ...cur.slice(1)] };
      notify();
      scheduleAuto(sessionId);
    },
    onStatus(sessionId, status) {
      if (status === "streaming" || status === "error") {
        clearAwaiting(sessionId);
        clearTimer(autoTimers, sessionId);
      }
      if (status === "idle") scheduleAuto(sessionId);
      else clearTimer(autoTimers, sessionId);
    },
    forgetSession(sessionId) {
      clearTimer(awaitingTimers, sessionId);
      clearTimer(autoTimers, sessionId);
      awaiting.delete(sessionId);
      if (!(sessionId in drafts) && !(sessionId in queues)) return;
      const nextDrafts = { ...drafts };
      delete nextDrafts[sessionId];
      const nextQueues = { ...queues };
      delete nextQueues[sessionId];
      drafts = nextDrafts;
      queues = nextQueues;
      notify();
    },
    forgetSessions(sessionIds) {
      let changed = false;
      const nextDrafts = { ...drafts };
      const nextQueues = { ...queues };
      for (const id of sessionIds) {
        clearTimer(awaitingTimers, id);
        clearTimer(autoTimers, id);
        awaiting.delete(id);
        if (id in nextDrafts) {
          delete nextDrafts[id];
          changed = true;
        }
        if (id in nextQueues) {
          delete nextQueues[id];
          changed = true;
        }
      }
      if (!changed) return;
      drafts = nextDrafts;
      queues = nextQueues;
      notify();
    },
  };
  return controller;
}
