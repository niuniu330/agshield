/**
 * 流式 Markdown 渲染（React 节点而非 innerHTML）：
 * 逐短语淡入（.ck），结构稳定复用 key，不重播已完成段落的动画；静态/历史行直接全量渲染。
 */
import React, { Fragment } from "react";
import { useSmoothText } from "../../lib/useSmoothText";

type Block =
  | { type: "h"; level: number; text: string }
  | { type: "p"; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "table"; rows: string[][] }
  | { type: "pre"; text: string; lang: string };

/** 把纯文本切成短语 span；span 结构始终稳定，animate 只控制是否带淡入类，避免切换时卸载重挂。 */
export function PhraseSpans({ text, kp, animate }: { text: string; kp: string; animate: boolean }): React.ReactNode {
  if (!text) return null;
  const re = /[^，。；：、？！,.;:!?\n]+[，。；：、？！,.;:!?\n]?/g;
  const out: React.ReactNode[] = [];
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    out.push(
      <span className={animate ? "ck" : undefined} key={`${kp}-${i}`}>
        {m[0]}
      </span>,
    );
    i += 1;
  }
  return <>{out}</>;
}

function Inline({ text, kp, animate }: { text: string; kp: string; animate: boolean }): React.ReactNode {
  const out: React.ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) {
      const chunk = text.slice(last, m.index);
      out.push(<PhraseSpans key={`${kp}-t${idx}`} kp={`${kp}-t${idx}`} text={chunk} animate={animate} />);
    }
    idx += 1;
    if (m[1] !== undefined) {
      out.push(
        <strong key={`${kp}-b${idx}`}>
          <PhraseSpans kp={`${kp}-b${idx}`} text={m[1]} animate={animate} />
        </strong>,
      );
    } else if (m[2] !== undefined) {
      out.push(<code key={`${kp}-c${idx}`}>{m[2]}</code>);
    } else if (m[3] !== undefined && m[4] !== undefined) {
      out.push(
        <a key={`${kp}-a${idx}`} href={m[4]} target="_blank" rel="noreferrer">
          {m[3]}
        </a>,
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) {
    out.push(<PhraseSpans key={`${kp}-tail`} kp={`${kp}-tail`} text={text.slice(last)} animate={animate} />);
  }
  return <>{out}</>;
}

function parseBlocks(src: string): Block[] {
  const lines = src.split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = (lines[i] ?? "").trimEnd();
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = /^```(\w*)\s*$/.exec(line.trim());
    if (fence) {
      const lang = fence[1] ?? "";
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test((lines[i] ?? "").trim())) {
        body.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      blocks.push({ type: "pre", text: body.join("\n"), lang });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading && heading[1] && heading[2] !== undefined) {
      blocks.push({ type: "h", level: Math.min(heading[1].length + 2, 5), text: heading[2] });
      i += 1;
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trimEnd())) {
        items.push((lines[i] ?? "").trimEnd().replace(/^[-*]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }
    if (/^\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test((lines[i] ?? "").trimEnd())) {
        items.push((lines[i] ?? "").trimEnd().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }
    if (/^\|.*\|$/.test(line.trim())) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|$/.test((lines[i] ?? "").trim())) {
        const cells = (lines[i] ?? "")
          .trim()
          .split("|")
          .slice(1, -1)
          .map((c) => c.trim());
        i += 1;
        if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
        rows.push(cells);
      }
      blocks.push({ type: "table", rows });
      continue;
    }
    blocks.push({ type: "p", text: line });
    i += 1;
  }
  return blocks;
}

export function MarkdownView({ text, streaming }: { text: string; streaming?: boolean }): React.ReactNode {
  const isStreaming = Boolean(streaming);
  const { shown, revealing, animate } = useSmoothText(text, isStreaming);
  const blocks = parseBlocks(shown);
  return (
    <div className="md">
      {blocks.map((b, bi) => {
        const isLast = bi === blocks.length - 1;
        const caret = isLast && (isStreaming || revealing) ? <i className="caret" /> : null;
        switch (b.type) {
          case "h": {
            const Tag = (`h${b.level}` as "h3" | "h4" | "h5");
            return (
              <Tag key={bi}>
                <Inline text={b.text} kp={`b${bi}`} animate={animate} />
                {caret}
              </Tag>
            );
          }
          case "p":
            return (
              <p key={bi}>
                <Inline text={b.text} kp={`b${bi}`} animate={animate} />
                {caret}
              </p>
            );
          case "ul":
          case "ol": {
            const Tag = b.type;
            return (
              <Tag key={bi}>
                {b.items.map((it, ii) => (
                  <li key={ii}>
                    <Inline text={it} kp={`b${bi}-i${ii}`} animate={animate} />
                    {ii === b.items.length - 1 ? caret : null}
                  </li>
                ))}
              </Tag>
            );
          }
          case "table":
            return (
              <Fragment key={bi}>
                <div className="md-table">
                  {b.rows.map((row, ri) => (
                    <div key={ri} className="md-row">
                      {row.map((c, ci) => (
                        <span key={ci}>
                          <Inline text={c} kp={`b${bi}-r${ri}c${ci}`} animate={animate} />
                        </span>
                      ))}
                    </div>
                  ))}
                </div>
                {caret}
              </Fragment>
            );
          case "pre":
            return (
              <Fragment key={bi}>
                <pre>
                  <code>{b.text}</code>
                </pre>
                {caret}
              </Fragment>
            );
          default:
            return null;
        }
      })}
      {blocks.length === 0 && revealing ? (
        <p>
          <i className="caret" />
        </p>
      ) : null}
    </div>
  );
}
