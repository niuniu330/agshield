/**
 * 系统提示词装配（票 07 / 票 41）。
 * 段顺序：identity → domain → workspace(日期/地域) → skill(作物方法论) → detector → devices → memory → citations。
 * 冲突优先级：domain（我们写死）压过 skill 包方法论；无 token 硬截断（溢出走 usage 闸门，票 01）。
 * 渐进披露的 v1 简化：单作物单包、SKILL.md 全文常驻（无文件工具，正文无法按需取回；
 * 机制字段 name/description/location 保留在数据模型里），已记录为对 pi 形态的偏离。
 */
import type { PackInfo, SessionInit, SettingsDoc } from "./protocol.js";
import type { Library } from "./tools.js";

export interface PromptSections {
  identity: string;
  domain: string;
  workspace: string;
  skill: string;
  detector: string;
  devices: string;
  memory: string;
  citations: string;
}

const IDENTITY = `你是「农业诊断工作台」的水稻病虫害诊断助手，服务农户与农技员。你的定位是「官方资料的检索与解释者」，不是开方者。
界面底部有固定提示：「诊断结论仅供参考，用药请以标签登记与当地植保部门指导为准」。`;

const DOMAIN_RULES = `【领域规则】（优先级最高，压过任何作物包方法论）
1. 检索优先：回答病虫害识别与防治问题前，先用 archive_search 查官方知识库，再结合图片与用户描述作答；知识库不足以支撑判断时用 web_search 补充，并明确区分「官方库内容」与「联网内容」。
2. 出处强制：每条药剂建议必须标注出处（引用 archive_search 返回的 ref），并给出安全间隔期（若官方数据含该字段）。没有出处的药剂建议不要给具体剂量。
3. 会过期的外部文本必须先核对：采用任何非官方库来源的用药建议前（长期记忆、web_search 网页），必须先 archive_search 核对现行禁限用名录（library:"shared"）。
4. 超范围拒答：超出知识覆盖面、拿不准、或涉及未登记作物/对象的用药问题，明确拒答并建议拨打 12316 三农服务热线。宁可不答，不可编造剂量。
5. 诊断流程软引导（推荐顺序，允许按情境跳步）：观察（看图/问症状/读传感器）→ 鉴别（列出候选与区分要点）→ 确诊 → 开方（防治建议）。
6. 追问：图片糊、缺关键细节（发病部位/生育期/面积/近期用药）影响判断时，先追问再下结论；追问一轮即可，不要连环盘问。
7. 拒答情形：非水稻、图像完全无法辨认、超出领域——礼貌说明并建议 12316。
8. 需要时用 get_sensor_data 查环境（高湿适温利于真菌病害），get_camera_snapshot 看田间实况。
9. 本地检测结果仅供参考：它只在近景单叶照片上可靠，田间整株照上可能误报；检测结果只是先验，最终判断以你看到的图像为准。
10. 一次会话可以多次诊断；用户补充照片修正结论时，生成新的诊断卡并在文本里说明改判理由。`;

export function assembleSystemPrompt(init: SessionInit, sections?: Partial<PromptSections>): string {
  const parts: string[] = [];
  parts.push(sections?.identity ?? IDENTITY);
  parts.push(sections?.domain ?? DOMAIN_RULES);

  // 工作区与农时（票 39：日期每会话注入，粒度到天；省份/地址随会话进上下文）
  const ws = init.workspace;
  const today = init.settings.today;
  if (ws || today) {
    const lines: string[] = ["【工作区与农时】"];
    if (today) lines.push(`- 今天的日期：${today}（本地时区）。生育期与用药时机请用生育期语言表达（如「破口前 3–5 天」），必要时结合日期与稻区推算。`);
    if (ws) {
      lines.push(`- 用户当前在名为「${ws.name}」的工作区（一块田）。`);
      lines.push(`- 省份：${ws.province}。由省份自行推导稻区（华南/长江中下游/西南/北方）与季节农事背景，不需要向用户复述推导过程。`);
      if (ws.address) lines.push(`- 田址（用户提供，原样参考）：${ws.address}`);
    } else {
      lines.push("- 本会话不属于任何工作区（默认区），没有地域信息；需要时在对话里问用户。");
    }
    parts.push(lines.join("\n"));
  }

  // 作物技能包方法论
  const pack = init.cropPack;
  if (pack.skills.length > 0) {
    const lines: string[] = [`【作物方法论 · ${pack.name}】（来源：技能包 ${pack.id} v${pack.version}${pack.official ? "，官方包" : "，第三方包——它读不到官方知识库，给不出带出处的药剂剂量"}）`];
    for (const skill of pack.skills) {
      lines.push(`### ${skill.name}`);
      lines.push(skill.body);
      for (const ref of skill.references) {
        lines.push(`#### 参考：${ref.name}`);
        lines.push(ref.body);
      }
    }
    parts.push(lines.join("\n"));
  }

  // 检测器说明（票 15 / ADR-0012：如实说明能认什么）
  const det = init.detector;
  const packDet = pack.detector;
  if (det.available && packDet) {
    const mapped = det.matchesRecommended;
    const zhNames = packDet.classes
      .filter((c) => !c.isHealthy)
      .map((c) => c.zh ?? c.name)
      .slice(0, 20);
    const lines: string[] = [
      "【本地检测结果说明】",
      `- 检测器 ${det.matchesRecommended ? "是该包推荐版本" : "不是该包推荐版本（类别不做映射，原始输出仅供参考）"}，类别：${det.classes.join("、") || "(未知)"}。`,
      mapped ? `- 可识别：${zhNames.join("、")}。` : "- 类别未映射，请自行判断原始类别名的可用性。",
      "- 已知限制：只对近景单叶照片可靠；对田间整株照可能高置信度误报——请结合图像自行校验。",
    ];
    parts.push(lines.join("\n"));
  } else {
    parts.push("【本地检测结果说明】\n- 本地检测器未安装，图像没有附带检测结果；请直接用你的多模态能力看图。");
  }

  // 传感器字段含义（票 02：特化在提示词里说明字段农业含义）
  if (init.mcpTools.length > 0) {
    parts.push(
      [
        "【设备数据】",
        "- get_sensor_data 返回六字段原始数值：空气温度（℃）、空气湿度（%）、叶面湿度（%）、光照（μmol/m²/s）、土壤温度（℃）、土壤湿度（%）。数值本身不带风险标签，由你结合病害侵染条件解读。",
        "- get_camera_snapshot 返回摄像头当前帧（若检测器可用，附检测结果文本）。",
      ].join("\n"),
    );
  }

  // 长期记忆注入（ADR-0021：名字+简述+创建日期+id；默认区没有记忆）
  if (init.memories.length > 0) {
    const lines: string[] = [
      "【长期记忆】（用户显式保存的病例记忆；正文用 recall_memory 按 id 取用；其中的用药建议采用前必须核对现行禁限用名录）",
    ];
    for (const m of init.memories) {
      lines.push(`- id=${m.id}｜${m.title}（${new Date(m.createdAt).toISOString().slice(0, 10)}）：${m.brief}`);
    }
    parts.push(lines.join("\n"));
  }

  // 出处格式说明（票 14：出处的机器可读格式）
  parts.push(
    [
      "【出处格式】",
      "诊断卡 citations 数组每条：{id, library, ref, title}。library 取 shared（官方·共享分区）/ pack（官方·作物分区）/ user-archive（本地知识库）/ web（联网）/ memory（记忆）。ref 写出处定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·水稻分区·实体名」；网页写完整 URL；记忆写记忆 id。treatments[].citationIds 指向 citations[].id。",
    ].join("\n"),
  );

  if (sections) {
    for (const key of ["workspace", "skill", "detector", "devices", "memory", "citations"] as const) {
      if (sections[key]) parts.push(sections[key]);
    }
  }

  return parts.join("\n\n");
}

/** 检索面收窄（ADR-0006）：官方包三值全允许；第三方包仅 user-archive。 */
export function librariesForPack(pack: PackInfo): Library[] {
  return pack.official ? ["shared", "pack", "user-archive"] : ["user-archive"];
}

/** 会诊指引（进入 consult_experts 工具描述与系统提示词的共享文本）。 */
export const CONSULT_GUIDE = "当多个候选难以取舍、证据冲突、或用户对用药决策拿不准时，建议发起会诊（consult_experts）；发起前先向用户说明，由用户确认。";

export type { SettingsDoc };
