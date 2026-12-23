/** 极简安全 markdown 渲染：先整体转义，再转结构性标记（禁 raw HTML——CSP 与渲染器双保险，票 02 Q8）。 */
export function renderMarkdown(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const blocks = escaped.split(/```/);
  let out = "";
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    if (i % 2 === 1) {
      // 代码块（首行语言标记去掉）
      const body = block.replace(/^[a-zA-Z0-9]*\n/, "");
      out += `<pre><code>${body}</code></pre>`;
      continue;
    }
    out += renderBlock(block);
  }
  return out;
}

function renderBlock(block: string): string {
  const lines = block.split("\n");
  const html: string[] = [];
  let listType: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      closeList();
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading && heading[1] && heading[2] !== undefined) {
      closeList();
      const level = Math.min(heading[1].length + 2, 5);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    const ul = /^[-*]\s+(.*)$/.exec(line);
    if (ul && ul[1] !== undefined) {
      if (listType !== "ul") {
        closeList();
        html.push("<ul>");
        listType = "ul";
      }
      html.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (ol && ol[1] !== undefined) {
      if (listType !== "ol") {
        closeList();
        html.push("<ol>");
        listType = "ol";
      }
      html.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    if (/^\|.*\|$/.test(line)) {
      // 表格：逐行转 tr（首行分隔行跳过）
      const cells = line.split("|").slice(1, -1);
      if (cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c))) continue;
      closeList();
      html.push(`<div class="md-row">${cells.map((c) => `<span>${inline(c.trim())}</span>`).join("")}</div>`);
      continue;
    }
    closeList();
    html.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return html.join("");
}

function inline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="#" data-url="$2">$1</a>');
}
