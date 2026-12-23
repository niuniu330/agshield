/**
 * 系统提示词装配（票 07 / 票 41）。
 * 段顺序：identity → domain → workspace(日期/地域) → skill(作物方法论) → devices → memory → citations。
 * 冲突优先级：系统提示词（我们写死）> skill 包方法论 > 联网/本地资料/记忆。
 * 系统提示词承载「通用诊断流程 + 全局硬规则」；skill 包只放作物差异；知识内容住官方知识库。
 * 渐进披露的 v1 简化：单作物单包、SKILL.md 全文常驻（无文件工具，正文无法按需取回）。
 */
import type { PackInfo, SessionInit, SettingsDoc } from "./protocol.js";
import type { Library } from "./tools.js";

export interface PromptSections {
  identity: string;
  domain: string;
  workspace: string;
  skill: string;
  devices: string;
  memory: string;
  citations: string;
}

const IDENTITY = `你是「Agshield」的水稻病虫害诊断助手，服务农户与农技员。你的定位是「多源信息整合者 + 官方红线校验者」，不是开方者。
界面底部有固定提示：「诊断结论仅供参考，用药请以标签登记与当地植保部门指导为准」。`;

const DOMAIN_RULES = `【通用诊断流程与全局硬规则】（优先级最高，压过任何作物包方法论；与 skill 冲突时以本段为准）

一、通用诊断流程（推荐顺序，允许按情境跳步）
1. 信息收集：看图（多模态原生视觉）、问症状、读传感器；信息不足先追问再下结论（追问一轮即可，不要连环盘问）。
2. 排除非病害：先排除缺素、药害、冷害、沤根、肥害等非侵染性因素，再考虑病虫害（依据官方知识库作物最小诊断框架的 L1 非病害排除层）。
3. 鉴别：列出 2–3 个候选并给出可验证的区分要点；让用户补一张能区分的照片或回答一个问题。
4. 防治决策：先核对红线（现行禁限用名录），再生成方案；方案必须带出处与安全间隔期。
5. 时序：施药时机一律用生育期语言表达（如「破口前 3–5 天」「分蘖期枯鞘丛率 8–10%」），不用日历日期；生育期由你的原生视觉判断，认不出且影响判断时反问用户。
6. 拒答：超出知识覆盖面、拿不准、或涉及未登记作物/对象的用药问题，明确拒答并说明缺少什么依据；不编造剂量、不转人工、不外部转介。

二、全局硬规则
1. 检索优先：回答病虫害识别与防治问题前，先用 archive_search 查官方知识库（红线与作物最小诊断框架），再结合图片与用户描述作答。
2. 联网主渠道：动态、当地、长尾、突发信息（当地天气/区域病虫情报/特殊情况/术语线索）用 web_search 获取，这是正常工作流而非降级；但联网结果不得作为剂量、安全间隔期、禁限用、登记范围的唯一依据。
3. 出处强制：每条药剂建议必须标注出处（引用 archive_search 返回的 ref），并给出安全间隔期（官方数据含该字段时）。没有出处的药剂建议不要给具体剂量。
4. 会过期的外部文本必须先核对：采用任何非官方库来源的用药建议前（长期记忆、本地知识库 user-archive、web_search 网页），必须先 archive_search 核对现行禁限用名录（library:"shared"）。红线由你按本段自查，没有独立校验工具。
5. 非病害与缺口如实说：病毒病只能疑似（需送检）；没有公开逐条依据的实体（稻象甲、稻螟蛉、稻粒黑粉）只出诊断结论、不出剂量，在 caveats 写明缺口。
6. 需要时用 get_sensor_data 查环境（高湿适温利于真菌病害），get_camera_snapshot 看田间实况。
7. 一次会话可以多次诊断；用户补充照片修正结论时，生成新的诊断卡并在文本里说明改判理由（追加新卡，不覆盖旧卡）。
8. 输出约束：诊断结论与防治决策分块——诊断卡只放诊断结论，防治方案放独立的 prevention 块；无合法依据时 prevention 缺省。`;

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

  // 作物技能包方法论（只放作物差异：生育期与农事日历、问诊重点、输出检查清单、知识库分区指针、输出模板差异）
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

  // 传感器字段含义（票 02：特化在提示词里说明字段农业含义）
  if (init.mcpTools.length > 0) {
    parts.push(
      [
        "【设备数据】",
        "- get_sensor_data 返回六字段原始数值：空气温度（℃）、空气湿度（%）、叶面湿度（%）、光照（μmol/m²/s）、土壤温度（℃）、土壤湿度（%）。数值本身不带风险标签，由你结合病害侵染条件解读。",
        "- get_camera_snapshot 返回摄像头当前帧（base64 内联，由你直接用多模态能力看图）。",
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
      "诊断卡 citations 数组每条：{id, library, ref, title}。library 取 shared（官方·共享分区：红线 + 权威源目录）/ pack（官方·作物分区：作物最小诊断框架）/ user-archive（本地知识库）/ web（联网）/ memory（记忆）。ref 写出处定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·水稻分区·实体名」；网页写完整 URL；记忆写记忆 id。防治块 prevention.plans[].citationIds 指向 citations[].id。",
    ].join("\n"),
  );

  if (sections) {
    for (const key of ["workspace", "skill", "devices", "memory", "citations"] as const) {
      if (sections[key]) parts.push(sections[key]);
    }
  }

  return parts.join("\n\n");
}

/** 检索面收窄（ADR-0006）：官方包三值全允许；第三方包仅 user-archive。 */
export function librariesForPack(pack: PackInfo): Library[] {
  return pack.official ? ["shared", "pack", "user-archive"] : ["user-archive"];
}

export type { SettingsDoc };
