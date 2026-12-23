/**
 * 右栏工作台（原型 1:1）：可关闭标签系统（数据看板/知识库/摄像头画面/会话资产/+ 新标签页）。
 * 看板：田块实时环境（六格 + 叶面湿度 sparkline）+ 诊断足迹（作用域切换）。
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore, uiPrefs } from "../store";
import { request } from "../rpc";
import type { ConversationRow, DiagnosisRecentItem, SensorFields } from "@agri/domain";
import { Chart, Book, CameraIcon, ImageIcon, X, Plus, PaneToggle } from "./icons";
import { WindowControls } from "./WindowControls";

type TabId = "dash" | "kb" | "cam" | "assets";

const TAB_META: Record<TabId, { label: string; icon: React.ReactNode }> = {
  dash: { label: "数据看板", icon: <Chart size={13} /> },
  kb: { label: "知识库", icon: <Book size={13} /> },
  cam: { label: "摄像头画面", icon: <CameraIcon size={13} /> },
  assets: { label: "会话资产", icon: <ImageIcon size={13} /> },
};

const SENSOR_LABELS: Array<[keyof SensorFields, string]> = [
  ["airTempC", "气温 ℃"],
  ["airHumidityPct", "空气湿度 %"],
  ["leafWetnessPct", "叶面湿度 %"],
  ["lightUmol", "光照强度 μmol/m²·s"],
  ["soilTempC", "土壤温度 ℃"],
  ["soilHumidityPct", "土壤湿度 %"],
];

function sensorDecimals(): number {
  const v = uiPrefs.get("sensorPrecision", "1");
  return v === "0" ? 0 : v === "2" ? 2 : 1;
}

export function RightPane(): React.ReactNode {
  const togglePane = useStore((s) => s.togglePane);
  // 标签状态放 store：折叠右栏会卸载本组件，再展开时恢复原标签
  const openTabs = useStore((s) => s.paneTabs);
  const active = useStore((s) => s.paneActive);
  const setOpenTabs = useStore((s) => s.setPaneTabs);
  const setActive = useStore((s) => s.setPaneActive);

  const closeTab = (id: string): void => {
    const next = openTabs.filter((t) => t !== id);
    setOpenTabs(next);
    if (next.length === 0) setActive("new");
    else if (active === id) setActive(next[0] ?? "new");
  };

  const openFromNew = (id: string): void => {
    // 新标签页「打开」：当前 new 标签原地变成目标（不另开标签，票 22）
    if (!openTabs.includes(id)) setOpenTabs([...openTabs, id]);
    setActive(id);
  };

  return (
    <aside className="col-pane">
      {/* 右栏拥有自己的标题栏段（ZCode 分区语义）：tabs 归右栏，折叠按钮与窗控贴窗口右上角 */}
      <div className="pane-head">
        <div className="tabs">
          {openTabs.map((t) => (
            <button key={t} className={`tab ${active === t ? "active" : ""}`} onClick={() => setActive(t)}>
              {TAB_META[t as TabId].icon}
              <span>{TAB_META[t as TabId].label}</span>
              <span
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t);
                }}
              >
                <X size={11} />
              </span>
            </button>
          ))}
          {active === "new" && (
            <button className="tab active">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M3 10h18" />
              </svg>
              <span>新标签页</span>
              <span
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  setActive(openTabs[0] ?? "new");
                }}
              >
                <X size={11} />
              </span>
            </button>
          )}
          <button className="tab-add" title="新标签页" onClick={() => setActive("new")}>
            <Plus size={14} strokeWidth={2} />
          </button>
        </div>
        <div className="pane-tb-right">
          <button className="icon-btn" title="折叠右栏工作台（Ctrl+B）" onClick={togglePane}>
            <PaneToggle size={15} />
          </button>
          <WindowControls />
        </div>
      </div>

      {active === "dash" && openTabs.includes("dash") && <Dashboard />}
      {active === "kb" && openTabs.includes("kb") && <KnowledgePane />}
      {active === "cam" && openTabs.includes("cam") && <CamPane />}
      {active === "assets" && openTabs.includes("assets") && <AssetsPane />}
      {active === "new" && (
        <div className="pane-body scroll">
          <h3 style={{ fontSize: 16, fontWeight: 600, margin: "2px 0 4px" }}>工作台</h3>
          <p className="newtab-h">点「打开」会把当前「新标签页」标签变成该视图（不另开标签）；要再打开别的，点标签条上的 + 回到本页。不需要的标签页用 × 关掉。</p>
          <NewTabRow icon={<Chart size={15} />} title="数据看板" desc="本周诊断、趋势图与田块传感器实时读数（2.5 秒刷新）" onOpen={() => openFromNew("dash")} />
          <NewTabRow icon={<Book size={15} />} title="知识库" desc="官方/本地知识库的病虫害实体、别名与数据出处" onOpen={() => openFromNew("kb")} />
          <NewTabRow icon={<CameraIcon size={15} />} title="摄像头画面" desc="摄像头 MCP 当前帧的实时预览，可抓帧发给 agent" onOpen={() => openFromNew("cam")} />
          <NewTabRow icon={<ImageIcon size={15} />} title="会话资产" desc="本会话上传的图像与检测结果，随会话保存、可回看" onOpen={() => openFromNew("assets")} />
          <p className="newtab-h" style={{ marginTop: 10 }}>
            要添加作物 Skill？用左栏的「Skill 市场」浏览和安装。
          </p>
        </div>
      )}
    </aside>
  );
}

function NewTabRow({ icon, title, desc, onOpen }: { icon: React.ReactNode; title: string; desc: string; onOpen: () => void }): React.ReactNode {
  return (
    <div className="newtab">
      <span className="ic">{icon}</span>
      <span className="ntx">
        <b>{title}</b>
        <small>{desc}</small>
      </span>
      <button className="btn-o" onClick={onOpen}>
        打开
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 数据看板
// ---------------------------------------------------------------------------

function Dashboard(): React.ReactNode {
  const sensor = useStore((s) => s.sensorLive);
  const mcpStatus = useStore((s) => s.mcpStatus);
  const workspaces = useStore((s) => s.workspaces);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const [leafHist, setLeafHist] = useState<number[]>([]);
  const [ago, setAgo] = useState(0);
  const [scope, setScope] = useState(0);
  const [footprints, setFootprints] = useState<DiagnosisRecentItem[]>([]);
  const lastLeaf = useRef<number | null>(null);

  useEffect(() => {
    void useStore.getState().refreshSensor();
    void request<DiagnosisRecentItem[]>("diagnosis.recent").then(setFootprints).catch(() => undefined);
  }, [activeSessionId]);

  useEffect(() => {
    const f = sensor && "fields" in sensor ? sensor.fields : null;
    if (f) {
      setLeafHist((h) => [...h.slice(-25), f.leafWetnessPct]);
      lastLeaf.current = f.leafWetnessPct;
      setAgo(0);
    }
  }, [sensor]);

  useEffect(() => {
    const t = setInterval(() => setAgo((a) => a + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const f = sensor && "fields" in sensor ? sensor.fields : undefined;
  const err = sensor && "error" in sensor ? sensor.error : null;
  const dec = sensorDecimals();

  // sparkline（叶面湿度随机游走 → 与数值联动）
  const spark = useMemo(() => {
    if (leafHist.length < 2) return { points: "", dotY: 24, label: "" };
    const min = Math.min(...leafHist);
    const max = Math.max(...leafHist);
    const span = max - min || 1;
    const pts = leafHist.map((v, i) => `${((i / (leafHist.length - 1)) * 286 + 4).toFixed(1)},${(48 - ((v - min) / span) * 40).toFixed(1)}`).join(" ");
    const last = leafHist[leafHist.length - 1];
    if (last === undefined) return { points: "", dotY: 24, label: "" };
    const ly = 48 - ((last - min) / span) * 40;
    return { points: pts, dotY: ly, label: `${last.toFixed(dec)}%` };
  }, [leafHist, dec]);

  // 诊断足迹作用域：全部田块 → 各工作区 → 默认区
  const scopes = useMemo(() => ["全部田块", ...workspaces.map((w) => w.name), "默认区"], [workspaces]);
  const curScope = scopes[Math.min(scope, scopes.length - 1)];
  const footRows = footprints.filter((x) => {
    if (curScope === "全部田块") return true;
    if (curScope === "默认区") return !x.workspaceId;
    return x.workspaceName === curScope;
  });
  const wkCount = curScope === "全部田块" ? footprints.length : footRows.length;

  return (
    <div className="pane-body scroll">
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>田块实时环境</b>
        <span className="right live">
          <span className="pulse" />
          {err ? "传感器不可用" : "实时"} · {ago <= 0 ? "刚刚" : `${ago} 秒前`}
        </span>
      </div>
      <div className="chartbox" style={{ padding: 11 }}>
        {err ? (
          <div style={{ fontSize: 12, color: "var(--fg-3)", paddingBottom: 6 }}>
            {err}
            <br />
            <button className="btn-o" style={{ marginTop: 6 }} onClick={() => useStore.getState().openSettings("devices")}>
              前往设备设置
            </button>
          </div>
        ) : f ? (
          <div className="sensor-grid" style={{ gridTemplateColumns: "repeat(3,1fr)", rowGap: 12 }}>
            {SENSOR_LABELS.map(([k, label]) => (
              <div key={k} className="cell">
                <b>{k === "lightUmol" ? (f[k] ?? 0).toFixed(0) : (f[k] ?? 0).toFixed(dec)}</b>
                <small>{label}</small>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: "var(--fg-3)", display: "flex", alignItems: "center", gap: 8, paddingBottom: 6 }}>
            <span className="spin" /> 连接传感器 MCP…
          </div>
        )}
        {f ? (
          <>
            <svg viewBox="0 0 300 54" width="100%" style={{ display: "block", marginTop: 8 }}>
              <polyline points={spark.points} fill="none" stroke="var(--c1)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="290" cy={spark.dotY.toFixed(1)} r="2.6" fill="var(--c1)" />
              <text x="286" y={Math.max(9, spark.dotY - 5).toFixed(1)} fontSize="9.5" fill="var(--fg-2)" fontFamily="sans-serif" textAnchor="end">
                {spark.label}
              </text>
            </svg>
            <div className="spark-axis">
              <span>叶面湿度 · 近 1 小时</span>
              <span>现在</span>
            </div>
          </>
        ) : null}
      </div>
      {f ? <div className="newtab-h" style={{ marginTop: 6 }}>设备状态：传感器 {mcpStatus["sensor"]?.status ?? "…"} · 摄像头 {mcpStatus["camera"]?.status ?? "…"}</div> : null}

      <div className="pane-h">
        <b>诊断足迹</b>
        <span className="right" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          本周 <b style={{ fontSize: 12.5 }}>{wkCount}</b> 次
          <span className="chip" title="点击切换田块作用域" style={{ padding: "1px 8px", fontSize: 11 }} onClick={() => setScope((s) => (s + 1) % scopes.length)}>
            {curScope}
          </span>
        </span>
      </div>
      <div className="chartbox" style={{ padding: "4px 4px 2px" }}>
        {footRows.length === 0 ? (
          <div className="mem-off" style={{ borderRadius: 6 }}>这块田还没有诊断记录</div>
        ) : (
          footRows.map((x, i) => (
            <button
              key={`${x.sessionId}-${i}`}
              className="footrow"
              title={`回看会话「${x.sessionTitle}」`}
              onClick={() => void useStore.getState().openSession(x.sessionId)}
            >
              <span className="fl">
                <b>{x.entity}</b>
                <small>{x.workspaceName ?? "默认区"}</small>
              </span>
              {x.refused ? (
                <span className="badge mute">拒答</span>
              ) : x.severity ? (
                <span className={`badge ${x.severity.includes("轻") ? "mute" : "warn"}`}>{x.severity}</span>
              ) : (
                <span className="badge mute">置信 {x.confidence}</span>
              )}
              <span className="ft">{new Date(x.createdAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 知识库概览
// ---------------------------------------------------------------------------

function KnowledgePane(): React.ReactNode {
  const entities = useStore((s) => s.kbEntities);
  const archive = useStore((s) => s.archive);
  const setView = useStore((s) => s.setView);
  const [query, setQuery] = useState("");
  const rows = entities.filter((e) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (e.name + e.aliases.join()).toLowerCase().includes(q);
  });
  const disease = entities.filter((e) => e.type === "disease").length;
  const insect = entities.filter((e) => e.type === "insect").length;

  return (
    <div className="pane-body scroll">
      <div className="s-search" style={{ marginBottom: 10 }}>
        <SearchIco />
        <input placeholder="搜索病虫害或别名" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>水稻病虫害实体</b>
        <span className="right" style={{ fontSize: 11, color: "var(--fg-3)" }}>
          {entities.length} 个 · {disease} 病害 + {insect} 虫害
        </span>
      </div>
      <div>
        {rows.map((e) => (
          <div key={e.id} className="kbrow">
            <span className="nm">{e.name}</span>
            <span className={`tag ${e.type === "insect" ? "tw" : ""}`}>{e.type === "insect" ? "虫害" : e.type === "disease" ? "病害" : "其他"}</span>
            <span className="als">
              {e.aliases.slice(0, 4).map((a) => (
                <span key={a} className="ali">
                  {a}
                </span>
              ))}
            </span>
          </div>
        ))}
        {rows.length === 0 && <div className="mem-off">没有匹配的实体</div>}
      </div>
      <div className="fly-hint" style={{ margin: "8px 2px 0" }}>
        点实体看详情：症状、发生条件、防治要点，均标注出处。在对话中直接问「{rows[0]?.name ?? "稻飞虱"}」即可触发检索。
      </div>

      <div className="pane-h">
        <b>知识来源</b>
        <button className="bs" style={{ padding: "2px 10px" }} onClick={() => setView("kb")}>
          详细设置
        </button>
      </div>
      <div className="kbver">
        <div className="kbver-row">
          <b>官方知识库</b>
          <span className="badge">已就绪</span>
        </div>
        <div className="kbver-row">
          <b>作物分区</b>
          <span>水稻 · {entities.length} 个实体</span>
        </div>
        <div className="kbver-row">
          <b>共享分区</b>
          <span>农药准则 / MRL / 禁限用 / 抗性监测</span>
        </div>
        <div className="fly-hint">本质是云端服务，v1 为本地替身（同名同接口）；检索结果一律标注出处。</div>
      </div>
      <div className="kbver">
        <div className="kbver-row">
          <b>本地知识库</b>
          <span className={`badge ${archive && archive.docs > 0 ? "" : "mute"}`}>{archive && archive.docs > 0 ? "已索引" : "未索引"}</span>
        </div>
        <div className="kbver-row">
          <b>已索引文档</b>
          <span>
            {archive?.docs ?? 0} 文档 · {archive?.chunks ?? 0} 片段
          </span>
        </div>
        <div className="kbver-row">
          <b>上次扫描</b>
          <span>{archive?.lastScanAt ? new Date(archive.lastScanAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}</span>
        </div>
        <div className="kbver-row">
          <b>失效引用</b>
          <span className={`badge ${archive && archive.invalidCount > 0 ? "warn" : "mute"}`}>{archive?.invalidCount ?? 0} 项</span>
        </div>
        <div className="fly-hint">你自己的资料：原地索引、不上传；目录与重扫描在左栏「知识库」页配置。</div>
      </div>
    </div>
  );
}

function SearchIco(): React.ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 摄像头画面（票 24 虚拟设备）
// ---------------------------------------------------------------------------

function CamPane(): React.ReactNode {
  const mcpStatus = useStore((s) => s.mcpStatus);
  const addAttachment = useStore((s) => s.addAttachment);
  const showToast = useStore((s) => s.showToast);
  const [frame, setFrame] = useState<{ assetId: string; time: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await request<{ assetId: string; mimeType: string } | { error: string }>("device.cameraFrame");
      if ("error" in r) {
        showToast(r.error);
        return;
      }
      setFrame({ assetId: r.assetId, time: new Date().toTimeString().slice(0, 8) });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="pane-body scroll">
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>摄像头 · 当前帧</b>
        <span className="right live">
          <span className="pulse" />
          {mcpStatus["camera"]?.status === "ready" ? "虚拟设备 · 已连接" : (mcpStatus["camera"]?.status ?? "连接中")}
        </span>
      </div>
      <div className="camframe">
        {frame ? (
          <img src={assetUrlOf(frame.assetId)} style={{ maxHeight: 240 }} alt="摄像头当前帧" />
        ) : (
          <div style={{ height: 180, display: "grid", placeItems: "center", color: "var(--fg-3)", fontSize: 12 }}>{busy ? <span className="spin" /> : "暂无帧"}</div>
        )}
        <div className="cammeta">
          <CameraIcon size={12} />
          最近帧 · {frame?.time ?? "—"}
          <span className="right">
            <button className="bs" style={{ padding: "2px 10px" }} onClick={() => void refresh()}>
              刷新预览
            </button>
          </span>
        </div>
      </div>
      <p className="newtab-h" style={{ marginTop: 10 }}>
        摄像头 MCP 只提供当前帧（base64，不落盘）；「抓取」会把这一帧作为图像行放进对话，作为本条消息的输入。
      </p>
      <button
        className="fly-bp"
        style={{ width: "100%" }}
        onClick={() => {
          if (frame) {
            addAttachment({ assetId: frame.assetId, mimeType: "image/jpeg", kind: "camera" });
            showToast("已加入输入条附件，写一句话即可发送");
          }
        }}
      >
        抓取当前帧发给 agent
      </button>
    </div>
  );
}

function assetUrlOf(assetId: string): string {
  return `agri-asset://${assetId}/${assetId}`;
}

// ---------------------------------------------------------------------------
// 会话资产（票 08：本会话图像与检测结果）
// ---------------------------------------------------------------------------

function AssetsPane(): React.ReactNode {
  const activeId = useStore((s) => s.activeSessionId);
  const rows = useStore((s) => (activeId ? s.rows[activeId] : undefined)) as ConversationRow[] | undefined;
  const assets = (rows ?? []).filter((r) => r.kind === "imageAsset") as Array<ConversationRow & { kind: "imageAsset" }>;
  const detector = useStore((s) => s.detector);
  const totalBoxes = assets.reduce((n, a) => n + (a.detector?.boxes ?? 0), 0);

  return (
    <div className="pane-body scroll">
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>本会话资产</b>
        <span className="right" style={{ fontSize: 11, color: "var(--fg-3)" }}>
          {assets.length} 张图像{totalBoxes > 0 ? ` · ${totalBoxes} 个检测框` : ""}
        </span>
      </div>
      {assets.length === 0 ? (
        <div className="newtab-h">本会话还没有图像。用输入条的「上传图片…」或摄像头「抓取」加入。</div>
      ) : (
        <div className="astgrid">
          {assets.map((a) => (
            <div key={a.rowId} className="astcard">
              <img className="thumb" src={assetUrlOf(a.assetId)} alt="会话资产" />
              <div className="am">
                <b>{a.source === "camera" ? "摄像头抓帧" : "叶片照片"}</b>
                {a.source === "camera" ? "摄像头 MCP" : "用户上传"} · {a.width ? `${a.width}×${a.height}` : ""} · {a.detector ? `${a.detector.boxes} 个检测框` : "未检测"}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="astsum">
        <b>检测汇总</b>
        <br />
        检测器：{detector?.activeId ?? "未安装"} · {detector?.matchesRecommended ? "已映射" : detector?.available ? "未映射" : "不可用"} · 输入 {detector?.inputSize ?? 640}×{detector?.inputSize ?? 640}
        <br />
        结果：检测目标 ×{totalBoxes}（类别映射自推荐检测器，结果只喂给模型、不展示框）
      </div>
      <p className="newtab-h" style={{ marginTop: 10 }}>
        资产按 sha256 内容寻址存储（票 08）；更换检测器后历史结果保留原样并标注来源检测器（票 15）。
      </p>
    </div>
  );
}
