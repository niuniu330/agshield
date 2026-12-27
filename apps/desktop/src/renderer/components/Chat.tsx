/**
 * 中栏对话区（对齐原型 prototype-ui-shell.html 的「聊天区 · 回合动效与交互」）：
 * - 回合流：用户消息（从输入框飞入）→ 随文过程（思考/工具行/流式正文/特殊组件）→ 操作条
 * - 输入条：附件缩略图条、运行中排队条、发送/停止同一颗键形变接力、上下文圆环、模型两级弹层
 * - 吸底跟随 + 「有新内容」跳转按钮；引用出处浮层；图片大图浮层
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { useStore, type Attachment, type QueuedMessage } from "../store";
import { request } from "../rpc";
import { assetUrl, fileToBase64, resolvePickedImages } from "../lib/assets";
import type { Citation, ConversationRow, ModelSettings, ProviderConfig } from "@agri/domain";
import { ChevR, FileIcon, Sun, PaneOpen, ImageIcon, SensorIcon, CameraIcon, Plus, X, Back, Check, Leaf } from "./icons";
import { Lightbox } from "./chat/FlowComponents";
import { groupTurns, TurnView, type FlySource } from "./chat/TurnView";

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
  const rows = useStore((s) => s.rows[activeId ?? ""] ?? EMPTY_ROWS);
  const status = useStore((s) => s.sessionStatus[activeId ?? ""] ?? "idle");
  const packs = useStore((s) => s.packs);
  const workspaces = useStore((s) => s.workspaces);
  const send = useStore((s) => s.send);
  const abort = useStore((s) => s.abort);
  const regenerate = useStore((s) => s.regenerate);
  const enqueue = useStore((s) => s.enqueue);
  const removeQueued = useStore((s) => s.removeQueued);
  const shiftQueued = useStore((s) => s.shiftQueued);
  const queue = useStore((s) => (activeId ? s.queues[activeId] ?? EMPTY_QUEUE : EMPTY_QUEUE));
  const renameSession = useStore((s) => s.renameSession);
  const settings = useStore((s) => s.settings);
  const paneCollapsed = useStore((s) => s.paneCollapsed);
  const togglePane = useStore((s) => s.togglePane);
  const openSettings = useStore((s) => s.openSettings);
  const setFlyout = useStore((s) => s.setFlyout);
  const attachments = useStore((s) => s.attachments);
  const addAttachment = useStore((s) => s.addAttachment);
  const sessionDevices = useStore((s) => s.sessionDevices);
  const removeAttachment = useStore((s) => s.removeAttachment);
  const clearAttachments = useStore((s) => s.clearAttachments);
  const lastUsage = useStore((s) => (activeId ? s.lastUsage[activeId] : undefined));
  const showToast = useStore((s) => s.showToast);

  const [text, setText] = useState("");
  const [plusOpen, setPlusOpen] = useState(false);
  const [ctxPop, setCtxPop] = useState(false);
  const [modelPop, setModelPop] = useState<"closed" | "providers" | "models">("closed");
  const [modelPopProvider, setModelPopProvider] = useState(0);
  const [jumpVisible, setJumpVisible] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; caption?: string } | null>(null);
  const [citePop, setCitePop] = useState<{ x: number; y: number; below: boolean; citation: Citation } | null>(null);
  const [endedAtByTurn, setEndedAtByTurn] = useState<Record<string, number>>({});
  const prevRunRef = useRef({ sessionId: activeId, status });
  const [awaitingStream, setAwaitingStream] = useState(false);

  const chatRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const attRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const pendingFlyRef = useRef<FlySource | null>(null);
  const sendingRef = useRef(false);

  const session = sessions.find((s) => s.id === activeId);
  const modelSettings = settings?.model;
  const modelConfigured = Boolean(activeModel(modelSettings));
  const streaming = status === "streaming";

  const activePack = useMemo(() => packs.find((p) => p.id === session?.cropPackId), [packs, session]);
  const activeWs = useMemo(() => workspaces.find((w) => w.id === session?.workspaceId), [workspaces, session]);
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

  // 点击输入条外部关闭弹层
  useEffect(() => {
    const onDoc = (e: MouseEvent): void => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setPlusOpen(false);
        setCtxPop(false);
        setModelPop("closed");
      }
    };
    document.addEventListener("click", onDoc);
    return () => document.removeEventListener("click", onDoc);
  }, []);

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
    if (!activeId || status !== "idle" || queue.length === 0 || !modelConfigured || awaitingStream) return;
    const timer = setTimeout(() => {
      const st = useStore.getState();
      if (sendingRef.current || st.sessionStatus[activeId] !== "idle") return;
      const next = shiftQueued(activeId);
      if (!next) return;
      setAwaitingStream(true);
      stickRef.current = true;
      st.send(next.text, next.assetIds).catch((err) => {
        setAwaitingStream(false);
        st.showToast(err instanceof Error ? err.message : String(err));
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [activeId, status, queue.length, modelConfigured, shiftQueued, awaitingStream]);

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
    if (!activeId) {
      setFlyout("session");
      return;
    }
    const fromComposer = overrideText === undefined;
    const rawText = overrideText !== undefined ? overrideText : text;
    const msgText = rawText.trim();
    const assetIds = overrideAssetIds ?? attachments.map((a) => a.assetId);
    if (!msgText && assetIds.length === 0) return;

    if (streaming || awaitingStream) {
      enqueue(activeId, msgText, assetIds);
      if (fromComposer) {
        setText("");
        clearAttachments();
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
      setText("");
      clearAttachments();
      fitTextarea();
    }
    stickRef.current = true;
    setJumpVisible(false);
    setCitePop(null);
    sendingRef.current = true;
    setAwaitingStream(true);
    try {
      pendingFlyRef.current = fly;
      await send(msgText, assetIds);
    } catch (err) {
      pendingFlyRef.current = null;
      setAwaitingStream(false);
      if (fromComposer) {
        setText(rawText);
        for (const a of prevAtts) addAttachment(a);
      }
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      sendingRef.current = false;
    }
  };

  const pickImages = async (): Promise<void> => {
    try {
      const picked = await window.agri.pickImage();
      const { assets, errors } = await resolvePickedImages(picked, (p) => request("asset.ingestImage", p));
      for (const a of assets) {
        addAttachment({ assetId: a.assetId, mimeType: a.mimeType, kind: "image" });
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
    for (const f of images) {
      try {
        const dataBase64 = await fileToBase64(f);
        assets.push(
          await request<{ assetId: string; mimeType: string }>("asset.ingestImage", {
            dataBase64,
            mimeType: f.type || undefined,
            name: f.name || undefined,
          }),
        );
      } catch (err) {
        errors.push(`${f.name || "图片"}：${err instanceof Error ? err.message : "无法读取"}`);
      }
    }
    for (const a of assets) addAttachment({ assetId: a.assetId, mimeType: a.mimeType, kind: "image" });
    if (errors.length > 0) showToast(errors.join("；"));
  };

  const grabCamera = async (): Promise<void> => {
    try {
      const workspaceId = sessions.find((x) => x.id === activeId)?.workspaceId ?? null;
      if (!workspaceId) {
        showToast("当前会话在默认区，没有设备配置；请到工作区里配置摄像头");
        return;
      }
      const r = await request<{ assetId: string; mimeType: string } | { error: string }>("device.cameraFrame", { workspaceId });
      if ("error" in r) {
        showToast(r.error);
        return;
      }
      addAttachment({ assetId: r.assetId, mimeType: r.mimeType, kind: "camera" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const attachSensor = (): void => {
    setText((t) => (t ? `${t}\n（请读取当前田块传感器数据，结合它分析）` : "（请读取当前田块传感器数据，结合它分析）"));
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

  const exportCurrent = async (): Promise<void> => {
    if (!session) return;
    try {
      const r = await request<{ path: string; images: number }>("session.export", { id: session.id });
      if (!r.path) return;
      showToast(`已导出${r.images > 0 ? `（含 ${r.images} 张图片）` : ""}：${r.path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  // 上下文圆环百分比：本轮用量未知时用当前模型条目的上下文窗口兜底，不再显示 "?"
  const activeModelEntry = activeModel(modelSettings);
  const ctxWindow = lastUsage?.contextWindow ?? activeModelEntry?.contextWindow ?? 0;
  const ctxPct = lastUsage && ctxWindow > 0 ? Math.round((lastUsage.promptTokens / ctxWindow) * 100) : 0;
  const ctxUsageText = lastUsage ? `${(lastUsage.promptTokens / 10000).toFixed(1)} 万` : "本轮未计入";
  const ctxTotalText = ctxWindow > 0 ? `${(ctxWindow / 10000).toFixed(1)} 万` : "上下文窗口未配置";
  const canSend = Boolean(text.trim() || attachments.length > 0);
  const modelId = activeModelEntry?.id ?? "模型";

  // 待飞入的用户消息：只对匹配的新回合传递一次
  const flyPending = pendingFlyRef.current;
  const flyTurnId =
    flyPending && turns.length > 0
      ? (() => {
          const last = turns[turns.length - 1];
          const u = last?.rows.find((r) => r.kind === "userInput");
          if (
            u &&
            u.kind === "userInput" &&
            u.text === flyPending.text &&
            u.assetIds.length === flyPending.assetIds.length &&
            u.assetIds.every((id, i) => id === flyPending.assetIds[i])
          ) {
            return last?.id ?? null;
          }
          return null;
        })()
      : null;

  return (
    <main className={draft ? "col-main at-draft" : "col-main"}>
      <header className="titlebar">
        <div className="tb-title">
          <FileIcon size={14} />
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
          ) : (
            <span style={{ color: "var(--fg-3)" }}>未选择会话</span>
          )}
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
              <FileIcon size={15} />
            </button>
          ) : null}
          <button
            className="icon-btn"
            title="切换主题"
            onClick={() => void useStore.getState().saveSettings({ theme: useStore.getState().settings?.theme === "dark" ? "light" : "dark" })}
          >
            <Sun size={15} />
          </button>
          {paneCollapsed ? (
            <button className="icon-btn" title="展开右栏工作台" onClick={togglePane}>
              <PaneOpen size={15} />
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
                  fly={turn.id === flyTurnId ? flyPending : null}
                  onFlyDone={() => {
                    pendingFlyRef.current = null;
                  }}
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

      <div className={`composer-wrap${draft ? " hero" : ""}`} ref={composerRef}>
        {draft && (
          <div className="hero-mark" aria-hidden="true">
            <Leaf size={320} strokeWidth={0.7} />
          </div>
        )}
        <div className="composer">
          <div ref={attRef} className={`att ${attachments.length > 0 ? "has" : ""}`}>
            {attachments.map((a) =>
              a.kind === "sensor" ? (
                <span key={a.assetId} className="attchip" data-asset-id={a.assetId}>
                  <span className="ati">
                    <SensorIcon size={15} />
                  </span>
                  <span>传感器快照</span>
                  <button type="button" className="x" aria-label="移除附件" onClick={() => removeAttachment(a.assetId)}>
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
                      removeAttachment(a.assetId);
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
              <span>排队中，本轮结束后发送</span>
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
            <button className="chip ghost locked" title="作物包在「新建会话」时选定，一个会话一个作物（票 33）；中途不切换。要换作物请新建会话。">
              <span className="dot" />
              {activePack?.name ?? "作物诊断"}
            </button>
            <div className={`plus ${plusOpen ? "open" : ""}`}>
              <button
                className="chip ghost"
                title="添加附件"
                onClick={(e) => {
                  e.stopPropagation();
                  setPlusOpen((v) => !v);
                  setCtxPop(false);
                  setModelPop("closed");
                }}
              >
                <Plus size={14} strokeWidth={2} />
              </button>
              <div className="plusmenu">
                <button
                  onClick={() => {
                    setPlusOpen(false);
                    void pickImages();
                  }}
                >
                  <ImageIcon size={14} />
                  上传图片…
                </button>
                {/* 设备入口只在当前会话所属工作区已配置且连接成功时出现（票 43） */}
                {sessionDevices.sensor ? (
                  <>
                    <div className="dv" />
                    <button
                      onClick={() => {
                        setPlusOpen(false);
                        attachSensor();
                      }}
                    >
                      <SensorIcon size={14} />
                      引用传感器快照
                    </button>
                  </>
                ) : null}
                {sessionDevices.camera ? (
                  <button
                    onClick={() => {
                      setPlusOpen(false);
                      void grabCamera();
                    }}
                  >
                    <CameraIcon size={14} />
                    抓取摄像头帧
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bar-right">
              <div className="rel">
                <button
                  className="chip ghost"
                  title={`上下文容量 ${ctxUsageText} / ${ctxTotalText}（${ctxPct}%）`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCtxPop((v) => !v);
                    setPlusOpen(false);
                    setModelPop("closed");
                  }}
                >
                  <span className="ringc" style={{ "--p": ctxPct, "--rc": ctxPct > 80 ? "var(--danger)" : "var(--accent)" } as React.CSSProperties} />
                </button>
                <div className={`mpop ${ctxPop ? "open" : ""}`}>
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
              <div className="rel">
                <button
                  className="chip ghost"
                  id="mc"
                  title="切换供应商 / 模型 / 思考强度"
                  onClick={(e) => {
                    e.stopPropagation();
                    setModelPop((v) => (v === "closed" ? "providers" : "closed"));
                    setCtxPop(false);
                    setPlusOpen(false);
                  }}
                >
                  <span style={{ fontSize: 13.5 }}>{activeModel(modelSettings)?.id || "未配置模型"}</span>
                </button>
                <div className={`mpop ${modelPop !== "closed" ? "open" : ""}`}>
                  {modelPop === "providers" ? (
                    <>
                      <div className="mlab">供应商</div>
                      {(modelSettings?.providers ?? []).filter((p) => p.enabled && p.models.length > 0).map((p, i) => (
                        <button
                          key={p.id}
                          className="mitem"
                          onClick={(e) => {
                            e.stopPropagation();
                            setModelPopProvider(i);
                            setModelPop("models");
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
                  ) : modelPop === "models" ? (
                    <ModelPicker
                      provider={(modelSettings?.providers ?? []).filter((p) => p.enabled && p.models.length > 0)[modelPopProvider]}
                      onBack={() => setModelPop("providers")}
                    />
                  ) : null}
                </div>
              </div>
              <button
                className={`send ${streaming ? "stop" : ""}`}
                title={streaming ? "停止（Esc）" : "发送（Enter）"}
                aria-label={streaming ? "停止" : "发送"}
                disabled={!streaming && !canSend}
                data-flyout-trigger
                onClick={() => {
                  if (streaming) void abort();
                  else void submit();
                }}
              >
                <svg className="ic-up" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
                <svg className="ic-stop" width="14" height="14" viewBox="0 0 24 24">
                  <rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor" />
                </svg>
              </button>
            </div>
          </div>
        </div>
        {draft && (
          <div className="hero-chips">
            <button className="hero-chip" onClick={() => void pickImages()}>
              <ImageIcon size={14} />
              拍照识病
            </button>
            <button className="hero-chip" onClick={() => taRef.current?.focus()}>
              <FileIcon size={14} />
              描述症状
            </button>
            <button
              className="hero-chip"
              onClick={() => {
                setText("稻飞虱用什么药？帮我查登记剂量、安全间隔期和禁限用情况。");
                taRef.current?.focus();
              }}
            >
              <Leaf size={14} />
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
                <SensorIcon size={14} />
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

/** 当前生效的模型条目（供应商 + 模型）。 */
function activeModel(ms: ModelSettings | undefined): { id: string; provider: ProviderConfig; contextWindow: number } | null {
  if (!ms) return null;
  const providers = ms.providers.filter((p) => p.enabled && p.models.length > 0);
  const provider = providers.find((p) => p.id === ms.activeProviderId) ?? providers[0];
  if (!provider) return null;
  const entry = provider.models.find((m) => m.id === ms.activeModelId) ?? provider.models[0];
  return entry ? { id: entry.id, provider, contextWindow: entry.contextWindow } : null;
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
              void saveSettings({ model: { ...ms, activeProviderId: provider.id, activeModelId: m.id } });
            }}
          >
            <span className="mn">
              <b>{m.id}</b>
            </span>
            <span className="wbadge">{kLabel(m.contextWindow)}</span>
            <span className="ck">
              <Check size={13} />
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
                void saveSettings({ model: { ...ms, think: level } });
              }}
            >
              {t}
            </button>
          );
        })}
      </div>
      <div className="mnote">思考档位对不支持的模型/端点自动忽略。</div>
    </>
  );
}

