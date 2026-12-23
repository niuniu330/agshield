/**
 * 中栏对话区（原型 1:1）：标题栏（田/作物 chip）+ 8 种行 + 悬浮输入条 v2
 * （locked 作物 chip / + 菜单 / 上下文圆环 / 模型两级弹层 / 发送-停止）。
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { request } from "../rpc";
import { renderMarkdown } from "../lib/markdown";
import type { ConversationRow, DiagnosisCard, SensorFields, ModelSettings, ProviderConfig } from "@agri/domain";
import { ChevR, FileIcon, Sun, PaneOpen, ImageIcon, SensorIcon, CameraIcon, PersonIcon, Bookmark, SendArrow, StopIcon, Check, Plus, X, Back, Leaf } from "./icons";
import { WindowControls } from "./WindowControls";

const SENSOR_LABELS: Array<[keyof SensorFields, string]> = [
  ["airTempC", "气温 ℃"],
  ["airHumidityPct", "空气湿度 %"],
  ["leafWetnessPct", "叶面湿度 %"],
  ["lightUmol", "光照 μmol"],
  ["soilTempC", "土壤温度 ℃"],
  ["soilHumidityPct", "土壤湿度 %"],
];

function assetUrl(assetId: string): string {
  return `agri-asset://${assetId}/${assetId}`;
}

function fmtBytes(n: number | undefined): string {
  if (!n) return "";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// 8 种行
// ---------------------------------------------------------------------------

function RowView({ row }: { row: ConversationRow }): React.ReactNode {
  switch (row.kind) {
    case "userInput":
      return (
        <div className="row-user">
          <div className="bubble">{row.text}</div>
        </div>
      );
    case "assistantText": {
      const streaming = row.status === "streaming";
      const error = row.status === "error" || row.status === "interrupted";
      return (
        <div className="md">
          <div dangerouslySetInnerHTML={{ __html: renderMarkdown(row.text) + (streaming ? '<span class="caret"></span>' : "") }} />
          {error && (
            <p style={{ fontSize: 12, marginTop: 4, color: row.status === "interrupted" ? "var(--fg-3)" : "var(--danger)" }}>
              {row.status === "interrupted" ? "（已被中断）" : `出错：${row.errorMessage ?? "未知错误"}`}
              {row.errorMessage?.includes("context_length_exceeded") ? " —— 建议新开会话（历史已完整保存）" : ""}
            </p>
          )}
        </div>
      );
    }
    case "reasoning": {
      const show = localStorage.getItem("agri.ui.showReasoning") !== "off";
      if (!show) return null;
      return (
        <Strip
          label="思考过程"
          meta={<><span>{row.durationMs ? `${(row.durationMs / 1000).toFixed(1)} 秒` : `${row.text.length} 字`}</span><span className="dot" /></>}
          body={row.text}
        />
      );
    }
    case "toolCall": {
      if (row.toolName === "propose_memory") return <MemCardRow row={row} />;
      const running = row.status === "running";
      const interrupted = row.status === "interrupted";
      const failed = row.status === "error";
      const meta = running ? (
        <><span>运行中</span><span className="spin" /></>
      ) : interrupted ? (
        <><span style={{ color: "var(--danger)" }}>已中断</span><span className="dot" style={{ background: "var(--danger)" }} /></>
      ) : failed ? (
        <><span style={{ color: "var(--danger)" }}>失败</span><span className="dot" style={{ background: "var(--danger)" }} /></>
      ) : (
        <MetaDone row={row} />
      );
      const desc = toolDesc(row);
      return (
        <Strip
          label={row.label}
          desc={desc}
          meta={meta}
          body={row.output ?? ""}
          bodyClass="tool-out"
          defaultOpen={failed}
        />
      );
    }
    case "imageAsset": {
      const det = row.detector;
      return (
        <div className="asset">
          <div className="asset-head">
            <ImageIcon size={13} />
            图像
            <span className="tag">{row.source === "camera" ? "摄像头抓帧" : "用户上传"}</span>
            {det && det.boxes > 0 ? (
              det.matchesRecommended ? (
                <>
                  <span className="tag">YOLO 检测框 ×{det.boxes}</span>
                  <span className="tag">{det.id} · 已映射</span>
                </>
              ) : (
                <>
                  <span className="tag">检测目标 ×{det.boxes} · 未映射</span>
                </>
              )
            ) : null}
            <span className="right">
              {fmtBytes(row.sizeBytes)}
              {row.width ? `${fmtBytes(row.sizeBytes) ? " · " : ""}${row.width}×${row.height}` : ""}
            </span>
          </div>
          <img src={assetUrl(row.assetId)} className="block" style={{ display: "block", width: "100%", maxHeight: 420, objectFit: "contain", background: "var(--photo-bg)" }} alt="会话图像" />
        </div>
      );
    }
    case "sensorSnapshot":
      return (
        <div className="sensor">
          <div className="sensor-head">
            <SensorIcon size={13} />
            当前田块环境 · 传感器快照
            <span className="tag">agent 引用</span>
            <span className="right">{new Date(row.capturedAt).toLocaleString("zh-CN")}</span>
          </div>
          <div className="sensor-grid">
            {SENSOR_LABELS.map(([key, label]) => (
              <div key={key} className="cell">
                <b>{row.fields[key] ?? "-"}</b>
                <small>{label}</small>
              </div>
            ))}
          </div>
        </div>
      );
    case "consultation": {
      const st = row.state;
      const badge =
        st.status === "running" ? (
          <span className="badge mute">会诊进行中</span>
        ) : st.consensus === "unanimous" ? (
          <span className="badge">意见一致</span>
        ) : st.consensus === "partial" ? (
          <span className="badge warn">部分到席</span>
        ) : st.consensus === "disputed" ? (
          <span className="badge warn">存在分歧</span>
        ) : st.status === "failed" ? (
          <span className="badge warn">未完成</span>
        ) : (
          <span className="badge mute">已完成</span>
        );
      return (
        <div className="card">
          <div className="card-head">
            <h4>专家会诊</h4>
            {badge}
            <span className="kind">第 {st.round} 轮 · {st.experts.length} 位专家</span>
          </div>
          <div className="experts">
            {st.experts.length === 0 && st.status === "running" ? (
              <div className="expert" style={{ color: "var(--fg-3)", fontSize: 12, alignItems: "center", gap: 8 }}>
                <span className="spin" /> 三位专家正在独立分析…
              </div>
            ) : null}
            {st.experts.map((e) => (
              <ExpertRow key={e.name} name={e.name} attended={e.attended} confidence={e.confidence} verdict={e.verdict} rationale={e.rationale} error={e.error} />
            ))}
          </div>
          {st.status === "done" && st.experts.length > 0 ? (
            <div className="card-foot">
              {st.consensus === "unanimous" ? `${st.experts.length} 位专家达成一致意见` : st.consensus === "partial" ? "部分专家到席，意见未完全一致" : st.consensus === "disputed" ? "专家意见存在分歧，请结合现场复核" : "会诊已结束"}
              {st.summary ? <span style={{ marginLeft: "auto" }}>{st.summary}</span> : null}
            </div>
          ) : null}
        </div>
      );
    }
    case "diagnosis":
      return <DiagnosisCardView card={row.card} />;
    default:
      return null;
  }
}

function MetaDone({ row }: { row: ConversationRow & { kind: "toolCall" } }): React.ReactNode {
  let text = row.durationMs ? `${(row.durationMs / 1000).toFixed(1)} 秒` : "";
  if (row.toolName === "archive_search" && Array.isArray(row.structured)) text = `命中 ${(row.structured as unknown[]).length} 条${text ? " · " + text : ""}`;
  return (
    <>
      {text ? <span>{text}</span> : null}
      <span className="dot" />
    </>
  );
}

function toolDesc(row: ConversationRow & { kind: "toolCall" }): string {
  const args = row.args as Record<string, unknown>;
  if (row.toolName === "archive_search") return `知识库检索 · “${String(args["query"] ?? "")}”`;
  if (row.toolName === "web_search") return `联网搜索 · “${String(args["query"] ?? "")}”`;
  if (row.toolName === "consult_experts") return "发起专家会诊";
  if (row.toolName === "get_sensor_data") return "读取传感器快照";
  if (row.toolName === "memory_recall") return "读取长期记忆";
  if (row.toolName?.startsWith("mcp__")) return `MCP · ${row.toolName.split("__")[1] ?? ""}`;
  return "";
}

function ExpertRow({ name, attended, confidence, verdict, rationale, error }: { name: string; attended: boolean; confidence?: number; verdict?: string; rationale?: string; error?: string }): React.ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div className="expert">
      <div className="ea">
        <PersonIcon size={13} />
      </div>
      <div className="body">
        <div className="nm-row">
          <div className="nm">
            {name}
            <em>· 会诊专家</em>
            {!attended ? <em style={{ color: "var(--warn)" }}>未能到席</em> : null}
            {attended && confidence !== undefined ? <em>置信 {confidence}</em> : null}
          </div>
          {(rationale || error) && (
            <button className="drill-btn" onClick={() => setOpen((v) => !v)}>
              {open ? "收起" : "查看推理过程"}
            </button>
          )}
        </div>
        <div className="op">{verdict ? `“${verdict}”` : (error ?? "")}</div>
        {open && (rationale || error) ? (
          <div className="drill">
            <div className="drill-meta">只读下钻 · 子会话推理过程 · 不回流主会话与专家上下文</div>
            <div className="drill-strip">{rationale ?? error}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DiagnosisCardView({ card }: { card: DiagnosisCard }): React.ReactNode {
  return (
    <div className="card">
      <div className="card-head">
        <h4>{card.entity}</h4>
        <span className={`badge ${card.refused ? "warn" : ""}`}>{card.refused ? "已拒答" : `置信度 ${card.confidence}`}</span>
        <span className="kind">诊断结论</span>
      </div>
      <dl className="kv">
        <dt>作物</dt>
        <dd>{card.crop}</dd>
        {card.site ? (
          <>
            <dt>危害部位</dt>
            <dd>{card.site}</dd>
          </>
        ) : null}
        {card.severity ? (
          <>
            <dt>严重程度</dt>
            <dd className="hl">{card.severity}</dd>
          </>
        ) : null}
        {card.evidence.length > 0 ? (
          <>
            <dt>依据</dt>
            <dd>{card.evidence.join("；")}</dd>
          </>
        ) : null}
        {card.differentials.length > 0 ? (
          <>
            <dt>鉴别要点</dt>
            <dd>
              {card.differentials.map((d) => (
                <div key={d.name}>
                  vs {d.name}：{d.keyPoint}
                </div>
              ))}
            </dd>
          </>
        ) : null}
        {card.treatments.length > 0 ? (
          <>
            <dt>防治建议</dt>
            <dd className="hl">
              {card.treatments.map((t, i) => (
                <div key={i}>
                  {t.name}
                  {t.timing ? `（${t.timing}）` : ""}
                  {t.dosage ? ` ${t.dosage}` : ""}
                  {t.phiDays ? ` · 安全间隔期 ${t.phiDays} 天` : ""}
                  {t.citationIds.length > 0 ? ` [${t.citationIds.join(",")}]` : ""}
                </div>
              ))}
            </dd>
          </>
        ) : null}
        {card.citations.length > 0 ? (
          <>
            <dt>关联知识库</dt>
            <dd>
              {card.citations.map((x) => (
                <div key={x.id}>
                  [{x.id}] {x.title}（{x.ref}）
                  {x.url ? (
                    <a href={x.url} target="_blank" rel="noreferrer" style={{ marginLeft: 4 }}>
                      链接
                    </a>
                  ) : null}
                </div>
              ))}
            </dd>
          </>
        ) : null}
        {card.caveats.length > 0 ? (
          <>
            <dt>说明</dt>
            <dd>{card.caveats.join("；")}</dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/** 记忆确认卡（票 34：行内卡，点击才落库；宿主介导写入）。 */
function MemCardRow({ row }: { row: ConversationRow & { kind: "toolCall" } }): React.ReactNode {
  const memCards = useStore((s) => s.memCards);
  const setMemCard = useStore((s) => s.setMemCard);
  const showToast = useStore((s) => s.showToast);
  const sessions = useStore((s) => s.sessions);
  const packs = useStore((s) => s.packs);
  const workspaces = useStore((s) => s.workspaces);
  const state = memCards[row.rowId];
  const p = (row.structured ?? {}) as { title?: string; brief?: string; body?: unknown };
  const session = sessions.find((s) => s.id === useStore.getState().activeSessionId);
  const ws = workspaces.find((w) => w.id === session?.workspaceId);
  const pack = packs.find((x) => x.id === session?.cropPackId);

  if (state === "dismissed") return null;

  const save = async (): Promise<void> => {
    try {
      await request("memory.create", {
        workspaceId: session?.workspaceId ?? null,
        crop: pack?.crop ?? "水稻",
        title: p.title ?? "",
        brief: p.brief ?? "",
        body: p.body ?? {},
        sourceSessionId: session?.id,
      });
      setMemCard(row.rowId, "saved");
      showToast(ws ? `记忆已存入「${ws.name}」` : "默认区没有记忆——未保存");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="memcard">
      <div className="mem-head">
        <span style={{ color: "var(--accent)", display: "flex" }}>
          <Bookmark size={14} />
        </span>
        <h4>保存为记忆？</h4>
        <span className={`badge ${state === "saved" ? "" : "mute"}`}>{state === "saved" ? "已保存" : "待确认"}</span>
        <span className="kind">存入 {ws?.name ?? "默认区"}</span>
      </div>
      <div className="mem-body">
        <b>{p.title}</b>
        <p>{p.brief}</p>
        <small>记忆按工作区（田）存储，新会话按作物过滤注入；本会话存下的记忆本会话不回灌。</small>
      </div>
      <div className="mem-foot">
        {state === "saved" ? (
          <span className="mem-done">已存入「{ws?.name ?? "默认区"}」的长期记忆 · 设置 → 记忆 可管理</span>
        ) : (
          <>
            <button className="mem-save" onClick={() => void save()}>
              保存记忆
            </button>
            <button className="mem-skip" onClick={() => setMemCard(row.rowId, "dismissed")}>
              忽略
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Strip({ label, desc, meta, body, bodyClass, defaultOpen }: { label: string; desc?: string; meta?: React.ReactNode; body: string; bodyClass?: string; defaultOpen?: boolean }): React.ReactNode {
  const [open, setOpen] = useState(defaultOpen ?? false);
  return (
    <div className={`strip ${open ? "open" : ""}`}>
      <button className="strip-head" onClick={() => setOpen((v) => !v)}>
        <ChevR size={12} />
        <span className="lbl">{label}</span>
        {desc ? <span style={{ color: "var(--fg-3)" }}>{desc}</span> : null}
        <span className="meta">{meta}</span>
      </button>
      <div className={`strip-body ${bodyClass ?? ""}`}>{body}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 对话区 + 输入条
// ---------------------------------------------------------------------------

/** 稳定空数组引用：zustand v5 选择器返回新 [] 会导致无限重渲染（React #185） */
const EMPTY_ROWS: ConversationRow[] = [];

export function Chat(): React.ReactNode {
  const activeId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const rows = useStore((s) => s.rows[activeId ?? ""] ?? EMPTY_ROWS);
  const status = useStore((s) => s.sessionStatus[activeId ?? ""] ?? "idle");
  const packs = useStore((s) => s.packs);
  const workspaces = useStore((s) => s.workspaces);
  const send = useStore((s) => s.send);
  const abort = useStore((s) => s.abort);
  const renameSession = useStore((s) => s.renameSession);
  const settings = useStore((s) => s.settings);
  const paneCollapsed = useStore((s) => s.paneCollapsed);
  const togglePane = useStore((s) => s.togglePane);
  const openSettings = useStore((s) => s.openSettings);
  const setFlyout = useStore((s) => s.setFlyout);
  const attachments = useStore((s) => s.attachments);
  const addAttachment = useStore((s) => s.addAttachment);
  const removeAttachment = useStore((s) => s.removeAttachment);
  const clearAttachments = useStore((s) => s.clearAttachments);
  const lastUsage = useStore((s) => (activeId ? s.lastUsage[activeId] : undefined));
  const usageWarning = useStore((s) => (activeId ? s.usageWarnings[activeId] : undefined));
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [ctxPop, setCtxPop] = useState(false);
  const [modelPop, setModelPop] = useState<"closed" | "providers" | "models">("closed");
  const [modelPopProvider, setModelPopProvider] = useState(0);
  const chatRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  const session = sessions.find((s) => s.id === activeId);
  const modelSettings = settings?.model;
  const modelConfigured = Boolean(activeModel(modelSettings));

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [rows.length, rows[rows.length - 1]]);

  const activePack = useMemo(() => packs.find((p) => p.id === session?.cropPackId), [packs, session]);
  const activeWs = useMemo(() => workspaces.find((w) => w.id === session?.workspaceId), [workspaces, session]);

  // 中断恢复条：会话空闲且存在 interrupted 的工具调用行
  const interruptedRow = useMemo(
    () => rows.some((r) => r.kind === "toolCall" && r.status === "interrupted") && status === "idle",
    [rows, status],
  );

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

  const doSend = async (): Promise<void> => {
    // 没有会话时发消息：store.send 会静默 no-op，然后这里清空输入——改为打开新建会话浮层
    if (!activeId) {
      setFlyout("session");
      return;
    }
    if (status === "streaming") {
      await abort();
      return;
    }
    if (sending || (!text.trim() && attachments.length === 0)) return;
    if (!modelConfigured) {
      openSettings("model");
      return;
    }
    setSending(true);
    try {
      await send(text.trim(), attachments.map((a) => a.assetId));
      setText("");
      clearAttachments();
      if (taRef.current) taRef.current.style.height = "auto";
    } catch (err) {
      useStore.getState().showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const pickImages = async (): Promise<void> => {
    try {
      const picked = await window.agri.pickImage();
      for (const p of picked) {
        addAttachment({ assetId: p.assetId, mimeType: p.mimeType, kind: "image", detection: p.detection });
      }
    } catch (err) {
      useStore.getState().showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const grabCamera = async (): Promise<void> => {
    try {
      const r = await request<{ assetId: string; mimeType: string } | { error: string }>("device.cameraFrame");
      if ("error" in r) {
        useStore.getState().showToast(r.error);
        return;
      }
      addAttachment({ assetId: r.assetId, mimeType: r.mimeType, kind: "camera" });
    } catch (err) {
      useStore.getState().showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const attachSensor = (): void => {
    setText((t) => (t ? `${t}\n（请读取当前田块传感器数据，结合它分析）` : "（请读取当前田块传感器数据，结合它分析）"));
  };

  // 上下文圆环百分比
  const ctxPct = lastUsage && lastUsage.contextWindow > 0 ? Math.round((lastUsage.promptTokens / lastUsage.contextWindow) * 100) : 0;
  const ctxWan = lastUsage ? (lastUsage.promptTokens / 10000).toFixed(1) : "0";
  const ctxTotalWan = lastUsage && lastUsage.contextWindow > 0 ? (lastUsage.contextWindow / 10000).toFixed(1) : "?";

  // 草稿态：无选中会话，或会话还没有任何行（ZCode isDraft = sessionId === null；我们把 0 行的新会话也并入）
  const draft = !activeId || rows.length === 0;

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
                // 标题内回车不换行：直接提交（失焦走 onBlur 保存）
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
          <button
            className="icon-btn"
            title="切换主题"
            onClick={() => void useStore.getState().saveSettings({ theme: useStore.getState().settings?.theme === "dark" ? "light" : "dark" })}
          >
            <Sun size={15} />
          </button>
          {paneCollapsed ? (
            <>
              <button className="icon-btn" title="展开右栏工作台" onClick={togglePane}>
                <PaneOpen size={15} />
              </button>
              <WindowControls />
            </>
          ) : null}
        </div>
      </header>

      {draft ? null : (
      <div ref={chatRef} className="chat scroll">
        <div className="thread">
          {interruptedRow && (
            <div className="resume">
              <span className="dot" />
              上次对话在此中断（工具调用未完成）
              <button onClick={() => taRef.current?.focus()}>继续对话</button>
            </div>
          )}
          {rows.map((row) => (
            <RowView key={row.rowId} row={row} />
          ))}
        </div>
      </div>
      )}

      <div className={`composer-wrap${draft ? " hero" : ""}`} ref={composerRef}>
        {draft && (
          <div className="hero-mark" aria-hidden="true">
            <Leaf size={320} strokeWidth={0.7} />
          </div>
        )}
        <div className="composer">
          <div className={`att ${attachments.length > 0 ? "has" : ""}`}>
            {attachments.map((a) => (
              <span key={a.assetId} className="attchip">
                {a.kind === "camera" ? <CameraIcon size={13} /> : a.kind === "sensor" ? <SensorIcon size={13} /> : <ImageIcon size={13} />}
                <span>{a.kind === "camera" ? "摄像头帧" : a.kind === "sensor" ? "传感器快照" : `图片 ${a.detection?.boxes ? `· 检测 ${a.detection.boxes} 框` : ""}`}</span>
                <button className="x" onClick={() => removeAttachment(a.assetId)}>
                  <X size={10} />
                </button>
              </span>
            ))}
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
            onKeyDown={(e) => {
              // IME 组合中的回车（中文选词确认）不算发送
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void doSend();
              }
            }}
          />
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
                <button
                  onClick={() => {
                    setPlusOpen(false);
                    void grabCamera();
                  }}
                >
                  <CameraIcon size={14} />
                  抓取摄像头帧
                </button>
              </div>
            </div>
            <div className="bar-right" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
              <div className="rel">
                <button
                  className="chip ghost"
                  title={`上下文容量 ${ctxWan} 万 / ${ctxTotalWan} 万（${ctxPct}%）`}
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
                      上下文容量 <i>{ctxWan} 万 / {ctxTotalWan} 万</i>
                    </b>
                    <span>（{ctxPct}%）</span>
                  </div>
                  <div className="bar">
                    <i style={{ width: `${ctxPct}%`, background: ctxPct > 80 ? "var(--danger)" : "var(--accent)" }} />
                  </div>
                  <div className="mnote">接近上限时，最旧的对话消息会被降级截断（票 05 的 30 行降级兜底）；快照与结论行不受影响。</div>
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
              <button className={`send ${status === "streaming" ? "stop" : ""}`} title={status === "streaming" ? "停止" : "发送"} data-flyout-trigger onClick={() => void doSend()}>
                {status === "streaming" ? <StopIcon size={12} /> : <SendArrow size={14} />}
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
          </div>
        )}
        <div className="hintline">诊断结论仅供参考，用药请以标签登记与当地植保部门指导为准</div>
      </div>
    </main>
  );
}

/** 当前生效的模型条目（供应商 + 模型）。 */
function activeModel(ms: ModelSettings | undefined): { id: string; provider: ProviderConfig } | null {
  if (!ms) return null;
  const providers = ms.providers.filter((p) => p.enabled && p.models.length > 0);
  const provider = providers.find((p) => p.id === ms.activeProviderId) ?? providers[0];
  if (!provider) return null;
  const entry = provider.models.find((m) => m.id === ms.activeModelId) ?? provider.models[0];
  return entry ? { id: entry.id, provider } : null;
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

