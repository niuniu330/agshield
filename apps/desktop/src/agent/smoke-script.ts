/**
 * 冒烟/演示脚本（假 provider）：文本 → report_diagnosis（ADR-0018）。
 * 这是 Agshield 的领域 fixture，不属于通用 harness 底座（ADR-0026）。
 */
import type { FauxScriptStep } from "@agri/harness";

export function smokeFauxScript(): FauxScriptStep[] {
  return [
    {
      thinking: "用户描述叶片发黄卷曲、叶背褐点；先查知识库确认稻飞虱特征。",
      toolCall: { id: "call_1", name: "archive_search", arguments: { library: "pack", query: "稻飞虱 危害 防治" } },
    },
    {
      text: "根据你的描述与检索结果（官方知识库·水稻分区·稻飞虱），判断为稻飞虱为害：成若虫群集稻株基部刺吸汁液，叶面发黄。",
      toolCall: {
        id: "call_2",
        name: "report_diagnosis",
        arguments: {
          entity: "稻飞虱",
          entityType: "insect",
          crop: "水稻",
          site: "稻株基部 · 叶背",
          severity: "中等",
          confidence: 0.86,
          evidence: ["叶片发黄卷曲", "叶背褐色小点", "官方知识库特征吻合"],
          differentials: [{ name: "黑尾叶蝉", keyPoint: "叶蝉体色绿、跳跃性强、中上部取食；飞虱群集基部" }],
          citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "全国农技中心·年度水稻病虫害防控技术方案" }],
          caveats: ["剂量以农药标签与当地植保部门指导为准"],
          refused: false,
        },
      },
    },
    {
      toolCall: { id: "call_redline", name: "check_redline", arguments: { substances: ["吡蚜酮"] } },
    },
    {
      toolCall: {
        id: "call_3",
        name: "report_prevention",
        arguments: {
          title: "防治建议",
          citations: [{ id: "c1", library: "pack", ref: "官方知识库·水稻分区·稻飞虱", title: "全国农技中心·年度水稻病虫害防控技术方案" }],
          plans: [{ name: "吡蚜酮", activeIngredient: "吡蚜酮", timing: "分蘖期百丛虫量 1000 头以上达标防治", citationIds: ["c1"], redLineChecked: true, note: "安全间隔期以农药标签为准" }],
        },
      },
    },
    // 结构化报告允许继续对话，用文本收尾，避免假 provider 重复最后一次工具调用。
    { text: "请对照田间实际情况核实诊断依据。" },
  ];
}
