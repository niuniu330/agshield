/**
 * 单个回合：用户消息（发送后从输入框飞入）+ 随文过程流（思考 / 工具 / 正文 / 特殊组件）+ 操作条。
 */
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ThumbsDown } from "lucide-react";
import { useStore } from "../../store";
import { CopyAction, FeedbackLike, RetryAction } from "../icons";
import { assetUrl } from "../../lib/assets";
import { MarkdownView } from "./Markdown";
import {
  AskUserView,
  DegradeView,
  DiagnosisCardView,
  FlowGlyph,
  fmtSec,
  ImageEvidenceView,
  LiveTimer,
  MemoryCardView,
  NoticeView,
  PreventionPlanView,
  ReasoningView,
  RollText,
  SensorSnapshotView,
  SourcesView,
  ToolLineView,
} from "./FlowComponents";
import { isToolHiddenWhenDone, toolResultCard, type Citation, type ConversationRow } from "@agri/domain";

export interface Turn {
  id: string;
  rows: ConversationRow[];
}

export interface FlySource {
  text: string;
  assetIds: string[];
  bubbleRect?: DOMRect;
  chipRects: Record<string, DOMRect>;
}

/** 按 turnId 分组（保持行顺序）。 */
export function groupTurns(rows: ConversationRow[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const r of rows) {
    if (!cur || cur.id !== r.turnId) {
      cur = { id: r.turnId, rows: [] };
      turns.push(cur);
    }
    cur.rows.push(r);
  }
  return turns;
}

type UserRow = ConversationRow & { kind: "userInput" };
type AssetMetaLite = { source: "upload" | "camera"; width?: number; height?: number; sizeBytes?: number; createdAt?: number };

function UserMessageView({
  row,
  metas,
  fly,
  onFlyDone,
  onLightbox,
}: {
  row: UserRow;
  metas: Record<string, AssetMetaLite>;
  fly?: FlySource | null;
  onFlyDone?: () => void;
  onLightbox: (src: string, caption?: string) => void;
}): React.ReactNode {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useLayoutEffect(() => {
    if (!fly) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const anims: Animation[] = [];
    const ease = "cubic-bezier(.16,1,.3,1)";
    if (!reduced) {
      if (fly.bubbleRect && bubbleRef.current && row.text) {
        const b = bubbleRef.current.getBoundingClientRect();
        const dx = fly.bubbleRect.left - b.left;
        const dy = fly.bubbleRect.top - b.top;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          anims.push(
            bubbleRef.current.animate(
              [
                { transform: `translate(${dx}px, ${dy}px) scale(.96)`, opacity: 0.5 },
                { transform: "none", opacity: 1 },
              ],
              { duration: 380, easing: ease },
            ),
          );
        }
      }
      for (const id of row.assetIds) {
        const src = fly.chipRects[id];
        const el = thumbRefs.current[id];
        if (!src || !el) continue;
        const b = el.getBoundingClientRect();
        const dx = src.left - b.left;
        const dy = src.top - b.top;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          anims.push(
            el.animate(
              [
                { transform: `translate(${dx}px, ${dy}px) scale(.96)`, opacity: 0.5 },
                { transform: "none", opacity: 1 },
              ],
              { duration: 380, easing: ease },
            ),
          );
        }
      }
    }
    onFlyDone?.();
    return () => {
      for (const a of anims) a.cancel();
    };
    // 仅挂载时播放一次：fly 由发送时刻捕获
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const captionOf = (id: string): string => {
    const m = metas[id];
    const kind = m?.source === "camera" ? "摄像头帧" : "叶片照片";
    return m?.width && m?.height ? `${kind} · ${m.width}×${m.height}` : kind;
  };

  return (
    <div className="umsg">
      {row.assetIds.map((id) => (
        <div
          key={id}
          ref={(el) => {
            thumbRefs.current[id] = el;
          }}
          className="uthumb"
          role="button"
          tabIndex={0}
          title="查看大图"
          onClick={() => onLightbox(assetUrl(id), captionOf(id))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onLightbox(assetUrl(id), captionOf(id));
            }
          }}
        >
          <img src={assetUrl(id)} alt={captionOf(id)} draggable={false} />
        </div>
      ))}
      {row.text ? (
        <div ref={bubbleRef} className="ubub">
          {row.text}
        </div>
      ) : null}
    </div>
  );
}

export interface TurnViewProps {
  turn: Turn;
  isLast: boolean;
  streaming: boolean;
  /** 整个会话是否正在生成（控制历史回合的重新生成按钮禁用）。 */
  sessionStreaming: boolean;
  modelId: string;
  /** 本轮结束时刻（会话 streaming→idle 时记录；历史回合缺省用末行 createdAt 估算）。 */
  endedAt?: number;
  onAskReply: (text: string) => void;
  onContinue: () => void;
  onRegenerate: (turnId: string) => void;
  onLightbox: (src: string, caption?: string) => void;
  onCite: (el: HTMLElement, c: Citation) => void;
  onCiteHide: () => void;
  fly?: FlySource | null;
  onFlyDone?: () => void;
}

export function TurnView({
  turn,
  isLast,
  streaming,
  sessionStreaming,
  modelId,
  endedAt,
  onAskReply,
  onContinue,
  onRegenerate,
  onLightbox,
  onCite,
  onCiteHide,
  fly,
  onFlyDone,
}: TurnViewProps): React.ReactNode {
  const [feedback, setFeedback] = useState<"up" | "down" | null>(null);
  const showToast = useStore((s) => s.showToast);

  const firstUserIdx = turn.rows.findIndex((r) => r.kind === "userInput");
  const firstUser = (firstUserIdx >= 0 ? turn.rows[firstUserIdx] : null) as UserRow | null;

  const metas = useMemo(() => {
    const out: Record<string, AssetMetaLite> = {};
    for (const r of turn.rows) {
      if (r.kind === "imageAsset") {
        out[r.assetId] = { source: r.source, width: r.width, height: r.height, sizeBytes: r.sizeBytes, createdAt: r.createdAt };
      }
    }
    return out;
  }, [turn.rows]);

  const evidenceAssetIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of turn.rows) {
      if (r.kind === "imageEvidence") set.add(r.assetId);
    }
    return set;
  }, [turn.rows]);

  const citations = useMemo(() => {
    const out: Citation[] = [];
    for (const r of turn.rows) {
      if (r.kind === "diagnosis") out.push(...r.card.citations);
    }
    return out;
  }, [turn.rows]);

  const interrupted = turn.rows.some(
    (r) => (r.kind === "assistantText" && r.status === "interrupted") || (r.kind === "toolCall" && r.status === "interrupted"),
  );
  const hasActive = turn.rows.some(
    (r) =>
      (r.kind === "reasoning" && r.status === "streaming") ||
      (r.kind === "assistantText" && r.status === "streaming") ||
      (r.kind === "toolCall" && r.status === "running"),
  );
  const showPlaceholder = isLast && streaming && !hasActive;

  const answerText = turn.rows
    .map((r) => (r.kind === "assistantText" ? r.text : ""))
    .filter(Boolean)
    .join("\n\n");
  const hasOutput = turn.rows.some(
    (r) =>
      r.kind === "assistantText" ||
      r.kind === "diagnosis" ||
      r.kind === "preventionPlan" ||
      r.kind === "degrade" ||
      r.kind === "askUser" ||
      r.kind === "notice" ||
      r.kind === "sources" ||
      r.kind === "imageEvidence" ||
      r.kind === "sensorSnapshot",
  );
  const canAct = !streaming && hasOutput;

  const firstCreatedAt = turn.rows[0]?.createdAt ?? Date.now();
  const lastCreatedAt = turn.rows[turn.rows.length - 1]?.createdAt ?? firstCreatedAt;
  const fallbackEnd = turn.rows.reduce((max, r) => {
    const dur = r.kind === "assistantText" || r.kind === "toolCall" || r.kind === "reasoning" ? (r.durationMs ?? 0) : 0;
    return Math.max(max, r.createdAt + dur);
  }, lastCreatedAt);
  const elapsedMs = Math.max(0, (endedAt ?? fallbackEnd) - firstCreatedAt);

  const copyAnswer = async (): Promise<void> => {
    if (!answerText) return;
    try {
      await navigator.clipboard.writeText(answerText);
      showToast("已复制回答");
    } catch {
      const t = document.createElement("textarea");
      t.value = answerText;
      t.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(t);
      t.select();
      try {
        document.execCommand("copy");
        showToast("已复制回答");
      } catch {
        showToast("复制失败，请手动选择文本");
      }
      t.remove();
    }
  };

  const restRows = firstUserIdx >= 0 ? turn.rows.slice(firstUserIdx + 1) : turn.rows;

  return (
    <section className={`turn ${interrupted ? "held" : ""}`}>
      {firstUser ? (
        <UserMessageView row={firstUser} metas={metas} fly={fly} onFlyDone={onFlyDone} onLightbox={onLightbox} />
      ) : null}
      <div className="work flow">
        {restRows.map((row) => {
          switch (row.kind) {
            case "userInput":
              return <UserMessageView key={row.rowId} row={row} metas={metas} onLightbox={onLightbox} />;
            case "reasoning":
              return <ReasoningView key={row.rowId} row={row} />;
            case "toolCall": {
              const card = toolResultCard(row);
              if (card === "memoryProposal") return <MemoryCardView key={row.rowId} row={row} />;
              if (isToolHiddenWhenDone(row)) return null;
              return <ToolLineView key={row.rowId} row={row} />;
            }
            case "assistantText": {
              // 中断/出错产生的空占位行不渲染空白块（下方「回答停在这里」已兜底）
              if (!row.text.trim() && row.status !== "error") return null;
              return (
                <div key={row.rowId} className="md-wrap">
                  <MarkdownView text={row.text} streaming={row.status === "streaming"} />
                  {row.status === "error" ? (
                    <p className="md-err">
                      出错：{row.errorMessage ?? "未知错误"}
                      {row.errorMessage?.includes("context_length_exceeded") ? " —— 建议新开会话（历史已完整保存）" : ""}
                    </p>
                  ) : null}
                </div>
              );
            }
            case "diagnosis":
              return (
                <React.Fragment key={row.rowId}>
                  <DiagnosisCardView card={row.card} onCite={onCite} onCiteHide={onCiteHide} />
                  {row.card.prevention && (row.card.prevention.plans.length > 0 || row.card.prevention.redLineSummary) ? (
                    <PreventionPlanView
                      title="防治建议"
                      plans={row.card.prevention.plans}
                      redLineSummary={row.card.prevention.redLineSummary}
                      citations={row.card.citations}
                      onCite={onCite}
                      onCiteHide={onCiteHide}
                    />
                  ) : null}
                </React.Fragment>
              );
            case "sensorSnapshot":
              return <SensorSnapshotView key={row.rowId} row={row} />;
            case "imageEvidence": {
              const meta = metas[row.assetId];
              const source = meta?.source === "camera" ? "摄像头" : "用户上传";
              const time = new Date(row.createdAt).toLocaleTimeString("zh-CN", { hour12: false });
              return (
                <ImageEvidenceView
                  key={row.rowId}
                  assetId={row.assetId}
                  title={row.title}
                  description={row.description}
                  notes={row.notes}
                  boxes={row.boxes}
                  sourceLabel={source}
                  meta={time}
                />
              );
            }
            case "imageAsset": {
              if (row.source === "upload") return null;
              if (evidenceAssetIds.has(row.assetId)) return null;
              const meta = metas[row.assetId];
              const time = new Date(meta?.createdAt ?? row.createdAt).toLocaleTimeString("zh-CN", { hour12: false });
              return (
                <ImageEvidenceView
                  key={row.rowId}
                  assetId={row.assetId}
                  title="摄像头当前帧"
                  sourceLabel="摄像头"
                  meta={time}
                />
              );
            }
            case "preventionPlan":
              return (
                <PreventionPlanView
                  key={row.rowId}
                  title={row.title}
                  plans={row.plans}
                  redLineSummary={row.redLineSummary}
                  citations={citations}
                  onCite={onCite}
                  onCiteHide={onCiteHide}
                />
              );
            case "askUser":
              return (
                <AskUserView
                  key={row.rowId}
                  question={row.question}
                  options={row.options}
                  interactive={isLast && !streaming}
                  onReply={onAskReply}
                />
              );
            case "degrade":
              return <DegradeView key={row.rowId} title={row.title} candidates={row.candidates} lacks={row.lacks} />;
            case "notice":
              return <NoticeView key={row.rowId} tone={row.tone} text={row.text} />;
            case "sources":
              return <SourcesView key={row.rowId} items={row.items} />;
            default:
              return null;
          }
        })}
        {showPlaceholder ? (
          <div className="cline">
            <FlowGlyph g="think" />
            <RollText className="cv shim" text="思考中" />
            <span className="sep">·</span>
            <LiveTimer start={firstCreatedAt} running />
          </div>
        ) : null}
        {isLast && !streaming && interrupted ? (
          <div className="halt">
            <span>回答停在这里</span>
            <button type="button" onClick={onContinue}>
              继续
            </button>
          </div>
        ) : null}
      </div>
      {canAct ? (
        <div className="acts">
          {answerText ? (
            <button className="abtn" type="button" title="复制回答" aria-label="复制回答" onClick={() => void copyAnswer()}>
              <CopyAction size={15} />
            </button>
          ) : null}
          {firstUser ? (
            <button
              className="abtn"
              type="button"
              disabled={sessionStreaming}
              title={sessionStreaming ? "当前会话正在生成，暂不可重新生成" : "重新生成"}
              aria-label="重新生成"
              onClick={() => onRegenerate(turn.id)}
            >
              <RetryAction size={15} />
            </button>
          ) : null}
          <button
            className={`abtn ${feedback === "up" ? "on" : ""}`}
            type="button"
            title="有帮助"
            aria-label="有帮助"
            onClick={() => setFeedback((f) => (f === "up" ? null : "up"))}
          >
            <FeedbackLike size={15} />
          </button>
          <button
            className={`abtn ${feedback === "down" ? "on" : ""}`}
            type="button"
            title="没帮助"
            aria-label="没帮助"
            onClick={() => setFeedback((f) => (f === "down" ? null : "down"))}
          >
            <ThumbsDown size={15} />
          </button>
          <span className="ameta">
            用时 {fmtSec(elapsedMs)} 秒 · {modelId}
          </span>
        </div>
      ) : null}
    </section>
  );
}
