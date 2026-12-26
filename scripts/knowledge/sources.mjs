/**
 * 官方来源清单（单一真相源）：每条来源记录官方 URL、缓存文件名、版本状态、获取方式与缺口。
 *
 * 规则：
 *  - 自动下载只写 `.scratch/official-knowledge-base/.cache/`，永不写入仓库其他位置（ADR-0019）。
 *  - 下载失败（HTTP 错误、反爬/验证码、站点改版）必须显式抛错并以非零退出码结束，不得绕过限制；
 *    支持人工把原件放到临时缓存后，由 parse/check 脚本按缓存解析。
 *  - raw 文件不随数据提交；清理 `.cache` 后，parsers/sources 生成的清单与校验报告仍可复跑（若缓存缺失，
 *    解析脚本会给出 `cache-missing` 并列出需人工放置的文件名）。
 */
import { ACCESSED_AT } from "./lib/util.mjs";

export const SOURCES = [
  // ------------------------------------------------------------------ 标准
  {
    id: "GB2763-2026",
    kind: "standard",
    title: "食品安全国家标准 食品中农药最大残留限量 GB 2763—2026",
    shortTitle: "GB 2763-2026",
    publisher: "国家卫生健康委员会、农业农村部、国家市场监督管理总局",
    publishedAt: "2026-02-12",
    effectiveFrom: "2026-03-01",
    replaces: ["GB 2763-2021", "GB 2763.1-2022"],
    status: "current",
    statusEvidence: {
      cacheFile: "moa.html",
      fact: "公告 2026 年第 2 号：发布 GB 2763-2026（代替 GB 2763-2021、GB 2763.1-2022），自 2026-03-01 起实施",
      quote: "现发布《食品安全国家标准 食品中农药最大残留限量》（GB 2763-2026，代替GB 2763-2021、GB 2763.1-2022）",
    },
    url: "https://www.moa.gov.cn/govpublic/ncpzlaq/202602/t20260225_6481696.htm",
    cacheFiles: ["gb2763-2026.pdf", "gb2763_bbox.html"],
    parseMode: "cached-pdf",
    parser: "gb2763",
    notes:
      "正文第 4 章按农药逐项规定 MRL，附录 A（规范性）为食品类别及测定部位，附录 B 为豁免名单。" +
      "本管线使用 `pdftotext -bbox-layout` 产出的逐词坐标解析表格行，避免双栏阅读顺序错乱。",
  },
  {
    id: "GBT8321-cereal-draft-2025",
    kind: "standard-draft",
    title: "农药合理使用准则 谷物（征求意见稿，GB/T XXXX—2025）",
    shortTitle: "GB/T 8321 谷物（征求意见稿）",
    publisher: "农业农村部（提出并归口）；起草单位：农业农村部农药检定所等",
    publishedAt: "2025",
    effectiveFrom: null,
    status: "draft-not-effective",
    statusEvidence: {
      cacheFile: "gb8321_grain_draft.txt",
      fact: "封面标注「（征求意见稿）」「xxxx-xx-xx 发布 / xxxx-xx-xx 实施」；等同/代替 GB/T 8321.1-10",
      quote: "农药合理使用准则 谷物",
    },
    url: null,
    urlNote:
      "征求意见稿公开页面未在缓存中；原件由前序任务下载至 .cache（451 页，CreationDate 2025-02-13，sha256 9dcf5036…）。不可作为现行标准引用。",
    cacheFiles: ["gb8321_grain_draft_2025.pdf", "gb8321_draft_bbox.html"],
    parseMode: "cached-pdf",
    parser: "gbt8321-draft",
    doseSourceType: "national-standard-gbt8321",
    scope: {
      cropSections: [
        { crop: "rice", no: "4.1.1", label: "水稻", tables: ["4.1.1.1", "4.1.1.2", "4.1.1.3", "4.1.1.4"] },
        { crop: "wheat", no: "4.2.1", label: "小麦", tables: ["4.2.1.1", "4.2.1.2", "4.2.1.3", "4.2.1.4"] },
        { crop: "barley", no: "4.2.2", label: "大麦", tables: ["4.2.2.1", "4.2.2.2"] },
      ],
      maize: "absent",
      conclusion: "征求意见稿只含稻类（水稻）与麦类（小麦、大麦），无玉米专表；玉米出现处仅为小麦表内『玉米螟』防治对象列。",
    },
    notes:
      "仅可用于内部草案比对/交叉核对，引用必须写明「征求意见稿」，严禁作为现行 GB/T 8321 标准出处写入 l3-doses。",
  },
  {
    id: "DB32-T4715-2024",
    kind: "local-standard",
    title: "DB32/T 4715—2024 水稻病虫害全程简约化绿色防控技术规程（江苏省地方标准）",
    shortTitle: "DB32/T 4715-2024",
    publisher: "江苏省市场监督管理局",
    publishedAt: "2024-03-25",
    effectiveFrom: "2024-04-25",
    status: "current-local",
    url: "https://dbba.sacinfo.org.cn/portal/raw/18bdf1595c51197efb1956dc29d96e52d0305f1d0b1b51976d0acca5881ae12e",
    cacheFiles: ["db32-t4715-2024.pdf"],
    parseMode: "manual-cache-pdf",
    parser: "db32-doses",
    doseSourceType: "provincial-standard-db32",
    notes:
      "省级剂量底本（仅水稻，江苏）：附录 B 表 B.1 每 667 m² 制剂用量 + 表 1 主要病虫防治指标 + 附录 A 学名。当前 .cache 无原件（前序 RiceAudit 研究引用但未落盘）→ 自动获取未做；人工把官方 PDF 放到 .cache/db32-t4715-2024.pdf 后按 bbox 解析。schema 已允许该来源：ref 须含 DB32/T 4715—2024 与 附录B/表B。仅适用于江苏稻区，不得冒充全国标准。",
  },
  {
    id: "GBT8321-series-current",
    kind: "standard-series",
    title: "农药合理使用准则（一）至（十）现行分部",
    shortTitle: "GB/T 8321.1–8321.10",
    publisher: "国家标准化管理委员会/国家质量监督检验检疫总局；归口农业农村部",
    publishedAt: "2000–2018",
    effectiveFrom: null,
    status: "current-parts",
    url: "https://openstd.samr.gov.cn/bzgk/gb/std_list?p.p1=0&p.p90=circulation_date&p.p91=desc&p.p2=%E5%86%9C%E8%8D%AF%E5%90%88%E7%90%86%E4%BD%BF%E7%94%A8%E5%87%86%E5%88%99",
    cacheFiles: ["samr.json", "d_*.html", "p1.html", "p2.html"],
    parseMode: "cached-html",
    parser: "gbt8321-series",
    doseSourceType: "national-standard-gbt8321",
    parts: [
      { no: "GB/T 8321.1-2000", state: "现行", issue: "2000-06-13", act: "2000-10-01", title: "农药合理使用准则（一）" },
      { no: "GB/T 8321.2-2000", state: "现行", issue: "2000-06-13", act: "2000-10-01", title: "农药合理使用准则（二）" },
      { no: "GB/T 8321.3-2000", state: "现行", issue: "2000-06-13", act: "2000-10-01", title: "农药合理使用准则（三）" },
      { no: "GB/T 8321.4-2006", state: "现行", issue: "2006-06-02", act: "2006-12-01", title: "农药合理使用准则（四）" },
      { no: "GB/T 8321.5-2006", state: "现行", issue: "2006-06-02", act: "2006-12-01", title: "农药合理使用准则（五）" },
      { no: "GB/T 8321.6-2000", state: "现行", issue: "2000-06-13", act: "2000-10-01", title: "农药合理使用准则（六）" },
      { no: "GB/T 8321.7-2002", state: "现行", issue: "2002-09-24", act: "2003-03-01", title: "农药合理使用准则（七）" },
      { no: "GB/T 8321.8-2007", state: "现行", issue: "2007-10-16", act: "2008-05-01", title: "农药合理使用准则（八）" },
      { no: "GB/T 8321.9-2009", state: "现行", issue: "2009-10-30", act: "2009-12-01", title: "农药合理使用准则（九）" },
      { no: "GB/T 8321.10-2018", state: "现行", issue: "2018-02-06", act: "2018-09-01", title: "农药合理使用准则（十）" },
    ],
    obsoleteParts: [
      { no: "GB 8321.4-1993", state: "废止", issue: "1993-03-01", act: "1993-09-01" },
      { no: "GB/T 8321.5-1997", state: "废止", issue: "1997-05-16", act: "1998-01-01" },
    ],
    notes:
      "按标准信息公共服务平台检索结果，8321.1–8321.10 十个分部分现行（2000/2006/2002/2007/2009/2018 版）；其中 8321.10-2018 扫描件 OCR 质量不可用，" +
      "且各分部正文未在缓存中逐页取得 → 三作物逐条表行尚未提取。8321.1–9 为 2000–2009 年发布，其覆盖作物/农药需逐册取得正文后核验（缺口见 research）。",
  },

  // ------------------------------------------------------------------ 登记
  {
    id: "ICAMA-registration",
    kind: "registration",
    title: "中国农药信息网 · 农药登记数据查询 / 电子标签",
    shortTitle: "ICAMA 登记与电子标签",
    publisher: "农业农村部农药检定所（中国农药信息网 icama.cn）",
    publishedAt: "2026",
    effectiveFrom: null,
    status: "current-live",
    url: "https://www.icama.cn/BasicdataSystem/pesticideRegistration/queryselect.do",
    detailUrlTemplate: "https://www.icama.cn/BasicdataSystem/pesticideRegistration/viewpd.do?id={id}",
    labelUrlTemplate: "https://www.icama.cn/BasicdataSystem/pesticideRegistration/tagview.do?pdno={pdno}",
    cacheFiles: ["icama_reg.html", "icama_detail_test.html", "icama_tagview_test.bin"],
    parseMode: "live-post-with-cache-fallback",
    parser: "icama",
    notes:
      "登记数据查询为 POST 表单（zwmc=作物等，分页 20 条/页）；详情页 `viewpd.do?id=<32位id>` 与标签页 `tagview.do?pdno=<证号>` 为匿名 GET，已在本机实测 200。" +
      "自动批量抓取只取小样本（默认每作物 1 页 20 条）；完整登记库不镜像、不绕过访问限制。" +
      "标签与登记证是独立记录：标签给安全间隔期/每季最多次数/核准日期/用药量，登记证号走 l3-registrations，标准剂量走 l3-doses。",
  },

  // ------------------------------------------------------------------ 抗性
  {
    id: "NATESC-resistance-2025-rice",
    kind: "resistance-report",
    title: "2025年水稻有害生物抗药性监测报告（全国农技中心印发通知，2026-06-09）",
    shortTitle: "2025 水稻抗药性监测报告",
    publisher: "全国农业技术推广服务中心",
    publishedAt: "2026-06-09",
    effectiveFrom: null,
    status: "current",
    url: "https://www.natesc.org.cn/news/des?id=f775708d-044e-4152-87e5-6038e534fafd&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    apiUrl: "https://www.natesc.org.cn/news/GetNewsEntity",
    cacheFiles: ["natesc_rice2025.json", "natesc_rice2025.txt"],
    parseMode: "cached-json-html",
    parser: "resistance",
    monitorYear: 2025,
    notes: "91 个监测点，监测有害生物 8 种、农药 25 种；JSON 字段 NewsContent 为转义 HTML 正文（已缓存并解码为 txt）。",
  },
  {
    id: "NATESC-resistance-2025-wheat",
    kind: "resistance-report",
    title: "2025年小麦和油菜有害生物抗药性监测报告（全国农技中心印发通知，2026-03-16）",
    shortTitle: "2025 小麦和油菜抗药性监测报告",
    publisher: "全国农业技术推广服务中心",
    publishedAt: "2026-03-16",
    effectiveFrom: null,
    status: "current",
    url: "https://www.natesc.org.cn/news/des?id=7af763c6-f605-44a1-8c4b-582d03ab6c87&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    apiUrl: "https://www.natesc.org.cn/news/GetNewsEntity",
    cacheFiles: ["natesc_wheat2025.json", "natesc_wheat2025.txt"],
    parseMode: "cached-json-html",
    parser: "resistance",
    monitorYear: 2025,
    notes: "141 个监测点，监测有害生物 8 种、农药 13 种（小麦赤霉病、麦蚜、麦田杂草；油菜菌核病单列）。",
  },
  {
    id: "NATESC-resistance-2025-maize",
    kind: "resistance-report",
    title: "2025年玉米有害生物抗药性监测报告（全国农技中心印发通知，2026-06-09）",
    shortTitle: "2025 玉米抗药性监测报告",
    publisher: "全国农业技术推广服务中心",
    publishedAt: "2026-06-09",
    effectiveFrom: null,
    status: "current",
    url: "https://www.natesc.org.cn/news/des?id=2771aa9c-900f-407b-9db8-baa262f4ef7d&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    apiUrl: "https://www.natesc.org.cn/news/GetNewsEntity",
    cacheFiles: ["natesc_maize2025.json", "natesc_maize2025.txt"],
    parseMode: "cached-json-html",
    parser: "resistance",
    monitorYear: 2025,
    notes: "53 个监测点，监测有害生物 4 种、农药 13 种（草地贪夜蛾、棉铃虫、玉米田杂草）。",
  },

  // ------------------------------------------------------------------ 防治阈值 / 防控方案
  {
    id: "MOA-plan-2025",
    kind: "control-plan",
    title: "2025年粮食作物重大病虫害防控技术方案（农业农村部网站，2025-02-28）",
    shortTitle: "2025 年粮食作物防控技术方案",
    publisher: "全国农业技术推广服务中心（农业农村部网站发布）",
    publishedAt: "2025-02-28",
    effectiveFrom: null,
    status: "current-2025",
    url: "https://www.moa.gov.cn/xw/zxfb/202502/t20250228_6470753.htm",
    cacheFiles: ["ctrl2025.html", "ctrl2025.txt", "moa_plan2025.txt"],
    parseMode: "cached-html",
    parser: "thresholds",
    notes:
      "含 2025 年小麦、水稻、玉米重大病虫害防控技术方案全文；防治指标在「水稻—四(二)」「小麦—四(一)(二)」「蝗虫—三(一)」。",
  },
  {
    id: "NATESC-plan-2025",
    kind: "control-plan",
    title: "全国农技中心关于印发2025年粮食作物重大病虫害防控技术方案的通知",
    shortTitle: "全国农技中心 2025 方案通知",
    publisher: "全国农业技术推广服务中心",
    publishedAt: "2025-02-27",
    effectiveFrom: null,
    status: "current-2025",
    url: "https://www.natesc.org.cn/news/des?id=917d4cd3-08fc-44bf-8aee-078bcf756184&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    cacheFiles: ["natesc_plan2025.json", "natesc_plan2025.pdf"],
    parseMode: "cached-json-html",
    parser: null,
    notes: "通知正文无指标；附件为方案 PDF（1.3 MB），已核对与 moa 版一致。",
  },
  {
    id: "NATESC-plan-wheat-2026",
    kind: "control-plan",
    title: "2026年小麦春季重大病虫害防控技术方案（淄博市农业农村局转载，来源全国农技推广服务中心）",
    shortTitle: "2026 小麦春季防控技术方案",
    publisher: "全国农业技术推广服务中心（转载：淄博市农业农村局）",
    publishedAt: "2026-03-22",
    effectiveFrom: null,
    status: "current-2026",
    url: "http://snyncj.zibo.gov.cn/",
    urlNote: "缓存文件名 plan_wheat.html；站点列表页 URL 未记录，只能以转载页标题/日期定位（见 research「未取得」）。",
    cacheFiles: ["plan_wheat.html", "plan_wheat.txt"],
    parseMode: "cached-html",
    parser: "thresholds",
    notes:
      "小麦阈值：条锈病/锈病病叶率 0.5%–1%、白粉病病叶率 10%、茎基腐病病株率 5%、纹枯病病株率 10%、麦蜘蛛 200 头/33cm 或 6 头/株、蚜虫 200 头/百株、穗蚜 500 头/百穗、吸浆虫 20 头/10 复网。",
  },
  {
    id: "NATESC-plan-maize-2026",
    kind: "control-plan",
    title: "2026年玉米重大病虫害防控技术方案（广西壮族自治区农业农村厅转载，来源全国农业技术推广服务中心）",
    shortTitle: "2026 玉米防控技术方案（广西转载）",
    publisher: "全国农业技术推广服务中心（转载：广西壮族自治区农业农村厅）",
    publishedAt: "2026-04-04",
    effectiveFrom: null,
    status: "current-2026",
    url: "http://nynct.gxzf.gov.cn/xwdt/syjs/t27430999.shtml",
    cacheFiles: ["gx_maize2026.html", "gx_maize2026.txt", "plan_maize.txt"],
    parseMode: "cached-html",
    parser: "thresholds",
    notes: "全文无量化防治指标，仅按生育期给出药剂与生物防治措施 → l3-thresholds 玉米缺部级 2026 指标（见 research）。",
  },

  // ------------------------------------------------------------------ 说明性（非参与解析）
  {
    id: "FRAC-2026",
    kind: "resistance-classification",
    title: "FRAC Code List © 2026: Fungal control agents sorted by cross-resistance pattern and mode of action",
    shortTitle: "FRAC Code List 2026",
    publisher: "CropLife International / FRAC",
    publishedAt: "2026",
    effectiveFrom: null,
    status: "current",
    url: "https://www.frac.info/",
    cacheFiles: ["frac2026.txt", "frac_code_list_2026.pdf"],
    parseMode: "cached-text",
    parser: null,
    notes: "供 shared/irac-frac 使用，不由本管线解析。",
  },
];

export const SOURCE_BY_ID = Object.fromEntries(SOURCES.map((s) => [s.id, s]));

/** 可自动下载的源（仅官方直链；需 JS/验证码或 POST 表单的不在此列）。 */
export const DOWNLOADABLE = [
  {
    id: "GB2763-2026",
    url: "https://www.moa.gov.cn/govpublic/ncpzlaq/202602/t20260225_6481696.htm",
    accept: "html",
  },
  {
    id: "GB2763-2026-pdf-aqsc",
    url: "http://www.aqsc.agri.cn/",
    accept: "html",
    probeOnly: true,
    note: "公告正文指「标准文本可在农业农村部农产品质量安全中心网站查阅下载」，该站需站内检索/JS，自动下载不作为解析前置。",
  },
  {
    id: "MOA-plan-2025",
    url: "https://www.moa.gov.cn/xw/zxfb/202502/t20250228_6470753.htm",
    accept: "html",
  },
  {
    id: "ICAMA-registration",
    url: "https://www.icama.cn/BasicdataSystem/pesticideRegistration/queryselect.do",
    accept: "html",
    note: "仅首页/查询页可 GET；检索为 POST 表单，见 fetch-registrations.mjs。",
  },
  {
    id: "NATESC-resistance-2025-rice",
    url: "https://www.natesc.org.cn/news/des?id=f775708d-044e-4152-87e5-6038e534fafd&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    accept: "html",
  },
  {
    id: "NATESC-resistance-2025-wheat",
    url: "https://www.natesc.org.cn/news/des?id=7af763c6-f605-44a1-8c4b-582d03ab6c87&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    accept: "html",
  },
  {
    id: "NATESC-resistance-2025-maize",
    url: "https://www.natesc.org.cn/news/des?id=2771aa9c-900f-407b-9db8-baa262f4ef7d&Category=行业体系&CategoryId=cb2a3d19-a7bd-4aa0-8f4e-4fdda4842057&kind=",
    accept: "html",
  },
];

export function sourceRecord(source, cacheDir, cacheInfo) {
  const files = (source.cacheFiles ?? []).map((name) => {
    const info = cacheInfo(cacheDir, name);
    return { name, exists: info.exists, bytes: info.bytes, sha256: info.sha256 };
  });
  return {
    id: source.id,
    kind: source.kind,
    title: source.title,
    shortTitle: source.shortTitle,
    publisher: source.publisher,
    publishedAt: source.publishedAt,
    effectiveFrom: source.effectiveFrom ?? null,
    status: source.status,
    url: source.url ?? null,
    urlNote: source.urlNote ?? null,
    parseMode: source.parseMode ?? null,
    parser: source.parser ?? null,
    accessedAt: ACCESSED_AT,
    files,
    allCached: files.length > 0 && files.every((f) => f.exists),
    notes: source.notes ?? null,
    ...(source.scope ? { scope: source.scope } : {}),
    ...(source.monitorYear ? { monitorYear: source.monitorYear } : {}),
    ...(source.parts ? { parts: source.parts, obsoleteParts: source.obsoleteParts ?? [] } : {}),
    ...(source.statusEvidence ? { statusEvidence: source.statusEvidence } : {}),
  };
}
