/**
 * 新建工作区浮层（票 39：浮层 + 下拉，不做弹窗）。
 * 箭头对准触发点（新建工作区虚框）；新建会话不再走浮层，直接进入中栏草稿页。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { request } from "../rpc";
import { PROVINCES } from "@agri/domain";
import { usePopover } from "../lib/popover";
import { X, ChevD } from "./icons";

export function Flyouts(): React.ReactNode {
  const flyout = useStore((s) => s.flyout);
  const setFlyout = useStore((s) => s.setFlyout);
  const refreshWorkspaces = useStore((s) => s.refreshWorkspaces);
  const setDraftWorkspace = useStore((s) => s.setDraftWorkspace);
  const showToast = useStore((s) => s.showToast);

  // 新建工作区
  const [wsName, setWsName] = useState("");
  const [wsProv, setWsProv] = useState("湖南省");
  const [wsAddr, setWsAddr] = useState("");
  const ddProv = usePopover("flyout:prov");
  const [ddProvUp, setDdProvUp] = useState(false);
  const [creating, setCreating] = useState(false);
  const [nameErr, setNameErr] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const wsNameRef = useRef<HTMLInputElement>(null);
  // 浮层定位：贴着触发按钮（[data-flyout-trigger="workspace"]）的右侧，箭头对准按钮中心；视口边缘自动夹紧
  const [pos, setPos] = useState<{ left: number; top: number; ay: number } | null>(null);

  useEffect(() => {
    if (flyout) ddProv.close();
  }, [flyout]);

  useEffect(() => {
    // 点击外部：关浮层；点在触发按钮上：交给按钮自身的开关逻辑；点浮层内空白：收起展开中的下拉
    const onDoc = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("[data-flyout-trigger]")) return;
      if (!rootRef.current || !el || !rootRef.current.contains(el)) {
        setFlyout(null);
        return;
      }
      if (!el.closest(".dd")) ddProv.close();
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

  const createWorkspace = async (): Promise<void> => {
    if (!wsName.trim() || !wsProv) {
      setNameErr(true);
      wsNameRef.current?.focus();
      return;
    }
    setCreating(true);
    try {
      const created = await request("workspace.create", { name: wsName.trim(), province: wsProv, address: wsAddr.trim() || undefined });
      await refreshWorkspaces();
      // 草稿页新建的工作区直接选中，方便马上开始会话
      if (useStore.getState().activeSessionId === null) setDraftWorkspace(created.id);
      setWsName("");
      setWsAddr("");
      setFlyout(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div ref={rootRef}>
      {flyout === "workspace" && (
        <div className="flyout open" style={flyoutStyle}>
          <div className="f-h">
            <h4>新建工作区</h4>
            <button className="x" onClick={() => setFlyout(null)}>
              <X size={14} />
            </button>
          </div>
          <div className="f-b">
            <div className="f-lab">名称</div>
            <input
              ref={wsNameRef}
              className={`inp ${nameErr ? "inp-flash" : ""}`}
              value={wsName}
              onChange={(e) => {
                setWsName(e.target.value);
                setNameErr(false);
              }}
              onAnimationEnd={() => setNameErr(false)}
              placeholder="这块田的名字"
            />
            <div className="f-lab" style={{ marginTop: 8 }}>
              省份
            </div>
            <div className={`dd ${ddProv.open ? "open" : ""} ${ddProvUp ? "up" : ""}`} data-popover-root>
              <button
                className="selrow"
                data-popover-trigger
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setDdProvUp(window.innerHeight - r.bottom < 250);
                  ddProv.toggle();
                }}
              >
                <span className="v">{wsProv || "选择省份…"}</span>
                <span className="cv">
                  <ChevD size={14} />
                </span>
              </button>
              <div className="poplist">
                {PROVINCES.map((p) => (
                  <button
                    key={p}
                    className={`pop-it ${wsProv === p ? "on" : ""}`}
                    onClick={() => {
                      setWsProv(p);
                      ddProv.close();
                    }}
                  >
                    <span className="nm">{p}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="f-lab" style={{ marginTop: 8 }}>
              地址
            </div>
            <input className="inp" value={wsAddr} onChange={(e) => setWsAddr(e.target.value)} placeholder="如：湖南省岳阳市华容县××镇" />
            <button className="fly-bp" style={{ marginTop: 6 }} disabled={creating} onClick={() => void createWorkspace()}>
              创建
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
