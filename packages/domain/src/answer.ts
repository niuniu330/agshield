import { cropLabel } from "./crop.js";
import type { Citation, ConversationRow, PreventionPlan } from "./rows.js";

/** 同一回合内旧方案可能沿用诊断卡的引用。禁止借用其他回合的同名编号。 */
export function turnCitations(rows: ConversationRow[]): Citation[] {
  return rows.flatMap((row) => row.kind === "diagnosis" ? row.card.citations : []);
}

function sources(citations: Citation[]): string[] {
  return citations.map((c) => `- [${c.id}] ${c.title}（${c.ref}）${c.url && c.url !== c.ref ? " " + c.url : ""}`);
}

function formatPlans(plans: PreventionPlan[], citations: Citation[], summary?: string): string[] {
  const available = new Set(citations.map((c) => c.id));
  const lines = plans.map((plan) => {
    const refs = plan.citationIds.map((id) => available.has(id) ? "[" + id + "]" : "[出处缺失]");
    const phi = plan.phiDays === undefined ? "" : "安全间隔期 " + plan.phiDays + " 天";
    const checked = plan.redLineChecked ? "已核对禁限用名录" : "尚未核对禁限用名录";
    const details = [plan.name, plan.timing, plan.dosage, phi, plan.note, checked, ...refs];
    return "- " + details.filter(Boolean).join(" · ");
  });
  if (summary) lines.push(summary);
  return lines;
}

/** 复制与 Markdown 导出共用，保留诊断依据、限制和出处。 */
export function formatAnswerRow(row: ConversationRow, fallback: Citation[] = []): string {
  switch (row.kind) {
    case "assistantText":
      return row.text;
    case "diagnosis": {
      const c = row.card;
      const heading = c.refused ? "依据不足" : "诊断结论";
      const lines = [
        "## " + heading + " · " + c.entity,
        "- " + [cropLabel(c.crop), c.site, c.severity, "置信度 " + Math.round(c.confidence * 100) + "%"].filter(Boolean).join(" · "),
        ...c.evidence.map((e) => "- 依据：" + e),
        ...c.differentials.map((d) => "- 鉴别 " + d.name + "：" + d.keyPoint),
        ...c.caveats.map((note) => "- 说明：" + note),
      ];
      if (c.escalate) lines.push("- 处置：" + c.escalate);
      if (c.dataVersion) lines.push("- 数据版本：" + c.dataVersion);
      if (c.prevention?.plans.length) {
        lines.push("", "## 防治决策", ...formatPlans(c.prevention.plans, c.citations, c.prevention.redLineSummary));
      }
      return [...lines, ...sources(c.citations)].join("\n");
    }
    case "preventionPlan": {
      const citations = row.citations.length ? row.citations : fallback;
      return ["## " + row.title, ...formatPlans(row.plans, citations, row.redLineSummary), ...sources(citations)].join("\n");
    }
    case "askUser":
      return [row.question, ...row.options.map((o) => "- " + o.label)].join("\n");
    case "degrade":
      return ["## " + row.title, ...row.candidates.map((c) => "- " + [c.name, c.fits, c.need && "待确认：" + c.need].filter(Boolean).join(" · ")), row.lacks].filter(Boolean).join("\n");
    case "notice":
      return "> " + row.text;
    case "sources":
      return row.items.map((item, i) => {
        const info = [item.title, item.ref, item.url !== item.ref && item.url].filter(Boolean);
        return "- [" + (item.id ?? i + 1) + "] " + info.join(" · ");
      }).join("\n");
    default:
      return "";
  }
}
