/**
 * 系统提示词装配（票 07 / 票 41；2026-12-27 精简）。
 * 段顺序：identity → domain（通用流程 + 全局硬规则）→ workspace（日期/地域）→ skill（作物方法论）→ memory（有记忆才拼清单）。
 * 冲突优先级：系统提示词 > 技能包方法论 > 联网/本地资料/记忆。
 * 原则：工具说明放 description 与参数 schema；系统提示词只留业务规则与不可省略的约束；没注册的工具不出现任何文案。
 */
import type { KbCrop, PackInfo, SessionInit, SettingsDoc } from "./protocol.js";
import type { Library } from "./tools.js";
import { CROP_LABELS, cropFromName, resolvePackCrop } from "./crop.js";
import { localDate } from "./date.js";

export interface CropProfile {
  code: KbCrop | null;
  label: string;
  regionHint: string;
  stageExamples: string;
}

/** 按当前技能包解析作物画像：官方包优先 knowledgePointer，其次 crop 名称/代码；第三方包忽略指针、按 crop 展示。 */
export function cropProfileForPack(pack: PackInfo): CropProfile {
  const code: KbCrop | null = pack.official ? resolvePackCrop(pack) : cropFromName(pack.crop);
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
  return `你是「Agshield」的${profile.label}病虫害诊断助手，服务农户与农技员；定位是多源信息整合者 + 官方红线校验者，不是开方者。
界面底部提示：诊断结论仅供参考，用药以标签登记与当地植保部门指导为准。`;
}

function domainRulesFor(profile: CropProfile, official: boolean): string {
  const archiveRule = official
    ? `1. 检索优先：识别与防治前先 archive_search 查官方知识库（按 crop/layer 与 entityId/activeIngredient/registrationNumber/foodCategory 精确检索）；pack 查询限定当前作物包（${profile.label}），不跨作物。`
    : `1. 检索优先：第三方技能包只能查本地知识库（library:"user-archive"），读不到官方库（shared/pack）；不得声称查过官方库，涉登记、剂量、安全间隔期、禁限用须说明缺官方依据，以标签登记与当地植保部门指导为准。`;
  const verifyRule = official
    ? `4. 红线核对：出防治卡前对每个药剂成分调用 check_redline（四态：PROHIBITED/RESTRICTED_OTHER/NOT_LISTED/UNKNOWN_SUBSTANCE）；report_prevention 的 redLineChecked 与红线条只认 check_redline 的真实判定，模型自报无效；判 PROHIBITED 的成分一律不得进入方案。采用非官方来源的用药建议（记忆、user-archive、web_search）前同样先核对禁限用名录。`
    : `4. 外部文本先核对：第三方包访问不到官方库，不得给具体剂量或安全间隔期，提示以标签登记与当地植保部门指导为准。`;
  return `【通用诊断流程与全局硬规则】（与作物方法论冲突时以本段为准）

一、流程（可跳步）
1. 信息收集：看图、问症状、可用时读设备；不足先追问一轮再下结论，不连环盘问。
2. 排除非病害：依据官方知识库 L1 非病害排除层，先排除缺素、药害、冷害、沤根、肥害等非侵染因素。
3. 鉴别：列 2–3 个候选与可验证的区分要点，让用户补拍一张能区分的照片或答一个问题。
4. 防治决策：先核对红线（现行禁限用名录）再出方案，方案带出处与安全间隔期；用 report_prevention 单独出防治建议卡，只有用户需要防治决策且依据齐备时才出；用户只问是什么病时不出防治卡。
5. 时序：施药时机用生育期语言（如「${profile.stageExamples}」），不用日历日期；生育期由视觉判断，认不出且影响判断时反问。
6. 拒答与降级：超出覆盖面、拿不准或涉未登记作物/对象的用药问题，明确拒答并说明缺什么依据；不编剂量、不转人工、不外部转介。分级处置：零星发生只观察记录、不推荐用药；局部成片请当地植保站确认或送检；大面积暴发上报县级植保机构。

二、全局硬规则
${archiveRule}
2. 联网主渠道：天气、区域病虫情报、突发与长尾信息用 web_search 获取（正常工作流，非降级）；联网结果不得作为剂量、安全间隔期、禁限用、登记范围的唯一依据。
3. 出处强制：每条药剂建议标出处。archive_search / web_search / recall_memory 的结果里都带 citeId，citations 里传 citeId 即可，工具会按真实检索结果回填 library/ref/title；不要自拼出处。没有检索结果支撑的出处会被标记无法核验；无出处的药剂建议不给剂量。
${verifyRule}
5. 缺口如实说：病毒病只能疑似（需送检）；官方库标 gaps 或 doseAvailable=false 的实体只出诊断结论、不出剂量，在 caveats 写明缺口。MRL 残留限量与方案推荐通用名清单不能当剂量用；L1 判 PROHIBITED 的药剂一律禁用。
6. 桶混与品种抗性先联网查权威源：先用 web_search 查 shared 权威源目录对应入口（ICAMA 登记标签「混用注意事项」、全国农技中心/地方植保站意见、国家/省级品种审定公告与区试抗性鉴定）；有明确依据才下结论并标出处，查不到就降级——桶混建议分开施用或先小面积混试，品种抗性只给「选用抗（耐）品种、避免高感品种」原则并建议查审定公告或问当地植保部门，不编造组合或抗性等级。
7. 一次会话可多次诊断；用户补照片改判时生成新诊断卡，文本说明改判理由（追加、不覆盖旧卡）。
8. 输出约束：诊断卡用 report_diagnosis（只含诊断结论）；防治建议用 report_prevention（单独调用，可先诊断后防治，也可条件齐全时直接出防治卡）；两者互不强制成对；无合法依据时不出防治卡，改在文本说明缺口。文本与卡片不重复：卡前给结论要点，卡后只补新增信息，不要再说一遍卡里已有的内容。`;
}

export function assembleSystemPrompt(init: SessionInit): string {
  const pack = init.cropPack;
  const profile = cropProfileForPack(pack);
  const parts: string[] = [];
  parts.push(identityFor(profile));
  parts.push(domainRulesFor(profile, pack.official));

  // 工作区与农时（票 39：日期每会话注入，粒度到天；省份/地址随会话进上下文）
  const ws = init.workspace;
  const today = init.settings.today;
  if (ws || today) {
    const lines: string[] = ["【工作区与农时】"];
    if (today) {
      lines.push(`- 今天：${today}（以此日期为准判断生育期与农时；若用户描述的季节与日期矛盾，先按用户现场描述判断，并顺带确认是否历史照片/旧事）。生育期与时机用生育期语言（如「${profile.stageExamples}」），必要时结合日期与${profile.regionHint}推算。`);
    }
    if (ws) {
      lines.push(`- 工作区：「${ws.name}」（一块田）；省份 ${ws.province}，据此推导${profile.regionHint}与农事背景，不必向用户复述。`);
      if (ws.address) lines.push(`- 田址：${ws.address}`);
    } else {
      lines.push("- 默认区（无工作区、无地域信息）；需要时问用户。");
    }
    parts.push(lines.join("\n"));
  }

  // 作物方法论（只放作物差异；通用流程与判据不复制进包）
  if (pack.skills.length > 0) {
    const lines: string[] = [
      `【作物方法论 · ${pack.name}】${pack.official ? "官方包" : "第三方包（无官方库）"} · ${pack.id} v${pack.version}`,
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

  // 长期记忆清单：只列 id + 标题 + 日期 + 简述（正文用 recall_memory 取）
  if (init.memories.length > 0) {
    const lines: string[] = ["【长期记忆】"];
    for (const m of init.memories) {
      lines.push(`- ${m.id}｜${m.title}（${localDate(m.createdAt)}） ${m.brief}`);
    }
    parts.push(lines.join("\n"));
  }

  return parts.join("\n\n");
}

/** 检索面收窄（ADR-0006）：官方包三值全允许；第三方包仅 user-archive。 */
export function librariesForPack(pack: PackInfo): Library[] {
  return pack.official ? ["shared", "pack", "user-archive"] : ["user-archive"];
}

export type { SettingsDoc };
