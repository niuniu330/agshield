/**
 * 右栏工作台（原型 1:1）：可关闭标签系统（数据看板/知识库/摄像头画面/+ 新标签页），左缘可拖动调宽。
 * 看板：田块实时环境（六格 + 叶面湿度 sparkline）+ 诊断足迹（作用域切换）。
 */
import React, { useEffect, useMemo, useState } from "react";
import { useStore, uiPrefs } from "../store";
import { request } from "../rpc";
import { CROP_LABELS, SENSOR_FIELD_LABELS, UI_PREF_LIMITS, activeWorkspaceIdOf, type DiagnosisRecentItem } from "@agri/domain";
import { assetUrl } from "../lib/assets";
import { Chart, Book, CameraIcon, X, Plus, PaneToggle, Search } from "./icons";
import { KbCropSwitcher, KbEntityList, filterKbEntities } from "./KbCropSwitch";

type TabId = "dash" | "kb" | "cam";

const NEW_TAB_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 10h18" />
  </svg>
);

const TAB_META: Record<TabId, { label: string; icon: React.ReactNode }> = {
  dash: { label: "数据看板", icon: <Chart size={17} /> },
  kb: { label: "知识库", icon: <Book size={17} /> },
  cam: { label: "摄像头画面", icon: <CameraIcon size={17} /> },
};

/** 右栏宽度：localStorage 记忆，夹在 260–640px（domain 的 ui-prefs 负责夹取）。 */
const paneWidth = (): number => uiPrefs.get("paneWidth");

function sensorDecimals(): number {
  return uiPrefs.get("sensorPrecision");
}

export function RightPane(): React.ReactNode {
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const homeWorkspaceId = useStore((s) => s.draftWorkspaceId);
  const camPaneKey = activeSessionId
    ? activeWorkspaceIdOf(sessions, activeSessionId) ?? ""
    : homeWorkspaceId ?? "";
  const togglePane = useStore((s) => s.togglePane);
  // 标签状态放 store：折叠右栏会卸载本组件，再展开时恢复原标签
  const openTabs = useStore((s) => s.paneTabs);
  const active = useStore((s) => s.paneActive);
  const setOpenTabs = useStore((s) => s.setPaneTabs);
  const setActive = useStore((s) => s.setPaneActive);
  const [width, setWidth] = useState(paneWidth);

  // 拖左缘调宽：按容器左边界换算，夹紧 [260, min(640, 窗口宽-左栏宽-360)]
  const startResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const limits = UI_PREF_LIMITS.paneWidth;
    const sideW = uiPrefs.get("sideWidth");
    const maxW = Math.max(limits.min, Math.min(limits.max, window.innerWidth - sideW - 360));
    let latest = startW;
    const onMove = (ev: PointerEvent): void => {
      latest = Math.min(maxW, Math.max(limits.min, startW + (startX - ev.clientX)));
      setWidth(latest);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      uiPrefs.set("paneWidth", Math.round(latest));
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const closeTab = (id: string): void => {
    const next = openTabs.filter((t) => t !== id);
    setOpenTabs(next);
    if (next.length === 0) {
      // 最后一个标签被关掉 → 收起右栏，不再凭空补一个新标签页
      setActive("dash");
      togglePane();
    } else if (active === id) {
      setActive(next[next.length - 1] ?? "dash");
    }
  };

  const openFromNew = (id: string): void => {
    // 新标签页「打开」：当前 new 标签原地变成目标（不另开标签，票 22）
    const next = openTabs.filter((t) => t !== "new");
    if (!next.includes(id)) next.push(id);
    setOpenTabs(next);
    setActive(id);
  };

  const addNewTab = (): void => {
    if (!openTabs.includes("new")) setOpenTabs([...openTabs, "new"]);
    setActive("new");
  };

  return (
    <aside className="col-pane" style={{ width }}>
      {/* 左缘拖动条：调整右栏宽度 */}
      <div className="pane-resizer" title="拖动调整右栏宽度" onPointerDown={startResize} />
      {/* 右栏拥有自己的标题栏段（ZCode 分区语义）：tabs 归右栏，折叠按钮与窗控贴窗口右上角 */}
      <div className="pane-head">
        <div className="tabs">
          {openTabs.map((t) => {
            const meta = t === "new" ? { label: "新标签页", icon: NEW_TAB_ICON } : TAB_META[t as TabId];
            return (
              <button
                key={t}
                title={meta.label}
                aria-label={meta.label}
                aria-pressed={active === t}
                className={`tab ${active === t ? "active" : ""}`}
                onClick={() => setActive(t)}
              >
                {meta.icon}
                <span>{meta.label}</span>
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
            );
          })}
          <button className="tab-add" title="新标签页" onClick={addNewTab}>
            <Plus size={16} strokeWidth={2} />
          </button>
        </div>
        <div className="pane-tb-right">
          <button className="icon-btn" title="折叠右栏工作台（Ctrl+B）" onClick={togglePane}>
            <PaneToggle size={15} />
          </button>
        </div>
      </div>

      {active === "dash" && openTabs.includes("dash") && <Dashboard />}
      {active === "kb" && openTabs.includes("kb") && <KnowledgePane />}
      {active === "cam" && openTabs.includes("cam") && <CamPane key={camPaneKey} />}
      {active === "new" && (
        <div className="pane-body scroll">
          <h3 style={{ fontSize: 16, fontWeight: 600, margin: "2px 0 8px" }}>工作台</h3>
          <NewTabRow icon={<Chart size={18} />} title="数据看板" desc="本周诊断、趋势图与田块传感器实时读数（2.5 秒刷新）" onOpen={() => openFromNew("dash")} />
          <NewTabRow icon={<Book size={18} />} title="知识库" desc="官方/本地知识库的病虫害实体、别名与数据出处" onOpen={() => openFromNew("kb")} />
          <NewTabRow icon={<CameraIcon size={18} />} title="摄像头画面" desc="摄像头 MCP 当前帧的实时预览，可抓帧发给 agent" onOpen={() => openFromNew("cam")} />
        </div>
      )}
    </aside>
  );
}

function NewTabRow({ icon, title, desc, onOpen }: { icon: React.ReactNode; title: string; desc: string; onOpen: () => void }): React.ReactNode {
  return (
    <div className="newtab">
      <span className="ntic">{icon}</span>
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
  const workspaces = useStore((s) => s.workspaces);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const dashWorkspaceId = useStore((s) => s.dashWorkspaceId);
  const setDashWorkspace = useStore((s) => s.setDashWorkspace);
  const deviceWorkspaces = useStore((s) => s.deviceWorkspaces);
  const pollSeconds = useStore((s) => s.settings?.sensorPollSeconds ?? 2.5);
  const [leafHist, setLeafHist] = useState<number[]>([]);
  const [ago, setAgo] = useState(0);
  const [scope, setScope] = useState("all");
  const [footprints, setFootprints] = useState<DiagnosisRecentItem[]>([]);

  const activeWsId = activeWorkspaceIdOf(sessions, activeSessionId);
  // 看板看哪块田：显式选择优先，默认跟随当前会话（票 43）；只列已配置传感器的工作区，默认区不在列表里
  const viewWsId = dashWorkspaceId ?? activeWsId;
  const viewWs = viewWsId ? workspaces.find((w) => w.id === viewWsId) : undefined;
  const wsOptions = deviceWorkspaces
    .map((id) => workspaces.find((w) => w.id === id))
    .filter((w): w is NonNullable<typeof w> => Boolean(w));
  const configured = Boolean(viewWsId && deviceWorkspaces.includes(viewWsId));

  // 轮询收口：只有看板打开时循环读取；窗口隐藏暂停，恢复可见立即读一次
  useEffect(() => {
    setLeafHist([]);
    setAgo(0);
    useStore.setState({ sensorLive: null });
    if (!viewWsId || !configured) return;
    let disposed = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      if (document.hidden || disposed || reading) return;
      reading = true;
      const result = await request("device.sensorLive", { workspaceId: viewWsId }).catch((error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
      }));
      reading = false;
      if (disposed || document.hidden) return;
      useStore.getState().setSensorLive(result);
      if ("fields" in result) {
        setLeafHist((h) => [...h.slice(-25), result.fields.leafWetnessPct]);
        setAgo(0);
      }
      timer = setTimeout(() => void poll(), Math.max(1, pollSeconds) * 1000);
    };
    const onVisibility = (): void => {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [viewWsId, configured, pollSeconds]);

  // 诊断足迹：按选择的工作区服务端过滤（all = 全部田块）
  useEffect(() => {
    let current = true;
    const workspaceId = scope === "all" ? undefined : scope === "default" ? null : scope;
    void request("diagnosis.recent", { workspaceId })
      .then((rows) => {
        if (current) setFootprints(rows);
      })
      .catch(() => {
        if (current) setFootprints([]);
      });
    return () => {
      current = false;
    };
  }, [scope, sessions, activeSessionId]);

  useEffect(() => {
    const t = setInterval(() => setAgo((a) => a + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const f = sensor && "fields" in sensor ? sensor.fields : undefined;
  const err = !configured ? "该工作区尚未启用传感器" : sensor && "error" in sensor ? sensor.error : null;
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

  const footRows = footprints;

  return (
    <div className="pane-body scroll">
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>田块实时环境</b>
        {f ? (
          <span className="right live">
            <span className="pulse" />
            {ago <= 0 ? "刚刚更新" : `${ago} 秒前更新`}
          </span>
        ) : (
          <span className="right">{err ? "暂无读数" : "读取中…"}</span>
        )}
      </div>
      {wsOptions.length > 0 ? (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8, fontSize: 11.5, color: "var(--fg-3)" }}>
          <span>查看田块</span>
          <span className="chip" title="切换查看哪块田的传感器（只列已配置传感器的工作区）">
            <select
              value={dashWorkspaceId ?? "__follow__"}
              onChange={(e) => setDashWorkspace(e.target.value === "__follow__" ? null : e.target.value)}
              style={{ background: "transparent", border: "none", color: "var(--fg)", fontSize: 11.5, outline: "none", cursor: "pointer" }}
            >
              <option value="__follow__">跟随当前会话{activeWsId && viewWs ? `（${viewWs.name}）` : activeWsId ? "" : "（默认区无设备）"}</option>
              {wsOptions.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </span>
        </div>
      ) : null}
      <div className="chartbox" style={{ padding: 11 }}>
        {!viewWsId ? (
          <div style={{ fontSize: 12, color: "var(--fg-3)", paddingBottom: 6 }}>
            默认区没有设备配置
            <br />
            <button className="btn-o" style={{ marginTop: 6 }} onClick={() => useStore.getState().setFlyout("workspace")}>
              新建工作区
            </button>
          </div>
        ) : err ? (
          <div style={{ fontSize: 12, color: "var(--fg-3)", paddingBottom: 6 }}>
            {err}
            <br />
            <button className="btn-o" style={{ marginTop: 6 }} onClick={() => useStore.getState().openSettings(`device-mcp:${viewWsId}`)}>
              配置「{viewWs?.name ?? "该工作区"}」的设备
            </button>
          </div>
        ) : f ? (
          <div className="sensor-grid" style={{ gridTemplateColumns: "repeat(3,1fr)", rowGap: 12 }}>
            {SENSOR_FIELD_LABELS.map(([k, label]) => (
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

      <div className="pane-h">
        <b>诊断足迹</b>
        <span className="right" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <select
            className="chip footprint-filter"
            aria-label="筛选诊断足迹"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">全部田块</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
            <option value="default">默认区</option>
          </select>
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
                <span className="badge mute">降级</span>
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
  const kbCrop = useStore((s) => s.kbCrop);
  const kbMeta = useStore((s) => s.kbMeta);
  const archive = useStore((s) => s.archive);
  const setView = useStore((s) => s.setView);
  const [query, setQuery] = useState("");
  const cropLabel = CROP_LABELS[kbCrop];
  const disease = entities.filter((e) => e.type === "disease").length;
  const insect = entities.filter((e) => e.type === "insect").length;
  const emptyText = "该作物分区尚未启用";
  const firstMatch = filterKbEntities(entities, query)[0];

  return (
    <div className="pane-body scroll">
      <KbCropSwitcher />
      <div className="s-search" style={{ marginBottom: 10 }}>
        <Search size={15} />
        <input placeholder="搜索病虫害或别名" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>{cropLabel}病虫害实体</b>
        <span className="right" style={{ fontSize: 11, color: "var(--fg-3)" }}>
          {entities.length} 个 · {disease} 病害 + {insect} 虫害
        </span>
      </div>
      <KbEntityList entities={entities} query={query} emptyText={emptyText} />
      <div className="fly-hint" style={{ margin: "8px 2px 0" }}>
        {entities.length > 0
          ? `点实体看详情：症状、发生条件、鉴别要点与出处。在对话中直接问「${firstMatch?.name ?? entities[0]?.name ?? ""}」即可触发检索。`
          : "该作物分区尚未启用，暂无实体可浏览；当前会话仍可通过检索使用共享分区（红线名录、权威源目录等）。"}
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
          <span>
            {cropLabel} · {entities.length > 0 ? `${entities.length} 个实体` : "尚未启用"}
          </span>
        </div>
        <div className="kbver-row">
          <b>共享分区</b>
          <span>红线 + 权威源目录</span>
        </div>
        <div className="kbver-row">
          <b>禁限用名录</b>
          <span>{kbMeta ? `${kbMeta.banlistCount} 条 · 版本 ${kbMeta.banlistEffectiveFrom}` : "—"}</span>
        </div>
        <div className="fly-hint">
          本质是云端服务，v1 为本地替身（同名同接口）；名录数据版本 {kbMeta?.banlistEffectiveFrom || "—"}
          {kbMeta?.banlistSource ? `（${kbMeta.banlistSource}）` : ""}，采用前以现行公告为准。检索结果一律标注出处。
        </div>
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

// ---------------------------------------------------------------------------
// 摄像头画面（票 24 虚拟设备）
// ---------------------------------------------------------------------------

function CamPane(): React.ReactNode {
  const mcpStatus = useStore((s) => s.mcpStatus);
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const draftWorkspaceId = useStore((s) => s.draftWorkspaceId);
  const addAttachment = useStore((s) => s.addDraftAttachment);
  const showToast = useStore((s) => s.showToast);
  const [frame, setFrame] = useState<{ assetId: string; time: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 摄像头属于会话所属工作区（票 43）；草稿页没有设备
  const activeWsId = activeSessionId ? activeWorkspaceIdOf(sessions, activeSessionId) : draftWorkspaceId;
  const camKey = activeWsId ?? "";

  const refresh = async (): Promise<void> => {
    setErr(null);
    if (!activeWsId) {
      setFrame(null);
      setErr("当前会话在默认区，没有设备配置。请到某个工作区里配置摄像头。");
      return;
    }
    setBusy(true);
    try {
      const r = await request("device.cameraFrame", { workspaceId: activeWsId });
      if ("error" in r) {
        setFrame(null);
        setErr(r.error);
        return;
      }
      setFrame({ assetId: r.assetId, time: new Date().toTimeString().slice(0, 8) });
    } catch (err2) {
      setErr(err2 instanceof Error ? err2.message : String(err2));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    setFrame(null);
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId]);

  const st = camKey ? (mcpStatus[camKey]?.status ?? "连接中") : "未配置";
  return (
    <div className="pane-body scroll">
      <div className="pane-h" style={{ marginTop: 0 }}>
        <b>摄像头 · 当前帧</b>
        <span className="right live">
          <span className="pulse" />
          {st === "ready" ? "已连接" : st}
        </span>
      </div>
      <div className="camframe">
        {frame ? (
          <img src={assetUrl(frame.assetId)} style={{ maxHeight: 240 }} alt="摄像头当前帧" />
        ) : (
          <div style={{ height: 180, display: "grid", placeItems: "center", color: "var(--fg-3)", fontSize: 12, padding: 12, textAlign: "center" }}>
            {busy ? <span className="spin" /> : (err ?? "暂无帧")}
          </div>
        )}
        <div className="cammeta">
          <CameraIcon size={14} />
          最近帧 · {frame?.time ?? "—"}
          <span className="right">
            {activeWsId && !err ? (
              <button className="bs" style={{ padding: "2px 10px" }} onClick={() => void refresh()}>
                刷新预览
              </button>
            ) : null}
          </span>
        </div>
      </div>
      {err ? (
        <button
          className="btn-o"
          style={{ marginTop: 10 }}
          onClick={() => (activeWsId ? useStore.getState().openSettings(`device-mcp:${activeWsId}`) : useStore.getState().setFlyout("workspace"))}
        >
          {activeWsId ? "配置该工作区的摄像头" : "新建工作区"}
        </button>
      ) : (
        <>
          <button
            className="fly-bp"
            style={{ width: "100%" }}
            onClick={() => {
              if (frame) {
                addAttachment("", { assetId: frame.assetId, mimeType: "image/jpeg", kind: "camera" });
                showToast("已加入输入条附件，写一句话即可发送");
              }
            }}
          >
            抓取当前帧发给 agent
          </button>
        </>
      )}
    </div>
  );
}

