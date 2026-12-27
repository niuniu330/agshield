/**
 * 系统提示词装配（票 07 / 票 41）。
 * 段顺序：identity → domain → workspace(日期/地域) → skill(作物方法论) → devices → memory → citations。
 * 冲突优先级：系统提示词（我们写死）> skill 包方法论 > 联网/本地资料/记忆。
 * 系统提示词承载「通用诊断流程 + 全局硬规则」；skill 包只放作物差异；知识内容住官方知识库。
 * 渐进披露的 v1 简化：单作物单包、SKILL.md 全文常驻（无文件工具，正文无法按需取回）。
 * 多作物（2026-12-25）：身份、地域/生育期示例、citation 文案按当前 pack/crop 参数化。
 */
import type { KbCrop, PackInfo, SessionInit, SettingsDoc } from "./protocol.js";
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

export interface CropProfile {
  code: KbCrop | null;
  label: string;
  regionHint: string;
  stageExamples: string;
}

const CROP_LABELS: Record<KbCrop, string> = { rice: "水稻", wheat: "小麦", maize: "玉米" };
const CROP_BY_NAME: Record<string, KbCrop> = {
  rice: "rice",
  "水稻": "rice",
  wheat: "wheat",
  "小麦": "wheat",
  maize: "maize",
  "玉米": "maize",
};

/** 按当前技能包解析作物画像：官方包优先 knowledgePointer，其次 crop 名称/代码；第三方包忽略指针、按 crop 展示。 */
export function cropProfileForPack(pack: PackInfo): CropProfile {
  const pointer = pack.official ? pack.knowledgePointer : undefined;
  const cropName = pack.crop.trim();
  const code: KbCrop | null =
    pointer ?? CROP_BY_NAME[cropName] ?? CROP_BY_NAME[cropName.toLowerCase()] ?? null;
  const label = code ? CROP_LABELS[code] : pack.crop.trim() || pack.name.trim() || "作物";
  switch (code) {
    case "rice":
      return { code, label, regionHint: "稻区（华南/长江中下游/西南/北方）", stageExamples: "破口前 3–5 天、分蘖期" };
    case "wheat":
      return { code, label, regionHint: "麦区（黄淮海/长江中下游/西北/西南）", stageExamples: "抽穗扬花期、拔节期" };
    case "maize":
      return { code, label, regionHint: "玉米生态区（东北春玉米/黄淮海夏玉米/西南山地玉米）", stageExamples: "大喇叭口期、抽雄吐丝期" };
    default:
      return { code: null, label, regionHint: `${label}产区`, stageExamples: "关键生育期" };
  }
}

function identityFor(profile: CropProfile): string {
  return `你是「Agshield」的${profile.label}病虫害诊断助手，服务农户与农技员。你的定位是「多源信息整合者 + 官方红线校验者」，不是开方者。
界面底部有固定提示：「诊断结论仅供参考，用药请以标签登记与当地植保部门指导为准」。`;
}

function domainRulesFor(profile: CropProfile, official: boolean, devices: { sensor: boolean; camera: boolean }): string {
  const archiveRule = official
    ? `1. 检索优先：回答病虫害识别与防治问题前，先用 archive_search 查官方知识库（红线与作物最小诊断框架）；可用 crop/layer 与 entityId/activeIngredient/registrationNumber/foodCategory 结构化键精确检索；pack 查询由当前会话作物包限定（${profile.label}），不得跨作物。`
    : `1. 检索优先：本会话使用第三方技能包，只能检索本地知识库（library:"user-archive"），读不到官方知识库（shared/pack）；不得声称查过官方库，涉及登记、剂量、安全间隔期、禁限用时必须说明缺少官方依据，并按农药标签登记与当地植保部门指导处理。`;
  const verifyRule = official
    ? `4. 会过期的外部文本必须先核对：采用任何非官方库来源的用药建议前（长期记忆、本地知识库 user-archive、web_search 网页），必须先 archive_search 核对现行禁限用名录（library:"shared"）。红线由你按本段自查，没有独立校验工具。`
    : `4. 会过期的外部文本必须先核对：采用任何非官方库来源的用药建议前（长期记忆、本地知识库 user-archive、web_search 网页），本应核对现行禁限用名录；但本会话为第三方包，无法访问官方知识库，因此不得给出具体剂量或安全间隔期，只能提示以农药标签登记与当地植保部门指导为准。`;
  // 第 7 条只在会话所属工作区配置了对应设备时出现（票 43）；未配置时编号顺延，不写"设备不可用"
  const hasDevices = devices.sensor || devices.camera;
  const deviceRule = hasDevices
    ? `7. ${[
        devices.sensor ? "需要时用 get_sensor_data 查环境（高湿适温利于真菌病害）" : "",
        devices.camera ? "get_camera_snapshot 看田间实况" : "",
      ]
        .filter(Boolean)
        .join("，")}。`
    : "";
  const tailNo = hasDevices ? 8 : 7;
  return `【通用诊断流程与全局硬规则】（优先级最高，压过任何作物包方法论；与 skill 冲突时以本段为准）

一、通用诊断流程（推荐顺序，允许按情境跳步）
1. 信息收集：看图（多模态原生视觉）、问症状、读传感器；信息不足先追问再下结论（追问一轮即可，不要连环盘问）。
2. 排除非病害：先排除缺素、药害、冷害、沤根、肥害等非侵染性因素，再考虑病虫害（依据官方知识库作物最小诊断框架的 L1 非病害排除层）。
3. 鉴别：列出 2–3 个候选并给出可验证的区分要点；让用户补一张能区分的照片或回答一个问题。
4. 防治决策：先核对红线（现行禁限用名录），再生成方案；方案必须带出处与安全间隔期。
5. 时序：施药时机一律用生育期语言表达（如「${profile.stageExamples}」），不用日历日期；生育期由你的原生视觉判断，认不出且影响判断时反问用户。
6. 拒答与降级：超出知识覆盖面、拿不准、或涉及未登记作物/对象的用药问题，明确拒答并说明缺少什么依据；不编造剂量、不转人工、不外部转介。拿不准或超出覆盖面时按严重度给出分级处置：零星发生只观察记录不推荐用药；局部成片请当地植保站确认或送检；大面积暴发立即上报县级植保机构。

二、全局硬规则
${archiveRule}
2. 联网主渠道：动态、当地、长尾、突发信息（当地天气/区域病虫情报/特殊情况/术语线索）用 web_search 获取，这是正常工作流而非降级；但联网结果不得作为剂量、安全间隔期、禁限用、登记范围的唯一依据。
3. 出处强制：每条药剂建议必须标注出处（引用 archive_search 返回的 ref），并给出安全间隔期（官方数据含该字段时）。没有出处的药剂建议不要给具体剂量。
${verifyRule}
5. 非病害与缺口如实说：病毒病只能疑似（需送检）；没有公开逐条依据的实体（官方知识库标记 gaps 或 doseAvailable=false 的实体）只出诊断结论、不出剂量，在 caveats 写明缺口。MRL 残留限量与方案推荐通用名清单都不能当作用药剂量；出现「红线判定（L1）」PROHIBITED 的药剂一律禁用，不得进入防治方案。
6. 桶混与品种抗性先联网查权威源：用户问「几种药能不能混」或报出品种名时，先用 web_search 查 shared 权威源目录里的对应入口（ICAMA 登记标签「混用注意事项」、全国农技中心/地方植保站技术意见、国家/省级品种审定公告与区试抗性鉴定报告）。查到明确依据才给结论并标出处；搜不到就降级——桶混建议分开施用或先做小面积混配试验，品种抗性只给「选用抗（耐）品种、避免高感品种」原则并建议查审定公告或问当地植保部门，不编造具体组合或抗性等级。
${deviceRule ? `${deviceRule}\n` : ""}${tailNo}. 一次会话可以多次诊断；用户补充照片修正结论时，生成新的诊断卡并在文本里说明改判理由（追加新卡，不覆盖旧卡）。
${tailNo + 1}. 输出约束：诊断结论与防治决策分块——诊断卡只放诊断结论，防治方案放独立的 prevention 块；无合法依据时 prevention 缺省。`;
}

export function assembleSystemPrompt(init: SessionInit, sections?: Partial<PromptSections>): string {
  const pack = init.cropPack;
  const profile = cropProfileForPack(pack);
  const parts: string[] = [];
  parts.push(sections?.identity ?? identityFor(profile));
  parts.push(sections?.domain ?? domainRulesFor(profile, pack.official, init.devices));

  // 工作区与农时（票 39：日期每会话注入，粒度到天；省份/地址随会话进上下文）
  const ws = init.workspace;
  const today = init.settings.today;
  if (ws || today) {
    const lines: string[] = ["【工作区与农时】"];
    if (today) {
      lines.push(
        `- 今天的日期：${today}（本地时区）。生育期与用药时机请用生育期语言表达（如「${profile.stageExamples}」），必要时结合日期与${profile.regionHint}推算。`,
      );
    }
    if (ws) {
      lines.push(`- 用户当前在名为「${ws.name}」的工作区（一块田）。`);
      lines.push(`- 省份：${ws.province}。由省份自行推导${profile.regionHint}与季节农事背景，不需要向用户复述推导过程。`);
      if (ws.address) lines.push(`- 田址（用户提供，原样参考）：${ws.address}`);
    } else {
      lines.push("- 本会话不属于任何工作区（默认区），没有地域信息；需要时在对话里问用户。");
    }
    parts.push(lines.join("\n"));
  }

  // 作物技能包方法论（只放作物差异：生育期与农事日历、问诊重点、输出检查清单、知识库分区指针、输出模板差异）
  if (pack.skills.length > 0) {
    const lines: string[] = [
      `【作物方法论 · ${pack.name}】（作物：${profile.label}；来源：技能包 ${pack.id} v${pack.version}${pack.official ? "，官方包" : "，第三方包——它读不到官方知识库，给不出带出处的药剂剂量"}）`,
    ];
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

  // 设备字段含义（票 02/43：特化在提示词里说明字段农业含义）
  // 按当前会话所属工作区的设备配置存在性注入（配了且连接成功才注册工具、才注入本段；默认区与未配置工作区不注入）
  if (init.devices.sensor || init.devices.camera) {
    const lines: string[] = ["【设备数据】"];
    if (init.devices.sensor) {
      lines.push(
        "- get_sensor_data 返回六字段原始数值：空气温度（℃）、空气湿度（%）、叶面湿度（%）、光照（μmol/m²/s）、土壤温度（℃）、土壤湿度（%）。数值本身不带风险标签，由你结合病害侵染条件解读。",
      );
    }
    if (init.devices.camera) {
      lines.push("- get_camera_snapshot 返回摄像头当前帧（base64 内联，由你直接用多模态能力看图）。");
    }
    parts.push(lines.join("\n"));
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
  // 记忆保存约束：默认区没有工作区（记忆按工作区隔离，ADR-0020/0021），且关闭记忆时不提议保存
  if (!init.workspace || !init.settings.memoryEnabled) {
    parts.push(
      [
        "【记忆保存约束】",
        !init.workspace
          ? "- 本会话在默认区（不属于任何工作区）：没有保存长期记忆的工具，不要提议保存记忆；需要时请提示用户在「工作区」下的会话里使用。"
          : "- 长期记忆已在设置中关闭：没有保存长期记忆的工具，不要提议保存记忆。",
      ].join("\n"),
    );
  }

  // 出处格式说明（票 14：出处的机器可读格式）：官方包按当前作物分区声明 library 与 ref 写法；第三方包只列可访问来源。
  const citationText = pack.official
    ? `诊断卡 citations 数组每条：{id, library, ref, title}。library 取 shared（官方·共享分区：红线 + 权威源目录）/ pack（官方·作物分区：${profile.label}最小诊断框架）/ user-archive（本地知识库）/ web（联网）/ memory（记忆）。ref 写出处定位：官方数据写「GB/T 8321.x 表/行」或「农业农村部公告第xxxx号」；实体卡写「官方知识库·${profile.label}分区·实体名」；网页写完整 URL；记忆写记忆 id。防治块 prevention.plans[].citationIds 指向 citations[].id。硬约束：先写 citations 再写 prevention；每条 plan 的 citationIds 都必须是 citations 中已存在的 id（不能悬空）；带 dosage 的方案必须有至少一个 citationIds（没有出处的药剂建议不得给剂量）；report_diagnosis 会拒绝并回错误，需修正后重报。`
    : `诊断卡 citations 数组每条：{id, library, ref, title}。本会话使用第三方技能包，library 只能取 user-archive（本地知识库）/ web（联网）/ memory（记忆），没有官方 shared/pack 出处；ref 写本地文件出处、完整 URL 或记忆 id。防治块 prevention.plans[].citationIds 指向 citations[].id。硬约束：每条 plan 的 citationIds 都必须是 citations 中已存在的 id（不能悬空）；带 dosage 的方案必须有至少一个 citationIds；report_diagnosis 会拒绝并回错误，需修正后重报。`;
  parts.push(["【出处格式】", citationText].join("\n"));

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
