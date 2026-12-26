import { useEffect, useRef, useState } from "react";

const PUNCT = "，。；：、？！,.;:!?";

/** 从 from 起取下一个短语（含结尾标点/换行）；到文本末尾返回 text.length。 */
export function nextPhraseEnd(text: string, from: number): number {
  if (from >= text.length) return text.length;
  let i = from;
  while (i < text.length) {
    const ch = text[i] ?? "";
    i += 1;
    if (ch === "\n") break;
    // 小数点不切短语（如 0.85、27.1）
    if (ch === "." && /\d/.test(text[i] ?? "")) continue;
    if (PUNCT.includes(ch)) {
      while (i < text.length && PUNCT.includes(text[i] ?? "")) i += 1;
      break;
    }
  }
  return i;
}

/**
 * 流式文本平滑揭示（原型「逐短语淡入，无打字机」）：
 * - 挂载时已完成的行（streaming=false）直接全量显示，历史记录不做动画；
 * - 挂载时仍在流式（或文本还在增长）的行从 0 开始逐短语露出，积压越多追赶越快；
 * - 行已结束但尚未追完时继续快放收尾，避免内容丢失。
 */
export function useSmoothText(text: string, streaming: boolean): { shown: string; revealing: boolean; animate: boolean } {
  const animateRef = useRef(streaming);
  if (streaming) animateRef.current = true;
  const [shownLen, setShownLen] = useState(() => (streaming ? 0 : text.length));

  useEffect(() => {
    if (!animateRef.current) return;
    if (shownLen > text.length) {
      setShownLen(text.length);
      return;
    }
    if (shownLen >= text.length) return;
    const backlog = text.length - shownLen;
    const timer = setTimeout(
      () => {
        let next = shownLen;
        const budget = backlog > 600 ? 6 : backlog > 240 ? 3 : backlog > 80 ? 2 : 1;
        for (let k = 0; k < budget && next < text.length; k += 1) {
          next = nextPhraseEnd(text, next);
        }
        setShownLen(next);
      },
      backlog > 240 ? 16 : 32,
    );
    return () => clearTimeout(timer);
  }, [text, streaming, shownLen]);

  const revealing = animateRef.current && shownLen < text.length;
  // animate 在本行生命周期内保持稳定：只标记「新出现的短语 span 播放一次淡入」，
  // 不能随 revealing 反复切换，否则每次追平 text 都会卸载再重挂 .ck span 导致频闪。
  return { shown: text.slice(0, Math.min(shownLen, text.length)), revealing, animate: animateRef.current };
}
