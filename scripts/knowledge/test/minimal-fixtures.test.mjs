/** 最小合成夹具自检（不依赖 .cache、不跑全仓）。node --test scripts/knowledge/test/minimal-fixtures.test.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDate, locateQuote, normalizeWidth, parseArgs } from "../lib/util.mjs";
import { parseGb2763 } from "../parse-gb2763.mjs";
import { parseGbt8321Draft } from "../parse-gbt8321.mjs";
import { parseResistanceReport, extractEvidence } from "../parse-resistance.mjs";
import { parseRegistrationDetail, parseLabelPage, toRegistrationEntries } from "../parse-icama.mjs";
import { extractThresholds } from "../extract-thresholds.mjs";
import { validateParsed } from "../validate.mjs";

// ---------------------------------------------------------------------------
// 1) GB 2763 最小 bbox 夹具：1 页表（表1（续））、双栏数值错位、临时限量星号、缺数值行报错
// ---------------------------------------------------------------------------

function line(x, y, text) {
  return `        <line xMin="${x}" yMin="${y}" xMax="${x + 40}" yMax="${y + 10}">\n          <word xMin="${x}" yMin="${y}" xMax="${x + 40}" yMax="${y + 10}">${text}</word>\n        </line>`;
}
function page(lines) {
  return `<page width="612" height="859">\n${lines.join("\n")}\n</page>`;
}

const gb2763Fixture = `<?xml version="1.0"?><html><body><doc>
${page([
  line(305, 90, "表１(续)"),
  line(171, 114, "食品类别/名称"),
  line(394, 114, "最大残留限量,"),
  line(450, 110, "mg/kg"),
  line(99, 129, "谷物"),
  line(424, 140, "０"),
  line(428, 140, "􀆰０５"),
  line(191, 142, "稻谷"),
  line(426, 153, "０"),
  line(430, 153, "􀆰２"),
  line(439, 153, "∗"),
  line(191, 155, "糙米"),
  line(426, 166, "０"),
  line(430, 166, "􀆰０５"),
  line(191, 168, "玉米"),
  line(426, 179, "０"),
  line(430, 179, "􀆰０３"),
  line(191, 181, "鲜食玉米"),
  line(79, 200, "４"),
  line(83, 200, ".21"),
  line(99, 200, ".4最大残留限量:应符合表21的规定."),
])}
</doc></body></html>`;

test("GB2763 夹具：稻谷/糙米/玉米/鲜食玉米行与数值正确配对，星号为临时限量", () => {
  const { rows, stats, errors } = parseGb2763(gb2763Fixture);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  const byFood = Object.fromEntries(rows.map((r) => [r.foodCategory, r]));
  assert.equal(byFood["稻谷"].limit.value, 0.05);
  assert.equal(byFood["稻谷"].crop, "rice");
  assert.equal(byFood["糙米"].limit.value, 0.2);
  assert.equal(byFood["糙米"].temporary, true);
  assert.equal(byFood["糙米"].crop, "rice");
  assert.equal(byFood["玉米"].limit.value, 0.05);
  assert.equal(byFood["玉米"].crop, "maize");
  assert.equal(byFood["鲜食玉米"].limit.value, 0.03);
  assert.equal(byFood["稻谷"].standardVersion, "GB 2763-2026");
  assert.match(byFood["稻谷"].ref, /GB 2763-2026/);
  assert.match(byFood["稻谷"].ref, /表1/);
  assert.equal(stats.tableHeaders, 1);
});

test("GB2763 缺数值的食品行必须报错，不静默丢行", () => {
  const bad = gb2763Fixture.replace(line(424, 140, "０") + "\n" + line(428, 140, "􀆰０５"), "");
  const { rows, errors } = parseGb2763(bad);
  assert.ok(errors.some((e) => e.code === "gb2763-food-without-limit" && e.message.includes("稻谷")));
  assert.equal(rows.find((r) => r.foodCategory === "稻谷"), undefined);
});

// ---------------------------------------------------------------------------
// 2) GB/T 8321 谷物草案最小 bbox 夹具：合并单元格纵向标签 + 缺单元格报错
// ---------------------------------------------------------------------------
const draftFixture = `<?xml version="1.0"?><html><body><doc>
${page([
  line(318, 96, "表4.1.1.1：水稻-杀虫剂/杀螨剂"),
  line(102, 140, "通用名"),
  line(252, 140, "剂型及含量"),
  line(361, 140, "防治对象"),
  line(584, 140, "最多使用"),
  line(637, 140, "最短安全"),
  // 标签（合并单元格）
  line(102, 170, "阿维菌"),
  line(102, 184, "素"),
  line(252, 170, "10%水分散粒剂"),
  line(356, 170, "稻纵卷叶螟"),
  // 数据行 1
  line(471, 180, "6g"),
  line(546, 180, "喷雾"),
  line(601, 180, "2"),
  line(652, 180, "21"),
  // 数据行 2（同一防治对象）
  line(471, 212, "8g"),
  line(546, 212, "喷雾"),
  line(601, 212, "1"),
  line(652, 212, "14"),
])}
</doc></body></html>`;

test("GB/T 8321 草案夹具：折行通用名合并为「阿维菌素」，记录带 draft 标记与表号", () => {
  const { rows, errors } = parseGbt8321Draft(draftFixture);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].activeIngredient, "阿维菌素");
  assert.equal(rows[0].formulation, "10%水分散粒剂");
  assert.equal(rows[0].target, "稻纵卷叶螟");
  assert.equal(rows[0].dosageRaw, "6g");
  assert.equal(rows[0].maxApplicationsRaw, "2");
  assert.equal(rows[0].phiRaw, "21");
  assert.equal(rows[0].draft, true);
  assert.match(rows[0].ref, /表4\.1\.1\.1/);
  assert.match(rows[0].warning, /征求意见稿/);
  assert.equal(rows[1].activeIngredient, "阿维菌素");
});

// ---------------------------------------------------------------------------
// 3) 抗性报告最小 JSON 夹具
// ---------------------------------------------------------------------------
const resistanceFixture = JSON.stringify({
  NewsId: "fixture-1",
  FullHead: "2025年水稻有害生物抗药性监测报告",
  ReleaseTimeString: "2026-06-09",
  CompileName: "农药药械处",
  NewsContent:
    "&lt;p&gt;一、褐飞虱 （一）监测结果 在福建、广东、广西等华南稻区，监测种群对 吡虫啉 均表现为高水平抗性（抗性倍数分别为＞4000倍）。与2024年相比抗性上升。 （二）对策建议 各稻区应继续停止使用吡虫啉等药剂；交替轮换使用三氟苯嘧啶。&lt;/p&gt;",
});

test("抗性报告夹具：抽取药剂/结论/证据/quote", () => {
  const r = parseResistanceReport(resistanceFixture, { crop: "rice", sourceId: "fixture" });
  assert.equal(r.entries.length >= 2, true);
  const imid = r.entries.find((e) => e.pesticide === "吡虫啉");
  assert.ok(imid);
  assert.equal(imid.conclusion, "停用");
  assert.equal(imid.monitorYear, 2025);
  assert.equal(imid.region, "华南稻区");
  assert.ok(imid.resultQuote && imid.resultQuote.includes("＞4000倍"));
  const ev = extractEvidence(imid.resultQuote, "吡虫啉");
  assert.equal(ev.lowerBound, true);
  assert.equal(ev.value, 4000);
});

// ---------------------------------------------------------------------------
// 4) ICAMA 详情/标签最小 HTML 夹具
// ---------------------------------------------------------------------------
const detailFixture = `<html><body><table>
<tr><td>登记证号：</td><td>PD20990001</td><td>首次批准日期：</td><td>2020-1-2</td><td>有效期至：</td><td>2030-1-1</td></tr>
<tr><td>农药名称：</td><td>测试霉素</td><td>剂型：</td><td>悬浮剂</td><td>毒性：</td><td>低毒</td></tr>
<tr><td>农药类别：</td><td>杀菌剂</td><td>总有效成分含量：</td><td>20%</td></tr>
<tr><td>有效成分</td><td>英文</td><td>含量</td></tr>
<tr><td>测试霉素</td><td>testomycin</td><td>20%</td></tr>
<tr><td>作物/场所</td><td>防治对象</td><td>用药量（制剂量/亩）</td><td>施用方式</td></tr>
<tr><td>水稻</td><td>稻瘟病</td><td>20-30毫升/亩</td><td>喷雾</td></tr>
</table></body></html>`;
const labelFixture = `<html><body><table>
<tr><td>农药登记证号：</td><td>PD20990001</td></tr>
<tr><td>登记证持有人：</td><td>测试公司</td></tr>
<tr><td>农药名称：</td><td>测试霉素</td></tr>
<tr><td>剂型：</td><td>悬浮剂</td></tr>
<tr><td>总有效成分含量：</td><td>20%</td></tr>
<tr><td>有效成分及其含量：</td><td>测试霉素20%</td></tr>
<tr><td>使用范围和使用方法：</td></tr>
<tr><td>作物/场所</td><td>防治对象</td><td>用药量（制剂量/亩）</td><td>施用方式</td></tr>
<tr><td>水稻</td><td>稻瘟病</td><td>20-30毫升/亩</td><td>喷雾</td></tr>
<tr><td>使用技术要求:</td><td>于发病初期施药。</td></tr>
<tr><td>注意事项：</td><td>1.本品在水稻上使用的安全间隔期为21天，每个作物周期的最多使用次数最多为2次。</td></tr>
<tr><td>核准日期：</td><td>2020-01-02</td></tr>
</table></body></html>`;

test("ICAMA 夹具：登记证号/核准日期/PHI/每季次数与登记记录出处", () => {
  const detail = parseRegistrationDetail(detailFixture);
  assert.equal(detail.registrationNo, "PD20990001");
  assert.equal(detail.firstApprovedDate, "2020-01-02");
  assert.equal(detail.uses[0].dosageRaw, "20-30毫升/亩");
  const label = parseLabelPage(labelFixture);
  assert.equal(label.registrationNo, "PD20990001");
  assert.equal(label.phiDays, 21);
  assert.equal(label.maxApplicationsPerSeason, 2);
  assert.ok(label.phiSentence.includes("安全间隔期为21天"));
  const entries = toRegistrationEntries(detail, label, { clue: "rice", evidenceFile: "fixture" });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].registrationNo, "PD20990001");
  assert.equal(entries[0].approvalDate, "2020-01-02");
  assert.match(entries[0].citations[0].ref, /PD20990001/);
  assert.match(entries[0].citations[0].ref, /2020-01-02/);
});

// ---------------------------------------------------------------------------
// 5) 阈值抽取最小夹具
// ---------------------------------------------------------------------------
test("阈值夹具：识别病叶率/百丛虫量并保原文 quote 与版本", () => {
  const lines = [
    "（1）二化螟。药剂防治指标为分蘖期枯鞘丛率达到 8%—10% 或枯鞘株率 3%，穗期重点防治。",
    "（2）稻飞虱。防治指标为分蘖至孕穗期百丛虫量 1000 头、穗期百丛虫量 1500 头。",
  ];
  const { entries } = extractThresholds([
    {
      crop: "rice",
      sourceId: "FIxture",
      sourceTitle: "2025年测试防控方案",
      publisher: "test",
      url: null,
      publishedAt: "2025-02-28",
      lines,
      text: lines.join("\n"),
    },
  ]);
  assert.ok(entries.length >= 2);
  const fh = entries.find((e) => e.entityId === "rice-planthopper" && e.unit === "头/百丛");
  assert.ok(fh, JSON.stringify(entries.map((e) => [e.entityId, e.rawValue, e.unit])));
  assert.equal(fh.value, 1000);
  assert.equal(fh.version.includes("2025-02-28"), true);
  assert.ok(fh.quote.includes("百丛虫量"));
  const borer = entries.find((e) => e.entityId === "striped-rice-borer");
  assert.ok(borer);
  assert.equal(borer.value, 8);
  assert.equal(borer.valueMax, 10);
  assert.equal(borer.unit, "%");
});

// ---------------------------------------------------------------------------
// 6) 校验器：错误/告警语义
// ---------------------------------------------------------------------------
test("校验器：作物名当 MRL 类别 / 草案缺 draft 标记必须报错", () => {
  const r = validateParsed({
    gb2763: {
      rows: [
        { crop: "rice", pesticide: "测试药", foodCategory: "水稻", limit: { value: 0.1, unit: "mg/kg" }, standardVersion: "GB 2763-2026", locator: { page: 1, table: "表1" }, ref: "GB 2763-2026 表1 第1页" },
      ],
      stats: {},
    },
    gbt8321Draft: { rows: [{ crop: "rice", tableNo: "4.1.1.1", page: 1, dosageRaw: "1g", ref: "表4.1.1.1", draft: false }] },
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "mrl-crop-name-as-category"));
  assert.ok(r.errors.some((e) => e.code === "draft-missing-flag"));
});

test("工具函数：日期规范、原文定位、全角数字归一", () => {
  assert.equal(normalizeDate("2012-4-12"), "2012-04-12");
  assert.equal(normalizeDate("2012-13-40"), null);
  assert.equal(normalizeWidth("２０％"), "20%");
  const loc = locateQuote("第一行\n田间平均病叶率达到\n0.5%\n—1%", "田间平均病叶率达到0.5%—1%");
  assert.equal(loc.line, 2);
  assert.deepEqual(parseArgs(["--live", "--limit", "3", "x"]), { _: ["x"], live: true, limit: "3" });
});
