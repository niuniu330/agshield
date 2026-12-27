/**
 * 对话流里的特殊组件（随文：过程与证据长在回答同一条流里）。
 * 样式与动效对齐原型 prototype-ui-shell.html 的「聊天区 · 回合动效与交互」。
 */
import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Bookmark,
  Check,
  ChevronRight,
  Eye,
  FileText,
  Gauge,
  Globe,
  Lock,
  MessageCircle,
  Search,
  Sparkles,
  Square,
} from "lucide-react";
import { useStore } from "../../store";
import { request } from "../../rpc";
import { assetUrl } from "../../lib/assets";
import { useSmoothText } from "../../lib/useSmoothText";
import { PhraseSpans } from "./Markdown";
import type {
  Citation,
  ConversationRow,
  DiagnosisCard,
  PreventionPlan,
  SensorFields,
} from "@agri/domain";

export type GlyphName = "eye" | "think" | "book" | "globe" | "gauge" | "doc" | "check" | "stop" | "alert" | "search";

type IconCmp = React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;

const GLYPHS: Array<[GlyphName, IconCmp]> = [
  ["eye", Eye],
  ["think", Sparkles],
  ["book", BookOpen],
  ["globe", Globe],
  ["gauge", Gauge],
  ["doc", FileText],
  ["check", Check],
  ["stop", Square],
  ["alert", AlertTriangle],
  ["search", Search],
];

/** 阶段图标：所有字形叠放，按 data-g 切换（缩放旋转过渡，同原型 .gl）。 */
export function FlowGlyph({ g }: { g: GlyphName }): React.ReactNode {
  return (
    <span className="gl" data-g={g} aria-hidden="true">
      {GLYPHS.map(([name, Icon]) => (
        <span key={name} className={`gi g-${name}`}>
          <Icon size={16} strokeWidth={1.7} />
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

  if (localStorage.getItem("agri.ui.showReasoning") === "off") return null;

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
        <Sparkles size={14} className="mi" />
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

type ToolRow = ConversationRow & { kind: "toolCall" };

const TOOL_VERBS: Record<string, string> = {
  archive_search: "查阅知识库",
  web_search: "联网补充",
  get_sensor_data: "读取田间环境",
  get_camera_snapshot: "查看田间实况",
  recall_memory: "取用记忆",
  report_diagnosis: "生成诊断结论",
  propose_memory: "提议保存记忆",
  show_image_evidence: "标注图像证据",
  present_prevention_plan: "生成防治建议",
  ask_user: "向你确认",
  show_degrade: "列出可能方向",
  show_notice: "显示提示",
  show_sources: "列出来源",
};

const TOOL_GLYPHS: Record<string, GlyphName> = {
  archive_search: "book",
  web_search: "globe",
  get_sensor_data: "gauge",
  get_camera_snapshot: "eye",
  recall_memory: "book",
  report_diagnosis: "doc",
  propose_memory: "book",
  show_image_evidence: "eye",
  present_prevention_plan: "doc",
  ask_user: "doc",
  show_degrade: "alert",
  show_notice: "alert",
  show_sources: "search",
};

function recordOf(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function firstLine(text: string | undefined, max = 56): string {
  const line = (text ?? "").split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function argDetail(name: string, args: Record<string, unknown>): string {
  const str = (key: string): string => (typeof args[key] === "string" ? (args[key] as string) : "");
  if (name === "archive_search") {
    const q = str("query");
    const ai = str("activeIngredient");
    if (ai) return ai;
    if (q) return `“${q}”`;
    const bits = [str("layer"), str("crop")].filter(Boolean);
    return bits.length > 0 ? bits.join(" · ") : "知识库";
  }
  if (name === "web_search") return `“${str("query")}”`;
  if (name === "get_sensor_data") return "传感器 MCP";
  if (name === "get_camera_snapshot") return "摄像头 MCP";
  if (name === "recall_memory") return str("memoryId") || "记忆";
  if (name === "show_image_evidence") return firstLine(str("title")) || "图像";
  if (name === "present_prevention_plan") return firstLine(str("title")) || "防治方案";
  if (name === "ask_user") return firstLine(str("question"), 40);
  if (name === "show_degrade") return firstLine(str("title")) || "可能方向";
  if (name === "show_notice") return firstLine(str("text"), 40);
  if (name === "show_sources") return `${Array.isArray(args["items"]) ? args["items"].length : 0} 条来源`;
  if (name === "report_diagnosis") return str("entity") || "诊断结论";
  if (name === "propose_memory") return firstLine(str("title")) || "记忆提案";
  return "";
}

function resultDetail(row: ToolRow): string {
  const s = recordOf(row.structured);
  if (row.toolName === "archive_search") {
    if (Array.isArray(row.structured)) return `命中 ${row.structured.length} 条`;
    return firstLine(row.output);
  }
  if (row.toolName === "web_search") {
    if (Array.isArray(row.structured)) return `命中 ${row.structured.length} 条`;
    if (row.output?.includes("未能联网")) return "未能联网";
    if (row.output?.includes("已关闭")) return "已关闭";
    return firstLine(row.output);
  }
  if (row.toolName === "get_sensor_data") return "6 项读数";
  if (row.toolName === "get_camera_snapshot") return "已抓取当前帧";
  if (row.toolName === "recall_memory") return "已取用";
  if (row.toolName === "report_diagnosis") {
    const entity = s?.["entity"];
    const conf = s?.["confidence"];
    if (typeof entity === "string") return `${entity}${typeof conf === "number" ? ` · 置信度 ${conf.toFixed(2)}` : ""}`;
    return firstLine(row.output);
  }
  if (row.toolName === "propose_memory") return "待用户确认";
  if (row.toolName === "show_image_evidence") {
    const boxes = s?.["boxes"];
    return `标出 ${Array.isArray(boxes) ? boxes.length : 0} 处`;
  }
  if (row.toolName === "present_prevention_plan") {
    const plans = s?.["plans"];
    return `${Array.isArray(plans) ? plans.length : 0} 条建议`;
  }
  if (row.toolName === "ask_user") return "等待回答";
  if (row.toolName === "show_degrade") {
    const candidates = s?.["candidates"];
    return `${Array.isArray(candidates) ? candidates.length : 0} 个可能方向`;
  }
  if (row.toolName === "show_notice") return "提示已展示";
  if (row.toolName === "show_sources") {
    const items = s?.["items"];
    return `${Array.isArray(items) ? items.length : 0} 条来源`;
  }
  return firstLine(row.output);
}

export function ToolLineView({ row }: { row: ToolRow }): React.ReactNode {
  const [open, setOpen] = useState(false);
  const running = row.status === "running";
  const failed = row.status === "error";
  const interrupted = row.status === "interrupted";
  const verb = TOOL_VERBS[row.toolName] ?? row.label;
  const glyph: GlyphName = interrupted ? "stop" : failed ? "alert" : (TOOL_GLYPHS[row.toolName] ?? "search");
  const detail = argDetail(row.toolName, row.args);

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

  const out = failed ? firstLine(row.output) || "失败" : interrupted ? "已中断" : resultDetail(row);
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
}: {
  assetId: string;
  title?: string;
  description?: string;
  notes?: string[];
  boxes?: Array<{ label: string; x: number; y: number; w: number; h: number }>;
  sourceLabel?: string;
}): React.ReactNode {
  const [drawn, setDrawn] = useState(false);
  const [big, setBig] = useState(false);
  const list = boxes ?? [];

  useEffect(() => {
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setDrawn(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, []);

  return (
    <div className={`blk evi ${drawn ? "drawn" : ""} ${big ? "big" : ""}`}>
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
          <img src={assetUrl(assetId)} alt={title || "图像证据"} draggable={false} />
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
        {sourceLabel ? <span className="meta">{sourceLabel}</span> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 传感器快照（不可变证据）
// ---------------------------------------------------------------------------

const SENSOR_CELLS: Array<[keyof SensorFields, string]> = [
  ["airTempC", "气温 ℃"],
  ["airHumidityPct", "空气湿度 %"],
  ["leafWetnessPct", "叶面湿度 %"],
  ["lightUmol", "光照 µmol/m²·s"],
  ["soilTempC", "土壤温度 ℃"],
  ["soilHumidityPct", "土壤湿度 %"],
];

export function SensorSnapshotView({ row }: { row: ConversationRow & { kind: "sensorSnapshot" } }): React.ReactNode {
  const time = new Date(row.capturedAt).toLocaleTimeString("zh-CN", { hour12: false });
  return (
    <div className="blk snap">
      <div className="ov">
        <Gauge size={13} />
        <span>引用的田间环境快照</span>
        <span className="right">
          <Lock size={12} />
          <span>{time} · 历史证据，不随看板刷新</span>
        </span>
      </div>
      <div className="sgrid">
        {SENSOR_CELLS.map(([key, label], i) => (
          <div key={key} className="sc" style={{ "--i": i } as React.CSSProperties}>
            <b>{row.fields[key]}</b>
            <small>{label}</small>
          </div>
        ))}
      </div>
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

const CROP_LABELS: Record<string, string> = { rice: "水稻", wheat: "小麦", maize: "玉米" };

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
    <div className={`blk dx ${low ? "low" : ""}`}>
      <div className="ov">
        <FileText size={13} />
        <span>诊断结论</span>
        {card.refused ? (
          <span className="right">
            <AlertTriangle size={12} />
            拒答卡
          </span>
        ) : null}
      </div>
      <div className="dxh">
        <h4>{card.entity}</h4>
        <div className="conf">
          <span>置信度 {card.confidence.toFixed(2)}</span>
          <span className="bar">
            <i style={{ width: `${pct}%` }} />
          </span>
        </div>
      </div>
      <dl>
        <dt>作物</dt>
        <dd>{CROP_LABELS[card.crop] ?? card.crop}</dd>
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
            <dt>关联知识库</dt>
            <dd>
              {card.citations.map((c) => (
                <div key={c.id}>
                  {c.title}（{c.ref}）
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
      {version ? <div className="ver">数据版本：{version}</div> : null}
    </div>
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
  const allChecked = plans.length > 0 && plans.every((p) => p.redLineChecked);
  const redWarn = !redLineSummary && !allChecked;
  const red = redLineSummary ?? (allChecked ? "已核对现行禁限用名录" : "部分方案尚未核对禁限用名录，请以标签登记与当地植保部门指导为准");
  return (
    <div className="blk plan">
      <div className="ov">
        <FileText size={13} />
        <span>{title || "防治建议"}</span>
      </div>
      {plans.map((p, i) => {
        const parts: string[] = [];
        if (p.timing) parts.push(p.timing);
        if (p.dosage) parts.push(p.dosage);
        if (p.phiDays !== undefined) parts.push(`安全间隔期 ${p.phiDays} 天`);
        if (p.note) parts.push(p.note);
        return (
          <div key={i} className="pi">
            <span className="n">{i + 1}</span>
            <div>
              <strong>{p.name}</strong>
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
        {redWarn ? <AlertTriangle size={14} /> : <Check size={14} />}
        <span>{red}</span>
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
        <AlertTriangle size={13} />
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
              <MessageCircle size={14} />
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
      {tone === "warn" ? <AlertTriangle size={14} /> : <MessageCircle size={14} />}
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

  const p = (row.structured ?? {}) as { title?: string; brief?: string; body?: unknown };
  const session = sessions.find((s) => s.id === activeId);
  const ws = workspaces.find((w) => w.id === session?.workspaceId);
  const pack = packs.find((x) => x.id === session?.cropPackId);

  if (state === "saved") {
    return (
      <div className="blk mem ok">
        <Check size={16} />
        <span>已记住。下次在「{ws?.name ?? "默认区"}」的新会话里会用到，可在 设置 › 记忆 里修改或删除。</span>
      </div>
    );
  }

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
      setMemCard(cardKey, "saved");
      showToast(ws ? `记忆已存入「${ws.name}」` : "记忆已保存");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="blk mem">
      <div className="mh">
        <Bookmark size={16} />
        <h4>记住这次诊断？</h4>
        <span className="to">存入 {ws?.name ?? "默认区"}</span>
      </div>
      <div className="msum">
        <b>{p.title ?? "本次诊断"}</b>
        <br />
        {p.brief ?? ""}
      </div>
      {session?.workspaceId ? (
        <div className="macts">
          <button className="btx" type="button" onClick={() => void save()}>
            记住
          </button>
          <button className="bgh" type="button" onClick={() => setMemCard(cardKey, "dismissed")}>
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
