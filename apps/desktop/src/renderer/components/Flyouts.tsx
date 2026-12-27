/**
 * 新建会话 / 新建工作区浮层（票 33/39：浮层 + 下拉，不做弹窗）。
 * 箭头对准触发点（新建对话按钮 / 新建工作区虚框）。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { request } from "../rpc";
import { PROVINCES, type Workspace } from "@agri/domain";
import { X, Plus, ChevD } from "./icons";

export function Flyouts(): React.ReactNode {
  const flyout = useStore((s) => s.flyout);
  const setFlyout = useStore((s) => s.setFlyout);
  const workspaces = useStore((s) => s.workspaces);
  const packs = useStore((s) => s.packs);
  const refreshWorkspaces = useStore((s) => s.refreshWorkspaces);
  const newSession = useStore((s) => s.newSession);
  const showToast = useStore((s) => s.showToast);
  const openSettings = useStore((s) => s.openSettings);

  // 新建会话
  const [selWs, setSelWs] = useState<string>("__default__");
  const [selPack, setSelPack] = useState<string>("");
  const [ddWs, setDdWs] = useState(false);
  const [ddPack, setDdPack] = useState(false);
  // 新建工作区
  const [wsName, setWsName] = useState("");
  const [wsProv, setWsProv] = useState("湖南省");
  const [wsAddr, setWsAddr] = useState("");
  const [ddProv, setDdProv] = useState(false);
  const [creating, setCreating] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // 浮层定位：贴着触发按钮（[data-flyout-trigger="session|workspace"]）的右侧，箭头对准按钮中心；视口边缘自动夹紧
  const [pos, setPos] = useState<{ left: number; top: number; ay: number } | null>(null);

  useEffect(() => {
    // 打开时重置选择：包默认内置水稻
    if (flyout) {
      const builtin = packs.find((p) => p.official) ?? packs[0];
      setSelPack(builtin?.id ?? "");
      setDdWs(false);
      setDdPack(false);
      setDdProv(false);
    }
  }, [flyout, packs]);

  useEffect(() => {
    // 点击外部：关浮层；点在触发按钮上：交给按钮自身的开关逻辑；点浮层内空白：收起展开中的下拉
    const onDoc = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("[data-flyout-trigger]")) return;
      if (!rootRef.current || !el || !rootRef.current.contains(el)) {
        setFlyout(null);
        return;
      }
      if (!el.closest(".dd")) {
        setDdWs(false);
        setDdPack(false);
        setDdProv(false);
      }
    };
    document.addEventListener("click", onDoc);
    return () => document.removeEventListener("click", onDoc);
  }, []);

  useLayoutEffect(() => {
    if (!flyout) {
      setPos(null);
      return;
    }
    const place = (): void => {
      const trigger = document.querySelector<HTMLElement>(`[data-flyout-trigger="${flyout}"]`);
      const el = rootRef.current?.querySelector<HTMLElement>(".flyout");
      if (!trigger || !el) return;
      const tr = trigger.getBoundingClientRect();
      const fw = el.offsetWidth;
      const fh = el.offsetHeight;
      const gap = 10;
      const left = Math.max(8, Math.min(tr.right + gap, window.innerWidth - fw - 8));
      const top = Math.max(8, Math.min(tr.top + tr.height / 2 - 18, window.innerHeight - fh - 8));
      const ay = Math.max(14, Math.min(tr.top + tr.height / 2 - top - 5, fh - 24));
      setPos({ left, top, ay });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [flyout]);

  if (!flyout) return null;

  const flyoutStyle = pos
    ? ({ left: pos.left, top: pos.top, ["--ay" as string]: `${pos.ay}px` } as React.CSSProperties)
    : undefined;

  const selectedWs = selWs === "__default__" ? null : workspaces.find((w) => w.id === selWs) ?? null;
  const selectedPack = packs.find((p) => p.id === selPack) ?? null;
  const thirdPack = selectedPack && !selectedPack.official;

  const createWorkspace = async (): Promise<void> => {
    if (!wsName.trim() || !wsProv) return;
    setCreating(true);
    try {
      await request("workspace.create", { name: wsName.trim(), province: wsProv, address: wsAddr.trim() || undefined });
      await refreshWorkspaces();
      setWsName("");
      setWsAddr("");
      setFlyout("session");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div ref={rootRef}>
      {flyout === "session" && (
        <div className="flyout open" style={flyoutStyle}>
          <div className="f-h">
            <h4>新建会话</h4>
            <button className="x" onClick={() => setFlyout(null)}>
              <X size={13} />
            </button>
          </div>
          <div className="f-b">
            <div className="f-lab">
              工作区<small>可不选（默认区）</small>
            </div>
            <div className={`dd ${ddWs ? "open" : ""}`}>
              <button
                className="selrow"
                onClick={(e) => {
                  e.stopPropagation();
                  setDdWs((v) => !v);
                  setDdPack(false);
                }}
              >
                <span className="v">
                  {selectedWs ? `${selectedWs.name}` : "默认区"}
                  {selectedWs ? <small>{selectedWs.province}</small> : <small>无地域信息</small>}
                </span>
                <span className="cv">
                  <ChevD size={12} />
                </span>
              </button>
              <div className="poplist">
                <button
                  className={`pop-it ${selWs === "__default__" ? "on" : ""}`}
                  onClick={() => {
                    setSelWs("__default__");
                    setDdWs(false);
                  }}
                >
                  <span className="nm">默认区</span>
                  <small>无地域信息</small>
                </button>
                {workspaces.map((w) => (
                  <button
                    key={w.id}
                    className={`pop-it ${selWs === w.id ? "on" : ""}`}
                    onClick={() => {
                      setSelWs(w.id);
                      setDdWs(false);
                    }}
                  >
                    <span className="nm">{w.name}</span>
                  <small>{w.province}</small>
                </button>
              ))}
              </div>
            </div>
            {selWs === "__default__" && (
              <div className="fly-hint" style={{ display: "block" }}>
                默认区会话不带省份、地址，也没有长期记忆；agent 需要地域信息时会在对话里问你。
              </div>
            )}

            <div className="f-lab" style={{ marginTop: 6 }}>
              作物技能包<small>必选 · 一个会话一个作物</small>
            </div>
            <div className={`dd ${ddPack ? "open" : ""}`}>
              <button
                className="selrow"
                onClick={(e) => {
                  e.stopPropagation();
                  setDdPack((v) => !v);
                  setDdWs(false);
                }}
              >
                <span className="v">
                  {selectedPack ? `${selectedPack.name} v${selectedPack.version}` : "选择技能包"}
                  <small>{selectedPack?.official ? (selectedPack.builtin ? "内置" : "官方") : "第三方"}</small>
                </span>
                <span className="cv">
                  <ChevD size={12} />
                </span>
              </button>
              <div className="poplist">
                {packs.map((p) => (
                  <button
                    key={p.id}
                    className={`pop-it ${selPack === p.id ? "on" : ""}`}
                    onClick={() => {
                      setSelPack(p.id);
                      setDdPack(false);
                    }}
                  >
                    <span className="nm">
                      {p.name} v{p.version}
                    </span>
                    <small>{p.official ? (p.builtin ? "内置" : "官方") : "第三方"}</small>
                  </button>
                ))}
                <div className="pop-div" />
                <button
                  className="pop-it add"
                  onClick={() => {
                    setFlyout(null);
                    openSettings("packs");
                  }}
                >
                  <Plus size={12} strokeWidth={2} />
                  <span className="nm">去设置安装更多…</span>
                </button>
              </div>
            </div>
            {thirdPack && (
              <div className="warnbox">
                <b>第三方包检索不到官方知识库</b>——查不到带出处的药剂剂量与安全间隔期，用药结论只能参考包内方法论与你上传的本地资料。
              </div>
            )}
            <div className="fly-hint">
              没有合适的包？
              <a
                onClick={() => {
                  setFlyout(null);
                  openSettings("packs");
                }}
              >
                去设置安装
              </a>
            </div>

            <button
              className="fly-bp"
              style={{ marginTop: 6 }}
              disabled={!selectedPack}
              onClick={() => {
                void newSession(selectedWs ? selectedWs.id : null, selectedPack?.id ?? "");
              }}
            >
              开始会话
            </button>
          </div>
        </div>
      )}

      {flyout === "workspace" && (
        <div className="flyout open" style={flyoutStyle}>
          <div className="f-h">
            <h4>新建工作区</h4>
            <button className="x" onClick={() => setFlyout(null)}>
              <X size={13} />
            </button>
          </div>
          <div className="f-b">
            <div className="f-lab">
              名称<small>必填 · 如「李家湾水田」</small>
            </div>
            <input className="inp" value={wsName} onChange={(e) => setWsName(e.target.value)} placeholder="这块田的名字" />
            <div className="f-lab" style={{ marginTop: 8 }}>
              省份<small>必填 · 决定稻区与生育期日历</small>
            </div>
            <div className={`dd ${ddProv ? "open" : ""}`}>
              <button
                className="selrow"
                onClick={(e) => {
                  e.stopPropagation();
                  setDdProv((v) => !v);
                }}
              >
                <span className="v">{wsProv || "选择省份…"}</span>
                <span className="cv">
                  <ChevD size={12} />
                </span>
              </button>
              <div className="poplist">
                {PROVINCES.map((p) => (
                  <button
                    key={p}
                    className={`pop-it ${wsProv === p ? "on" : ""}`}
                    onClick={() => {
                      setWsProv(p);
                      setDdProv(false);
                    }}
                  >
                    <span className="nm">{p}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="f-lab" style={{ marginTop: 8 }}>
              地址<small>选填 · 原样进入系统提示词</small>
            </div>
            <input className="inp" value={wsAddr} onChange={(e) => setWsAddr(e.target.value)} placeholder="如：湖南省岳阳市华容县××镇（越具体越利于农时判断）" />
            <div className="fly-hint">
              名称、省份、地址<b>一经创建不可修改</b>；删除工作区会连带删除其全部会话与记忆（二次确认，在 设置 → 工作区 操作）。
            </div>
            <button className="fly-bp" style={{ marginTop: 6 }} disabled={!wsName.trim() || !wsProv || creating} onClick={() => void createWorkspace()}>
              创建
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
