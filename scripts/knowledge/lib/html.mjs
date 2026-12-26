/** HTML 文本工具（独立于 util 以保持 parser 可单测）。 */
import { decodeEntities } from "./util.mjs";

/** HTML → 纯文本（保留换行语义）。用于取证/抽取原文。 */
export function readHtmlText(html) {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<style\b[\s\S]*?<\/style>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?(?:td|th|tr|p|div|br|li|h[1-6]|table)[^>]*>/gi, "\n")
      .replace(/<\/?(?:span|b|strong|font)[^>]*>/gi, "")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** HTML → 非空文本行数组。 */
export function textLinesFromHtml(html) {
  return readHtmlText(html)
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
