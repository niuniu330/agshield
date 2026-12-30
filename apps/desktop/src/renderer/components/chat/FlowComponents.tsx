/**
 * 对话流里的特殊组件（随文：过程与证据长在回答同一条流里）。
 * 样式与动效对齐原型 prototype-ui-shell.html 的「聊天区 · 回合动效与交互」。
 */
import React, { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  Alert,
  BannedRedline,
  Book,
  ChatThread,
  Check,
  DegradeNotice,
  DiagnosisCard as DiagnosisCardIcon,
  EyeLive,
  FileIcon,
  GaugeEnv,
  GlobeWeb,
  MemoryProposal,
  PreventionSpray,
  Search,
  StopGenerate,
  ThinkSpark,
} from "../icons";
import { useStore, uiPrefs } from "../../store";
import { request } from "../../rpc";
import { assetUrl } from "../../lib/assets";
import { useSmoothText } from "../../lib/useSmoothText";
import { PhraseSpans } from "./Markdown";
import { SENSOR_FIELD_LABELS, cropLabel, isPesticidePlan, memoryProposalStructuredSchema, toolPresentation } from "@agri/domain";
import type {
  Citation,
  ConversationRow,
  DiagnosisCard,
  MemoryBody,
  PreventionPlan,
  ToolCallRow,
  ToolGlyph,
} from "@agri/domain";

type IconCmp = (props: { size?: number; strokeWidth?: number; className?: string }) => React.ReactNode;

const GLYPHS: Array<[ToolGlyph, IconCmp]> = [
  ["eye", EyeLive],
  ["think", ThinkSpark],
  ["book", Book],
  ["globe", GlobeWeb],
  ["gauge", GaugeEnv],
  ["doc", FileIcon],
  ["check", Check],
  ["stop", StopGenerate],
  ["alert", Alert],
  ["search", Search],
  ["diagnosis", DiagnosisCardIcon],
  ["prevention", PreventionSpray],
];

/** 阶段图标：所有字形叠放，按 data-g 切换（缩放旋转过渡，同原型 .gl）。 */
export function FlowGlyph({ g }: { g: ToolGlyph }): React.ReactNode {
  return (
    <span className="gl" data-g={g} aria-hidden="true">
      {GLYPHS.map(([name, Icon]) => (
        <span key={name} className={`gi g-${name}`}>
          <Icon size={17} strokeWidth={1.7} />
        </span>
      ))}
    </span>
  );
}

export function fmtSec(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

/** 纵向滚动换字：旧行上移淡出，新行自下而上。 */
export function RollText({ text, className }: { text: string; className?: string }): React.ReactNode {
  const [cur, setCur] = useState(text);
  const [prev, setPrev] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (text === cur) return;
    setPrev(cur);
    setCur(text);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setPrev(null), 320);
  }, [text, cur]);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  return (
    <span className={`roll ${className ?? ""}`}>
      <span key={`cur-${cur}`} className="rl">
        {cur}
      </span>
      {prev !== null ? (
        <span key={`prev-${prev}`} className="rl out">
          {prev}
        </span>
      ) : null}
    </span>
  );
}

/** 计时器：运行中每 100ms 刷新；左对齐小字样式（同工具 detail），tabular-nums 防抖动。 */
export function LiveTimer({ start, running, ms }: { start: number; running: boolean; ms?: number }): React.ReactNode {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || ms !== undefined) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [running, ms]);
  const value = ms !== undefined ? ms : Math.max(0, (running ? now : Date.now()) - start);
  return <span className="cd think-time">{fmtSec(value)} 秒</span>;
}

// ---------------------------------------------------------------------------
// 思考过程
// ---------------------------------------------------------------------------

export function ReasoningView({ row }: { row: ConversationRow & { kind: "reasoning" } }): React.ReactNode {
  const streaming = row.status === "streaming";
  const { shown, animate } = useSmoothText(row.text, streaming);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ more: false, scrolled: false });

  const syncEdge = (): void => {
    const el = boxRef.current;
    if (!el) return;
    const next = { more: el.scrollHeight > el.clientHeight + 2, scrolled: el.scrollTop > 0 };
    setEdge((prev) => (prev.more === next.more && prev.scrolled === next.scrolled ? prev : next));
  };

  useEffect(() => {
    const el = boxRef.current;
    if (streaming && el) el.scrollTop = el.scrollHeight;
    syncEdge();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, streaming]);

  if (!uiPrefs.get("showReasoning")) return null;

  if (streaming) {
    return (
      <div className="think-live">
        <div className="cline">
          <FlowGlyph g="think" />
          <RollText className="cv shim" text="思考中" />
          <span className="sep">·</span>
          <LiveTimer start={row.createdAt} running />
        </div>
        <div
          ref={boxRef}
          className={`musing ${edge.more ? "more" : ""} ${edge.scrolled ? "scrolled" : ""}`}
          onScroll={syncEdge}
        >
          {shown.split("\n").map((line, li) => (
            <React.Fragment key={li}>
              {li > 0 ? <br /> : null}
              <PhraseSpans text={line} kp={`think-${li}`} animate={animate} />
            </React.Fragment>
          ))}
        </div>
      </div>
    );
  }

  const ms = row.durationMs ?? Math.max(0, Date.now() - row.createdAt);
  return (
    <div className="think-done">
      <button
        type="button"
        className={`mus-cap ${open ? "open" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ThinkSpark size={15} className="mi" />
        <span>思考了 {fmtSec(ms)} 秒</span>
        <ChevronRight size={12} className="ch" />
      </button>
      <div className={`mus-wrap ${open ? "open" : ""}`}>
        <div className="mus-inner">
          <div className="musing">
            {row.text.split("\n").map((line, li) => (
              <React.Fragment key={li}>
                {li > 0 ? <br /> : null}
                {line}
              </React.Fragment>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 工具调用：运行中是状态行，结束后原地变证据行（可点开输出）
// ---------------------------------------------------------------------------

function firstLine(text: string | undefined, max = 56): string {
  const line = (text ?? "").split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export function ToolLineView({ row }: { row: ToolCallRow }): React.ReactNode {
  const [open, setOpen] = useState(false);
  const running = row.status === "running";
  const failed = row.status === "error";
  const interrupted = row.status === "interrupted";
  const presentation = toolPresentation(row.toolName);
  const verb = running ? (presentation?.verb ?? row.label) : (presentation?.doneVerb ?? presentation?.verb ?? row.label);
  const glyph: ToolGlyph = interrupted ? "stop" : failed ? "alert" : (presentation?.glyph ?? "search");
  const detail = presentation?.argDetail(row.args) ?? "";

  if (running) {
    return (
      <div className="cline">
        <FlowGlyph g={glyph} />
        <RollText className="cv shim" text={verb} />
        <span className="sep" style={{ visibility: detail ? "visible" : "hidden" }}>
          ·
        </span>
        <RollText className="cd" text={detail} />
      </div>
    );
  }

  const out = failed ? firstLine(row.output) || "失败" : interrupted ? "已中断" : (presentation?.resultDetail(row) ?? firstLine(row.output));
  const hasOutput = Boolean(row.output && row.output.trim());
  return (
    <div className="ev-wrap">
      <button
        type="button"
        className={`evline ${failed || interrupted ? "warn" : ""} ${hasOutput ? "clickable" : ""}`}
        onClick={() => {
          if (hasOutput) setOpen((v) => !v);
        }}
        title={hasOutput ? (open ? "收起工具输出" : "查看工具输出") : undefined}
      >
        <span className="ei">
          <FlowGlyph g={glyph} />
        </span>
        <span className="ev">{verb}</span>
        <span className="ed">{out}</span>
      </button>
      {open && hasOutput ? <pre className="ev-out">{row.output}</pre> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 图像证据（模型直接视觉识别后标注；无 YOLO）
// ---------------------------------------------------------------------------

export function ImageEvidenceView({
  assetId,
  title,
  description,
  notes,
  boxes,
  sourceLabel,
  meta,
}: {
  assetId: string;
  title?: string;
  description?: string;
  notes?: string[];
  boxes?: Array<{ label: string; x: number; y: number; w: number; h: number }>;
  sourceLabel?: string;
  /** 收尾一行的小字（如「摄像头 · 20:27:04」），不解释、只留事实。 */
  meta?: string;
}): React.ReactNode {
  const [open, setOpen] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [big, setBig] = useState(false);
  const list = boxes ?? [];

  useEffect(() => {
    if (!open) return;
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setDrawn(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, [open]);

  return (
    <div className="ev-wrap">
      <button
        type="button"
        className={`evline clickable ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={open ? "收起" : "查看图片"}
      >
        <span className="ei">
          <FlowGlyph g="eye" />
        </span>
        <span className="ev">查看田间实况</span>
        <span className="ed">{title ?? "摄像头画面"}{meta && title ? ` · ${meta}` : ""}</span>
        <ChevronRight size={13} className="ev-chev" />
      </button>
      {open ? (
        <div className={`evi ev-body ${drawn ? "drawn" : ""} ${big ? "big" : ""}`}>
          <div
            className="pic"
            role="button"
            tabIndex={0}
            title={big ? "缩小" : "放大"}
            onClick={() => setBig((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setBig((v) => !v);
              }
            }}
          >
            <div className="pic-in">
              <img src={assetUrl(assetId, !big)} alt={title || "图像证据"} draggable={false} />
              {list.length > 0 ? (
                <svg className="ovl" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  {list.map((b, i) => (
                    <rect
                      key={i}
                      className="det"
                      x={b.x * 100}
                      y={b.y * 100}
                      width={b.w * 100}
                      height={b.h * 100}
                      pathLength={100}
                      vectorEffect="non-scaling-stroke"
                      fill="none"
                    />
                  ))}
                </svg>
              ) : null}
              {list.map((b, i) =>
                b.label ? (
                  <span key={i} className="dlab" style={{ left: `${(b.x + b.w / 2) * 100}%`, top: `${b.y * 100}%` }}>
                    {b.label}
                  </span>
                ) : null,
              )}
            </div>
          </div>
          <div className="etxt">
            {title ? <b>{title}</b> : null}
            {description ? <span>{description}</span> : null}
            {(notes ?? []).map((n, i) => (
              <span key={i}>{n}</span>
            ))}
            {sourceLabel || meta ? <span className="meta">{sourceLabel && meta ? `${sourceLabel} · ${meta}` : (sourceLabel ?? meta)}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 传感器快照（不可变证据）
// ---------------------------------------------------------------------------

export function SensorSnapshotView({ row }: { row: ConversationRow & { kind: "sensorSnapshot" } }): React.ReactNode {
  const [open, setOpen] = useState(false);
  const time = new Date(row.capturedAt).toLocaleTimeString("zh-CN", { hour12: false });
  const count = Object.keys(row.fields).length;
  return (
    <div className="ev-wrap">
      <button
        type="button"
        className={`evline clickable ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={open ? "收起" : "查看传感器读数"}
      >
        <span className="ei">
          <FlowGlyph g="gauge" />
        </span>
        <span className="ev">田间环境</span>
        <span className="ed">{count} 项读数 · {time}</span>
        <ChevronRight size={13} className="ev-chev" />
      </button>
      {open ? (
        <div className="blk snap">
          <div className="sgrid">
            {SENSOR_FIELD_LABELS.map(([key, label], i) => (
              <div key={key} className="sc" style={{ "--i": i } as React.CSSProperties}>
                <b>{row.fields[key]}</b>
                <small>{label}</small>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 引用芯片 + 诊断结论卡 + 防治建议 + 来源
// ---------------------------------------------------------------------------

export function CiteChip({
  n,
  citation,
  onCite,
  onCiteHide,
}: {
  n: string;
  citation: Citation;
  onCite?: (el: HTMLElement, c: Citation) => void;
  onCiteHide?: () => void;
}): React.ReactNode {
  return (
    <span
      className="cit"
      tabIndex={0}
      onMouseEnter={(e) => onCite?.(e.currentTarget, citation)}
      onMouseLeave={() => onCiteHide?.()}
      onFocus={(e) => onCite?.(e.currentTarget, citation)}
      onBlur={() => onCiteHide?.()}
    >
      {n}
    </span>
  );
}

export function DiagnosisCardView({
  card,
  onCite,
  onCiteHide,
}: {
  card: DiagnosisCard;
  onCite?: (el: HTMLElement, c: Citation) => void;
  onCiteHide?: () => void;
}): React.ReactNode {
  const kbMeta = useStore((s) => s.kbMeta);
  const low = card.refused || card.confidence < 0.7;
  const pct = Math.round(Math.max(0, Math.min(1, card.confidence)) * 100);
  const version =
    card.dataVersion ?? (kbMeta ? `官方知识库 · 禁限用名录 ${kbMeta.banlistEffectiveFrom} 生效` : undefined);
  return (
    <>
    <div className={`blk dx ${low ? "low" : ""}`}>
      <div className="ov">
        <DiagnosisCardIcon size={15} />
        <span>诊断结论</span>
        {card.refused ? (
          <span className="right">
            <Alert size={15} />
            依据不足
          </span>
        ) : null}
      </div>
      <div className="dxh">
        <h4>{card.entity}</h4>
        <div className="conf">
          <span>置信度 {pct}%</span>
          <span className="bar">
            <i style={{ width: `${pct}%` }} />
          </span>
        </div>
      </div>
      <dl>
        <dt>作物</dt>
        <dd>{cropLabel(card.crop)}</dd>
        {card.site ? (
          <>
            <dt>危害部位</dt>
            <dd>{card.site}</dd>
          </>
        ) : null}
        {card.severity ? (
          <>
            <dt>严重程度</dt>
            <dd>{card.severity}</dd>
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
        {card.evidence.length > 0 || card.citations.length > 0 ? (
          <>
            <dt>依据</dt>
            <dd>
              {card.evidence.join("；")}
              {card.citations.map((c) => (
                <CiteChip key={c.id} n={c.id} citation={c} onCite={onCite} onCiteHide={onCiteHide} />
              ))}
            </dd>
          </>
        ) : null}
        {card.citations.length > 0 ? (
          <>
            <dt>参考来源</dt>
            <dd>
              {card.citations.map((c) => (
                <div key={c.id}>
                  [{c.id}] {c.title}（{c.ref}）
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
        {card.escalate && <><dt>处置建议</dt><dd>{card.escalate}</dd></>}
      </dl>
      {version ? <div className="ver">数据版本：{version}</div> : null}
    </div>
    {card.prevention?.plans.length ? <PreventionPlanView {...card.prevention} citations={card.citations}
      onCite={onCite} onCiteHide={onCiteHide} /> : null}
    </>
  );
}

export function PreventionPlanView({
  title,
  plans,
  redLineSummary,
  citations,
  onCite,
  onCiteHide,
}: {
  title?: string;
  plans: PreventionPlan[];
  redLineSummary?: string;
  citations?: Citation[];
  onCite?: (el: HTMLElement, c: Citation) => void;
  onCiteHide?: () => void;
}): React.ReactNode {
  const map = new Map((citations ?? []).map((c) => [c.id, c]));
  // 红线横幅只看药剂方案：农艺措施（监测/时机安排/释放天敌）不涉及禁限用名录，不应触发黄色警告。
  const chemicalPlans = plans.filter((p) => isPesticidePlan(p));
  const allChecked = chemicalPlans.length > 0 && chemicalPlans.every((p) => p.redLineChecked);
  const redWarn = chemicalPlans.length > 0 && !allChecked;
  const red =
    redLineSummary ??
    (chemicalPlans.length === 0
      ? "本卡为农艺措施，不涉及农药禁限用名录"
      : allChecked
        ? "已核对现行禁限用名录"
        : "部分方案尚未核对禁限用名录，请以标签登记与当地植保部门指导为准");
  return (
    <div className="blk plan">
      <div className="ov">
        <PreventionSpray size={15} />
        <span>{title || "防治建议"}</span>
      </div>
      {plans.map((p, i) => {
        const parts: string[] = [];
        if (p.timing) parts.push(p.timing);
        if (p.dosage) parts.push(p.dosage);
        if (p.phiDays !== undefined) parts.push(`安全间隔期 ${p.phiDays} 天`);
        if (p.note) parts.push(p.note);
        const chemical = isPesticidePlan(p);
        return (
          <div key={i} className="pi">
            <span className="n">{i + 1}</span>
            <div>
              <strong>{p.name}</strong>
              {!chemical ? <span className="badge mute">农艺措施</span> : null}
              {parts.length > 0 ? `：${parts.join("；")}` : ""}
              {p.citationIds.map((id) => {
                const c = map.get(id);
                // 失效引用（历史数据可能引用已不存在的 citation）不裸露内部 id，明确标「出处缺失」
                return c ? (
                  <CiteChip key={id} n={id} citation={c} onCite={onCite} onCiteHide={onCiteHide} />
                ) : (
                  <span key={id} className="cit" title={`引用的出处 ${id} 缺失`} style={{ color: "var(--warn)", cursor: "help" }}>
                    出处缺失
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className={`red ${redWarn ? "warn" : ""}`}>
        {redWarn ? <BannedRedline size={15} /> : <Check size={15} />}
        <span>{red}{redWarn && redLineSummary ? " · 部分条目尚未核对禁限用名录" : ""}</span>
      </div>
    </div>
  );
}

export function SourcesView({
  items,
}: {
  items: Array<{ id?: string; title: string; ref: string; url?: string }>;
}): React.ReactNode {
  return (
    <div className="blk srcs">
      {items.map((it, i) => (
        <div key={i}>
          <b>[{it.id ?? i + 1}]</b>
          <span title={it.url}>
            {it.title}
            {it.ref ? ` — ${it.ref}` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 降级输出 / 追问 / 提示条 / 记忆确认卡
// ---------------------------------------------------------------------------

export function DegradeView({
  title,
  candidates,
  lacks,
}: {
  title: string;
  candidates: Array<{ name: string; fits: string; need: string }>;
  lacks: string;
}): React.ReactNode {
  return (
    <div className="blk deg">
      <div className="ov">
        <DegradeNotice size={15} />
        <span>{title || "依据不足，先给方向"}</span>
      </div>
      {candidates.map((c, i) => (
        <div key={i} className="cand">
          <b>{c.name}</b>
          <div className="pt">
            {c.fits ? (
              <>
                <i>符合</i>
                {c.fits}
              </>
            ) : null}
            {c.fits && c.need ? <br /> : null}
            {c.need ? (
              <>
                <i>待确认</i>
                {c.need}
              </>
            ) : null}
          </div>
        </div>
      ))}
      {lacks ? (
        <div className="lack">
          <b>还缺什么依据</b>　{lacks}
        </div>
      ) : null}
    </div>
  );
}

export function AskUserView({
  question,
  options,
  interactive,
  onReply,
}: {
  question: string;
  options: Array<{ label: string; reply: string }>;
  interactive: boolean;
  onReply: (text: string) => void;
}): React.ReactNode {
  const [replied, setReplied] = useState(false);
  const disabled = !interactive || replied;
  return (
    <div className="blk ask">
      <div className="qt">{question}</div>
      {options.length > 0 ? (
        <div className="chips">
          {options.map((o, i) => (
            <button
              key={i}
              type="button"
              className="qchip"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                setReplied(true);
                onReply(o.reply);
              }}
            >
              <ChatThread size={15} />
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function NoticeView({ tone, text }: { tone: "info" | "warn"; text: string }): React.ReactNode {
  return (
    <div className={`blk note ${tone === "warn" ? "warn" : ""}`}>
      {tone === "warn" ? <Alert size={15} /> : <ChatThread size={15} />}
      <span>{text}</span>
    </div>
  );
}

/** 记忆确认卡（票 34：行内卡，点击才落库；宿主介导写入）。 */
export function MemoryCardView({ row }: { row: ConversationRow & { kind: "toolCall" } }): React.ReactNode {
  const memCards = useStore((s) => s.memCards);
  const setMemCard = useStore((s) => s.setMemCard);
  const showToast = useStore((s) => s.showToast);
  const sessions = useStore((s) => s.sessions);
  const packs = useStore((s) => s.packs);
  const workspaces = useStore((s) => s.workspaces);
  const activeId = useStore((s) => s.activeSessionId);
  const cardKey = `${activeId ?? ""}:${row.rowId}`;
  const state = memCards[cardKey];
  if (state === "dismissed") return null;

  const parsed = memoryProposalStructuredSchema.safeParse(row.structured ?? {});
  const p = parsed.success ? parsed.data : { title: "", brief: "", body: {} };
  const session = sessions.find((s) => s.id === activeId);
  const ws = workspaces.find((w) => w.id === session?.workspaceId);
  const pack = packs.find((x) => x.id === session?.cropPackId);

  if (state === "saved") {
    return (
      <div className="blk mem ok">
        <Check size={17} />
        <span>已记住。下次在「{ws?.name ?? "默认区"}」的新会话里会用到，可在 设置 › 记忆 里修改或删除。</span>
      </div>
    );
  }

  const save = async (): Promise<void> => {
    try {
      await request("memory.create", {
        workspaceId: session?.workspaceId ?? null,
        crop: pack ? cropLabel(pack.crop) : "",
        title: p.title,
        brief: p.brief,
        body: p.body as MemoryBody,
        sourceSessionId: session?.id,
        rowId: row.rowId,
      });
      setMemCard(cardKey, "saved");
      showToast(ws ? `记忆已存入「${ws.name}」` : "记忆已保存");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const dismiss = async (): Promise<void> => {
    try {
      if (activeId) await request("memory.dismiss", { sessionId: activeId, rowId: row.rowId });
      setMemCard(cardKey, "dismissed");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="blk mem">
      <div className="mh">
        <MemoryProposal size={18} />
        <h4>记住这次诊断？</h4>
        <span className="to">存入 {ws?.name ?? "默认区"}</span>
      </div>
      <div className="msum">
        <b>{p.title || "本次诊断"}</b>
        <br />
        {p.brief}
      </div>
      {session?.workspaceId ? (
        <div className="macts">
          <button className="btx" type="button" onClick={() => void save()}>
            记住
          </button>
          <button className="bgh" type="button" onClick={() => void dismiss()}>
            不用
          </button>
        </div>
      ) : (
        <div className="msum">默认区不保存长期记忆（记忆按工作区隔离）。如需保存病例，请在属于某个工作区的会话中使用。</div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 大图浮层
// ---------------------------------------------------------------------------

export function Lightbox({ src, caption, onClose }: { src: string; caption?: string; onClose: () => void }): React.ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="lb" role="dialog" aria-modal="true" onClick={onClose}>
      <figure onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={caption ?? "图像"} />
        {caption ? <figcaption>{caption}</figcaption> : null}
      </figure>
    </div>
  );
}
