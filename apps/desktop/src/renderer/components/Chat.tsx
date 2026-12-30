/**
 * 中栏对话区（对齐原型 prototype-ui-shell.html 的「聊天区 · 回合动效与交互」）：
 * - 回合流：用户消息（从输入框飞入）→ 随文过程（思考/工具行/流式正文/特殊组件）→ 操作条
 * - 输入条：附件缩略图条、运行中排队条、发送/停止同一颗键形变接力、上下文圆环、模型两级弹层
 * - 吸底跟随 + 「有新内容」跳转按钮；引用出处浮层；图片大图浮层
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ClipboardList, MapPin, Moon, Settings2, ShieldCheck, Sun } from "lucide-react";
import { useStore, EMPTY_DRAFT, type Attachment, type QueuedMessage } from "../store";
import { request } from "../rpc";
import { assetUrl, fileToBase64, resolvePickedImages } from "../lib/assets";
import { activeWorkspaceIdOf, resolveModelConfig, type Citation, type ConversationRow, type ProviderConfig } from "@agri/domain";
import { ChevD, ChevR, CropIcon, FileIcon, PaneOpen, ImageIcon, SensorIcon, CameraIcon, Plus, X, Back, Check, Send, StopGenerate } from "./icons";
import { Lightbox } from "./chat/FlowComponents";
import { groupTurns, TurnView, type FlySource } from "./chat/TurnView";
import { usePopover } from "../lib/popover";

/** 稳定空数组引用：zustand v5 选择器返回新 [] 会导致无限重渲染（React #185） */
const EMPTY_ROWS: ConversationRow[] = [];
const EMPTY_QUEUE: QueuedMessage[] = [];

const LIBRARY_LABELS: Record<Citation["library"], string> = {
  shared: "官方知识库 · 共享分区",
  pack: "官方知识库 · 作物分区",
  "user-archive": "本地知识库",
  web: "联网搜索",
  memory: "长期记忆",
};

export function Chat(): React.ReactNode {
  const activeId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const rows = useStore((s) => s.bySession[activeId ?? ""]?.rows ?? EMPTY_ROWS);
  const status = useStore((s) => s.bySession[activeId ?? ""]?.status ?? "idle");
  const packs = useStore((s) => s.packs);
  const workspaces = useStore((s) => s.workspaces);
  const send = useStore((s) => s.send);
  const abort = useStore((s) => s.abort);
  const regenerate = useStore((s) => s.regenerate);
  const enqueue = useStore((s) => s.enqueue);
  const removeQueued = useStore((s) => s.removeQueued);
  const shiftQueued = useStore((s) => s.shiftQueued);
  const queue = useStore((s) => (activeId ? s.bySession[activeId]?.queue ?? EMPTY_QUEUE : EMPTY_QUEUE));
  const renameSession = useStore((s) => s.renameSession);
  const settings = useStore((s) => s.settings);
  const focusTurn = useStore((s) => s.focusTurn);
  const paneCollapsed = useStore((s) => s.paneCollapsed);
  const togglePane = useStore((s) => s.togglePane);
  const openSettings = useStore((s) => s.openSettings);
  const draftWorkspaceId = useStore((s) => s.draftWorkspaceId);
  const draftPackId = useStore((s) => s.draftPackId);
  const setDraftWorkspace = useStore((s) => s.setDraftWorkspace);
  const setDraftPack = useStore((s) => s.setDraftPack);
  const sessionDevices = useStore((s) => s.sessionDevices);
  const lastUsage = useStore((s) => (activeId ? s.bySession[activeId]?.usage : undefined));
  const showToast = useStore((s) => s.showToast);

  // 输入条草稿按会话保存（"" = 首页未创建会话）：切换会话各自恢复，发送成功后清空
  const draftKey = activeId ?? "";
  const composerDraft = useStore((s) => s.drafts[draftKey] ?? EMPTY_DRAFT);
  const { text, attachments } = composerDraft;
  const updateDraft = useStore((s) => s.updateDraft);
  const addAttachment = useStore((s) => s.addDraftAttachment);
  const removeAttachment = useStore((s) => s.removeDraftAttachment);
  const clearAttachments = useStore((s) => s.clearDraft);
  const setText = (value: string): void => updateDraft(draftKey, { text: value });
  // 三个弹层共用 popover module：互斥与点外部/Escape 关闭由 module 保证
  const plusPop = usePopover("chat:plus");
  const ctxPop = usePopover("chat:ctx");
  const modelPop = usePopover("chat:model");
  const packPop = usePopover("chat:pack");
  const wsPop = usePopover("chat:ws");
  const [modelPopProvider, setModelPopProvider] = useState(0);
  const [modelSub, setModelSub] = useState(false);
  const [jumpVisible, setJumpVisible] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; caption?: string } | null>(null);
  const [citePop, setCitePop] = useState<{ x: number; y: number; below: boolean; citation: Citation } | null>(null);
  const [endedAtByTurn, setEndedAtByTurn] = useState<Record<string, number>>({});
  const prevRunRef = useRef({ sessionId: activeId, status });
  const [awaitingStream, setAwaitingStream] = useState(false);

  const chatRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const attRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [pendingFly, setPendingFly] = useState<{ turnId: string; source: FlySource } | null>(null);
  const sendingRef = useRef(false);

  const session = sessions.find((s) => s.id === activeId);
  const modelSettings = settings?.model;
  const modelConfigured = Boolean(modelSettings && resolveModelConfig({ model: modelSettings }));
  const streaming = status === "streaming";

  const activePack = useMemo(() => packs.find((p) => p.id === session?.cropPackId), [packs, session]);
  const activeWs = useMemo(() => workspaces.find((w) => w.id === session?.workspaceId), [workspaces, session]);
  const draftPack = useMemo(() => packs.find((p) => p.id === draftPackId), [packs, draftPackId]);
  const draftWs = useMemo(() => workspaces.find((w) => w.id === draftWorkspaceId), [workspaces, draftWorkspaceId]);
  const turns = useMemo(() => groupTurns(rows), [rows]);
  const lastTurnId = turns[turns.length - 1]?.id;

  // 记录每个回合的结束时刻（操作条的「用时」）；只在同一会话内 streaming→非 streaming 转换时记录，切会话不误记
  useEffect(() => {
    const prev = prevRunRef.current;
    prevRunRef.current = { sessionId: activeId, status };
    if (prev.sessionId === activeId && prev.status === "streaming" && status !== "streaming" && lastTurnId) {
      setEndedAtByTurn((m) => ({ ...m, [lastTurnId]: Date.now() }));
    }
  }, [activeId, status, lastTurnId]);

  // 草稿态：无选中会话，或会话还没有任何行（ZCode isDraft = sessionId === null；我们把 0 行的新会话也并入）
  const draft = !activeId || rows.length === 0;

  const fitTextarea = (): void => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`;
  };

  // 吸底跟随：用户滚离底部后不再自动追，改出「有新内容」按钮
  const scrollToBottom = (behavior: ScrollBehavior = "auto"): void => {
    const el = chatRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  const onChatScroll = (): void => {
    const el = chatRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    stickRef.current = near;
    setJumpVisible(!near);
    setCitePop(null);
  };

  useEffect(() => {
    if (!stickRef.current) return;
    const raf = requestAnimationFrame(() => scrollToBottom("auto"));
    return () => cancelAnimationFrame(raf);
  }, [rows, activeId]);

  useEffect(() => {
    stickRef.current = true;
    setJumpVisible(false);
    setCitePop(null);
    const raf = requestAnimationFrame(() => scrollToBottom("auto"));
    return () => cancelAnimationFrame(raf);
  }, [activeId]);

  // 搜索跳转：滚动到目标回合并短暂高亮（openSession(id, turnId) 设置 focusTurn）
  useLayoutEffect(() => {
    const chat = chatRef.current;
    if (!chat || !focusTurn) return;
    const target = Array.from(chat.querySelectorAll<HTMLElement>("[data-turn]")).find((el) => el.dataset.turn === focusTurn.id);
    if (!target) {
      useStore.setState({ focusTurn: null });
      return;
    }
    stickRef.current = false;
    target.scrollIntoView({ block: "start" });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      target.animate([{ backgroundColor: "var(--accent-soft)" }, { backgroundColor: "transparent" }], { duration: 1400 });
    }
    useStore.setState({ focusTurn: null });
  }, [focusTurn]);

  // 流式文本逐短语揭示会持续撑高内容：吸底时随高度增长跟随
  useEffect(() => {
    const thread = threadRef.current;
    const chat = chatRef.current;
    if (!thread || !chat) return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) chat.scrollTop = chat.scrollHeight;
    });
    ro.observe(thread);
    return () => ro.disconnect();
  }, [draft]);

  // 运行中 Esc 停止（设置页/大图打开时不抢）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || !streaming || lightbox) return;
      if (useStore.getState().settingsOpen) return;
      void abort();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [streaming, abort, lightbox]);

  // 排队消息：本轮结束（idle）后自动发下一条；awaitingStream 等 streaming 落地或超时兜底释放，避免极快结束的回合卡死队列
  useEffect(() => {
    if (status === "streaming" || status === "error") setAwaitingStream(false);
  }, [status]);
  useEffect(() => {
    if (!awaitingStream) return;
    const t = setTimeout(() => setAwaitingStream(false), 1500);
    return () => clearTimeout(t);
  }, [awaitingStream]);
  useEffect(() => {
    const failed = queue[0]?.failed === true;
    if (!activeId || status !== "idle" || queue.length === 0 || failed || !modelConfigured || awaitingStream) return;
    const timer = setTimeout(() => {
      const st = useStore.getState();
      if (sendingRef.current || (st.bySession[activeId]?.status ?? "idle") !== "idle") return;
      const next = shiftQueued(activeId);
      if (!next) return;
      setAwaitingStream(true);
      stickRef.current = true;
      st.send(next.text, next.assetIds).catch((err) => {
        // 发送失败：消息回到队首并标记失败，暂停自动发送等用户重试
        setAwaitingStream(false);
        st.setQueueFailed(activeId, next.id, true);
        st.showToast(err instanceof Error ? err.message : String(err));
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [activeId, status, queue, modelConfigured, shiftQueued, awaitingStream]);

  const retryQueued = (): void => {
    if (!activeId) return;
    const first = queue[0];
    if (!first) return;
    useStore.getState().setQueueFailed(activeId, first.id, false);
  };

  const captureFly = (textValue: string, assetIds: string[]): FlySource | null => {
    const ta = taRef.current;
    const bubbleRect = ta?.getBoundingClientRect();
    const chipRects: Record<string, DOMRect> = {};
    const strip = attRef.current;
    if (strip) {
      for (const id of assetIds) {
        const el = strip.querySelector<HTMLElement>(`[data-asset-id="${id}"]`);
        if (el) chipRects[id] = el.getBoundingClientRect();
      }
    }
    return { text: textValue, assetIds, bubbleRect: bubbleRect ?? undefined, chipRects };
  };

  /** 发送/排队统一入口：override 传值时来自快捷回答/继续对话/队列（不飞入、不清输入框）。 */
  const submit = async (overrideText?: string, overrideAssetIds?: string[]): Promise<void> => {
    const fromComposer = overrideText === undefined;
    const rawText = overrideText !== undefined ? overrideText : text;
    const msgText = rawText.trim();
    const assetIds = overrideAssetIds ?? attachments.map((a) => a.assetId);
    if (!msgText && assetIds.length === 0) return;

    if (activeId && (streaming || awaitingStream)) {
      enqueue(activeId, msgText, assetIds);
      if (fromComposer) {
        clearDraft();
        fitTextarea();
      }
      return;
    }
    if (sendingRef.current) return;
    if (!modelConfigured) {
      openSettings("model");
      return;
    }

    const prevAtts: Attachment[] = attachments;
    const fly = fromComposer ? captureFly(msgText, assetIds) : null;
    if (fromComposer) {
      clearDraft();
      fitTextarea();
    }
    stickRef.current = true;
    setJumpVisible(false);
    setCitePop(null);
    sendingRef.current = true;
    setAwaitingStream(true);
    try {
      const turnId = await send(msgText, assetIds);
      // 回合身份来自 session.send 回执（seam 带出），不再靠文本相等反推
      if (turnId && fly) setPendingFly({ turnId, source: fly });
    } catch (err) {
      setPendingFly(null);
      setAwaitingStream(false);
      if (fromComposer) {
        // 失败恢复：原文字 + 原附件写回当前会话草稿
        updateDraft(draftKey, { text: rawText, attachments: prevAtts });
      }
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      sendingRef.current = false;
    }
  };

  /** 清空当前草稿（文字 + 附件一起）。 */
  const clearDraft = (): void => {
    clearAttachments(draftKey);
  };

  const pickImages = async (): Promise<void> => {
    try {
      if (attachments.length >= 4) {
        showToast("每次最多发送 4 张照片");
        return;
      }
      const picked = await window.agri.pickImage();
      const { assets, errors } = await resolvePickedImages(picked, (p) => request("asset.ingestImage", p));
      for (const a of assets) {
        addAttachment(draftKey, { assetId: a.assetId, mimeType: a.mimeType, kind: "image" });
      }
      if (errors.length > 0) showToast(errors.join("；"));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  /** 粘贴 / 拖入的图片文件：渲染层读出字节后经 asset.ingestImage 入库并挂为附件。 */
  const ingestFiles = async (files: File[]): Promise<void> => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) {
      if (files.length > 0) showToast("只能添加图片文件");
      return;
    }
    const assets: Array<{ assetId: string; mimeType: string }> = [];
    const errors: string[] = [];
    const available = 4 - attachments.length;
    if (images.length > available) errors.push("每次最多发送 4 张照片");
    for (const f of images.slice(0, available)) {
      try {
        const dataBase64 = await fileToBase64(f);
        assets.push(
          await request("asset.ingestImage", {
            dataBase64,
            mimeType: f.type || undefined,
            name: f.name || undefined,
          }),
        );
      } catch (err) {
        errors.push(`${f.name || "图片"}：${err instanceof Error ? err.message : "无法读取"}`);
      }
    }
    for (const a of assets) addAttachment(draftKey, { assetId: a.assetId, mimeType: a.mimeType, kind: "image" });
    if (errors.length > 0) showToast(errors.join("；"));
  };

  const grabCamera = async (): Promise<void> => {
    try {
      const workspaceId = activeWorkspaceIdOf(sessions, activeId);
      if (!workspaceId) {
        showToast("当前会话在默认区，没有设备配置；请到工作区里配置摄像头");
        return;
      }
      const r = await request("device.cameraFrame", { workspaceId });
      if ("error" in r) {
        showToast(r.error);
        return;
      }
      addAttachment(draftKey, { assetId: r.assetId, mimeType: r.mimeType, kind: "camera" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const attachSensor = (): void => {
    setText(text ? `${text}\n（请读取当前田块传感器数据，结合它分析）` : "（请读取当前田块传感器数据，结合它分析）");
  };

  /** 症状模板：补齐受害部位、特征、时间范围、近期用药四个字段，光标停在首个冒号后。 */
  const insertSymptomTemplate = (): void => {
    const prompt = "受害部位：\n症状特征：\n出现时间与范围：\n近期施肥或用药：";
    const prefix = text.trim() ? text + "\n" : "";
    setText(prefix + prompt);
    requestAnimationFrame(() => {
      const input = taRef.current;
      if (!input) return;
      input.focus();
      const pos = prompt.indexOf("：");
      const cursor = pos < 0 ? input.value.length : prefix.length + pos + 1;
      input.setSelectionRange(cursor, cursor);
    });
  };

  const showCite = (el: HTMLElement, citation: Citation): void => {
    const r = el.getBoundingClientRect();
    const w = 252;
    const below = r.top < 150;
    const x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    const y = below ? r.bottom : r.top;
    setCitePop({ x, y, below, citation });
  };

  const handleContinue = (): void => {
    void submit("请继续刚才中断的回答。", []);
  };

  const handleRegenerate = (turnId: string): void => {
    if (streaming) return;
    void regenerate(turnId).catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  };

  const exportCurrent = (): void => {
    if (!session) return;
    void useStore.getState().exportSession(session.id);
  };

  // 上下文圆环百分比：本轮用量未知时用当前模型条目的上下文窗口兜底，不再显示 "?"
  const activeModelEntry = modelSettings ? resolveModelConfig({ model: modelSettings }) : null;
  const ctxWindow = lastUsage?.contextWindow ?? activeModelEntry?.contextWindow ?? 0;
  const ctxPct = lastUsage && ctxWindow > 0 ? Math.round((lastUsage.promptTokens / ctxWindow) * 100) : 0;
  const ctxUsageText = lastUsage ? `${(lastUsage.promptTokens / 10000).toFixed(1)} 万` : "本轮未计入";
  const ctxTotalText = ctxWindow > 0 ? `${(ctxWindow / 10000).toFixed(1)} 万` : "上下文窗口未配置";
  const canSend = Boolean(text.trim() || attachments.length > 0);
  const modelId = activeModelEntry?.model ?? "模型";

  return (
    <main className={draft ? "col-main at-draft" : "col-main"}>
      <header className="titlebar">
        <div className="tb-title">
          {session ? (
            <span
              style={{ cursor: "text" }}
              title="点击重命名"
              contentEditable
              suppressContentEditableWarning
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              onBlur={(e) => {
                const t = e.currentTarget.textContent?.trim();
                if (t && t !== session.title) void renameSession(session.id, t);
              }}
            >
              {session.title}
            </span>
          ) : null}
          {session ? (
            <>
              <span className="tb-chip">{activeWs ? `${activeWs.name} · ${activeWs.province}` : "默认区"}</span>
              <span className="tb-chip">{activePack?.name ?? session.cropPackName}包</span>
            </>
          ) : null}
        </div>
        <div className="tb-actions">
          {session && session.id ? (
            <button className="icon-btn" title="导出当前会话为 Markdown…" aria-label="导出当前会话" onClick={() => void exportCurrent()}>
              <FileIcon size={17} />
            </button>
          ) : null}
          <button
            className="icon-btn"
            title="切换主题"
            aria-label="切换主题"
            onClick={() => void useStore.getState().saveSettings({ theme: document.documentElement.dataset.theme === "dark" ? "light" : "dark" })}
          >
            {document.documentElement.dataset.theme === "dark" ? <Moon size={16} /> : <Sun size={17} />}
          </button>
          {paneCollapsed ? (
            <button className="icon-btn" title="展开右栏工作台" onClick={togglePane}>
              <PaneOpen size={17} />
            </button>
          ) : null}
        </div>
      </header>

      {draft ? null : (
        <div className="stage">
          <div ref={chatRef} className="chat scroll" onScroll={onChatScroll}>
            <div ref={threadRef} className="thread">
              {turns.map((turn, i) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  isLast={i === turns.length - 1}
                  streaming={streaming && i === turns.length - 1}
                  sessionStreaming={streaming}
                  modelId={modelId}
                  endedAt={endedAtByTurn[turn.id]}
                  onAskReply={(reply) => void submit(reply, [])}
                  onContinue={handleContinue}
                  onRegenerate={handleRegenerate}
                  onLightbox={(src, caption) => setLightbox({ src, caption })}
                  onCite={showCite}
                  onCiteHide={() => setCitePop(null)}
                  fly={pendingFly && turn.id === pendingFly.turnId ? pendingFly.source : null}
                  onFlyDone={() => setPendingFly(null)}
                />
              ))}
            </div>
          </div>
          {jumpVisible ? (
            <button
              className="jump"
              type="button"
              onClick={() => {
                stickRef.current = true;
                setJumpVisible(false);
                scrollToBottom("smooth");
              }}
            >
              <ArrowDown size={12} />
              有新内容
            </button>
          ) : null}
          {citePop ? (
            <div
              className={`cpop ${citePop.below ? "below" : ""} show`}
              style={{ left: citePop.x, top: citePop.y }}
              role="tooltip"
            >
              <b>{citePop.citation.title}</b>
              <span>{citePop.citation.ref}</span>
              <i>{LIBRARY_LABELS[citePop.citation.library]}</i>
            </div>
          ) : null}
        </div>
      )}

      <div className={`composer-wrap${draft ? " hero" : ""}`}>
        {draft && <div className="hero-field" aria-hidden="true" />}
        {!activeId && (
          <div className={`hero-options${wsPop.open ? " open" : ""}`}>
            <div className={`dd ws-pick ${wsPop.open ? "open" : ""}`} data-popover-root>
              <button
                className="hero-pick"
                type="button"
                data-popover-trigger
                title="选择工作区"
                onClick={() => wsPop.toggle()}
              >
                <MapPin size={15} />
                <span>{draftWs ? draftWs.name : "默认区"}</span>
                {draftWs ? <small>{draftWs.province}</small> : null}
                <span className="cv">
                  <ChevD size={12} />
                </span>
              </button>
              <div className="poplist">
                <button
                  type="button"
                  className={`pop-it ${draftWorkspaceId === null ? "on" : ""}`}
                  onClick={() => {
                    setDraftWorkspace(null);
                    wsPop.close();
                  }}
                >
                  <span className="nm">默认区</span>
                </button>
                {workspaces.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`pop-it ${draftWorkspaceId === w.id ? "on" : ""}`}
                    onClick={() => {
                      setDraftWorkspace(w.id);
                      wsPop.close();
                    }}
                  >
                    <span className="nm">{w.name}</span>
                    <small>{w.province}</small>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="composer">
          <div ref={attRef} className={`att ${attachments.length > 0 ? "has" : ""}`}>
            {attachments.map((a) =>
              a.kind === "sensor" ? (
                <span key={a.assetId} className="attchip" data-asset-id={a.assetId}>
                  <span className="ati">
                    <SensorIcon size={17} />
                  </span>
                  <span>传感器快照</span>
                  <button type="button" className="x" aria-label="移除附件" onClick={() => removeAttachment(draftKey, a.assetId)}>
                    <X size={10} />
                  </button>
                </span>
              ) : (
                <span
                  key={a.assetId}
                  className="attchip img"
                  data-asset-id={a.assetId}
                  title="查看大图"
                  onClick={() => setLightbox({ src: assetUrl(a.assetId) })}
                >
                  <img src={assetUrl(a.assetId)} alt="" />
                  <button
                    type="button"
                    className="x"
                    aria-label="移除附件"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeAttachment(draftKey, a.assetId);
                    }}
                  >
                    <X size={10} />
                  </button>
                </span>
              ),
            )}
          </div>
          <textarea
            ref={taRef}
            rows={1}
            placeholder="描述症状，或上传叶片照片…"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              e.currentTarget.style.height = "auto";
              e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 132)}px`;
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files ?? []);
              if (files.length > 0) {
                e.preventDefault();
                void ingestFiles(files);
              }
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
              }
            }}
            onDrop={(e) => {
              const files = Array.from(e.dataTransfer.files ?? []);
              if (files.length > 0) {
                e.preventDefault();
                void ingestFiles(files);
              }
            }}
            onKeyDown={(e) => {
              // IME 组合中的回车（中文选词确认）不算发送；运行中回车 = 排队到本轮之后
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {queue.length > 0 ? (
            <div className="qbar">
              <span>{queue[0]?.failed ? "发送失败，已暂停排队" : "排队中，本轮结束后发送"}</span>
              {activeId && queue[0]?.failed ? <button className="queue-retry" onClick={retryQueued}>重试</button> : null}
              {queue.map((q) => (
                <span key={q.id} className="qc">
                  <span>{q.text || "（图片）"}</span>
                  <button
                    type="button"
                    aria-label="取消排队"
                    onClick={() => {
                      if (activeId) removeQueued(activeId, q.id);
                    }}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="composer-bar">
            {!activeId ? (
              <div className={`plus pack-pick ${packPop.open ? "open" : ""}`} data-popover-root>
                <button
                  className="chip ghost"
                  type="button"
                  title="选择作物技能包"
                  data-popover-trigger
                  onClick={() => packPop.toggle()}
                >
                  <span className="dot" />
                  {draftPack?.name ?? "作物诊断"}
                  <ChevD size={11} />
                </button>
                <div className="plusmenu">
                  {packs.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setDraftPack(p.id);
                        packPop.close();
                      }}
                    >
                      <CropIcon crop={p.crop} size={17} />
                      <span style={{ flex: 1 }}>{p.name}</span>
                      {p.id === draftPackId ? <Check size={13} /> : null}
                    </button>
                  ))}
                  {packs.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        packPop.close();
                        openSettings("packs");
                      }}
                    >
                      <Plus size={15} strokeWidth={2} />
                      去设置安装作物技能包
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <span className="chip ghost locked" title="作物技能包已随会话确定，不能中途切换">
                <span className="dot" />
                {activePack?.name ?? "作物诊断"}
              </span>
            )}
            <div className={`plus ${plusPop.open ? "open" : ""}`} data-popover-root>
              <button
                className="chip ghost"
                title="添加附件"
                data-popover-trigger
                onClick={() => plusPop.toggle()}
              >
                <Plus size={16} strokeWidth={2} />
              </button>
              <div className="plusmenu">
                <button
                  onClick={() => {
                    plusPop.close();
                    void pickImages();
                  }}
                >
                  <ImageIcon size={17} />
                  上传图片…
                </button>
                {/* 设备入口只在当前会话所属工作区已配置且连接成功时出现（票 43） */}
                {sessionDevices.sensor ? (
                  <>
                    <div className="dv" />
                    <button
                      onClick={() => {
                        plusPop.close();
                        attachSensor();
                      }}
                    >
                      <SensorIcon size={17} />
                      引用传感器快照
                    </button>
                  </>
                ) : null}
                {sessionDevices.camera ? (
                  <button
                    onClick={() => {
                      plusPop.close();
                      void grabCamera();
                    }}
                  >
                    <CameraIcon size={17} />
                    抓取摄像头帧
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bar-right">
              <div className="rel" data-popover-root>
                <button
                  className="chip ghost"
                  title={`上下文容量 ${ctxUsageText} / ${ctxTotalText}（${ctxPct}%）`}
                  data-popover-trigger
                  onClick={() => ctxPop.toggle()}
                >
                  <span className="ringc" style={{ "--p": ctxPct, "--rc": ctxPct > 80 ? "var(--danger)" : "var(--accent)" } as React.CSSProperties} />
                </button>
                <div className={`mpop ${ctxPop.open ? "open" : ""}`}>
                  <div className="cap">
                    <b>
                      上下文容量 <i>{ctxUsageText} / {ctxTotalText}</i>
                    </b>
                    <span>（{lastUsage ? `${ctxPct}%` : "—"}）</span>
                  </div>
                  <div className="bar">
                    <i style={{ width: `${ctxPct}%`, background: ctxPct > 80 ? "var(--danger)" : "var(--accent)" }} />
                  </div>
                  <div className="mnote">尚无用量的会话按所选模型的上下文窗口估算。接近上限（80%）时，最旧的对话轮次会被整轮省略并附说明；对话历史仍完整保存在本地，快照与结论行不受影响。</div>
                </div>
              </div>
              <div className="rel" data-popover-root>
                <button
                  className="chip ghost"
                  id="mc"
                  title="切换供应商 / 模型 / 思考强度"
                  data-popover-trigger
                  onClick={() => {
                    modelPop.toggle();
                    setModelPopProvider(0);
                    setModelSub(false);
                  }}
                >
                  <span style={{ fontSize: 13.5 }}>{activeModelEntry?.model || "未配置模型"}</span>
                </button>
                <div className={`mpop ${modelPop.open ? "open" : ""}`}>
                  {modelPop.open && modelSub ? (
                    <ModelPicker
                      provider={(modelSettings?.providers ?? []).filter((p) => p.enabled && p.models.length > 0)[modelPopProvider]}
                      onBack={() => setModelSub(false)}
                    />
                  ) : (
                    <>
                      <div className="mlab">供应商</div>
                      {(modelSettings?.providers ?? []).filter((p) => p.enabled && p.models.length > 0).map((p, i) => (
                        <button
                          key={p.id}
                          className="mitem"
                          onClick={(e) => {
                            e.stopPropagation();
                            setModelPopProvider(i);
                            setModelSub(true);
                          }}
                        >
                          <span className="mn">
                            <b>{p.name}</b>
                          </span>
                          <span className="wbadge">{p.models.length} 个模型</span>
                          <span style={{ color: "var(--fg-3)", display: "flex" }}>
                            <ChevR size={12} />
                          </span>
                        </button>
                      ))}
                      {(modelSettings?.providers ?? []).filter((p) => p.enabled && p.models.length > 0).length === 0 && (
                        <div className="mnote">
                          还没有启用的供应商。
                          <a style={{ color: "var(--accent)", cursor: "pointer" }} onClick={() => openSettings("model")}>
                            去模型设置添加
                          </a>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
              <button
                className={`send ${streaming ? "stop" : ""}`}
                title={streaming ? "停止（Esc）" : "发送（Enter）"}
                aria-label={streaming ? "停止" : "发送"}
                disabled={!streaming && !canSend}
                onClick={() => {
                  if (streaming) void abort();
                  else void submit();
                }}
              >
                <Send className="ic-up" size={16} />
                <StopGenerate className="ic-stop" size={16} />
              </button>
            </div>
          </div>
        </div>
        {draft && !modelConfigured ? (
          <button className="model-setup" onClick={() => openSettings("model")}>
            <Settings2 size={17} />
            <span>首次诊断需要连接模型，照片和描述将发往你配置的服务。</span>
            <strong>配置模型 <ChevR size={13} /></strong>
          </button>
        ) : null}
        {draft && (
          <div className="hero-chips">
            <button className="hero-chip" onClick={() => void pickImages()}>
              <ImageIcon size={17} />
              拍照识病
            </button>
            <button className="hero-chip" onClick={() => taRef.current?.focus()}>
              <FileIcon size={17} />
              描述症状
            </button>
            <button
              className="hero-chip"
              onClick={() => insertSymptomTemplate()}
            >
              <ClipboardList size={15} />
              症状模板
            </button>
            <button
              className="hero-chip"
              onClick={() => {
                setText("稻飞虱用什么药？帮我查登记剂量、安全间隔期和禁限用情况。");
                taRef.current?.focus();
              }}
            >
              <ShieldCheck size={15} />
              用药安全查询
            </button>
            {sessionDevices.sensor ? (
              <button
                className="hero-chip"
                onClick={() => {
                  attachSensor();
                  taRef.current?.focus();
                }}
              >
                <SensorIcon size={17} />
                田块环境
              </button>
            ) : null}
          </div>
        )}
        <div className="hintline">诊断结论仅供参考，用药请以标签登记与当地植保部门指导为准</div>
      </div>
      {lightbox ? <Lightbox src={lightbox.src} caption={lightbox.caption} onClose={() => setLightbox(null)} /> : null}
    </main>
  );
}

/** 模型二级弹层：模型列表 + 思考强度（票 07 UI）。 */
function ModelPicker({ provider, onBack }: { provider: ProviderConfig | undefined; onBack: () => void }): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  if (!provider || !settings) return null;
  const ms = settings.model;
  const THINK = ["低", "中", "高"] as const;
  const thinkIdx = ms.think === "low" ? 0 : ms.think === "high" ? 2 : 1;
  const kLabel = (n: number): string => `${Math.round(n / 1000)}K`;
  const stDot = provider.status === "ok" ? "var(--accent)" : provider.status === "fail" ? "var(--danger)" : "var(--border-strong)";
  return (
    <>
      <button
        className="backbtn"
        onClick={(e) => {
          e.stopPropagation();
          onBack();
        }}
      >
        <Back size={11} />
        返回
      </button>
      <div className="pgrp">
        <i style={{ background: stDot }} />
        {provider.name}
      </div>
      {provider.models.map((m) => {
        const on = ms.activeProviderId === provider.id && ms.activeModelId === m.id;
        return (
          <button
            key={m.id}
            className={`mitem ${on ? "on" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              void saveSettings({ model: { activeProviderId: provider.id, activeModelId: m.id } });
            }}
          >
            <span className="mn">
              <b>{m.id}</b>
            </span>
            <span className="wbadge">{kLabel(m.contextWindow)}</span>
            <span className="ck">
              <Check size={17} />
            </span>
          </button>
        );
      })}
      <div className="mdiv" />
      <div className="mlab">思考强度</div>
      <div className="seg">
        {THINK.map((t, i) => {
          const levels = ["low", "mid", "high"] as const;
          const level: "low" | "mid" | "high" = levels[i] ?? "mid";
          return (
            <button
              key={t}
              className={thinkIdx === i ? "on" : ""}
              onClick={(e) => {
                e.stopPropagation();
                void saveSettings({ model: { think: level } });
              }}
            >
              {t}
            </button>
          );
        })}
      </div>
      <div className="mnote">思考档位同时影响温度（低 0.2 / 中 0.4 / 高 0.7）并透传 reasoning_effort（低/中/高）；不支持的模型/端点会自动忽略 reasoning_effort。</div>
    </>
  );
}

