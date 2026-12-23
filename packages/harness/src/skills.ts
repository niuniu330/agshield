/**
 * Agent Skills 规范的最小实现：解析 SKILL.md 的 frontmatter（name / description）。
 * 渐进披露形态见票 11；v1 的注入策略见 packages/domain/src/prompt.ts。
 */

export interface SkillMeta {
  name: string;
  description: string;
  /** SKILL.md 正文（frontmatter 之后）。 */
  body: string;
  /** 来源路径（注入提示词里的 location 字段）。 */
  location: string;
}

/** 解析 YAML 子集 frontmatter：仅支持 `key: value` 行。 */
export function parseSkillMarkdown(text: string, location: string): SkillMeta {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta: { name?: string; description?: string } = {};
  let body = text;
  if (m && m[1]) {
    body = text.slice(m[0].length);
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!kv || !kv[1]) continue;
      const key = kv[1];
      const value = kv[2]?.trim() ?? "";
      if (key === "name") meta.name = value;
      if (key === "description") meta.description = value;
    }
  }
  return {
    name: meta.name ?? "",
    description: meta.description ?? "",
    body: body.trim(),
    location,
  };
}
