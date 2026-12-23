/** 左栏（原型 1:1）：品牌、导航、按田分组会话、新建工作区、底部账号。 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { Leaf, Plus, Book, Market, Search, Gear } from "./icons";

function relTime(ts: number, absolute: boolean): string {
  if (absolute) return new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)} 天前`;
  return `${Math.floor(diff / (7 * 86400_000))} 周前`;
}

interface Group {
  key: string;
  name: string;
  prov: string;
  sessionIds: string[];
}

export function Sidebar(): React.ReactNode {
  const sessions = useStore((s) => s.sessions);
  const workspaces = useStore((s) => s.workspaces);
  const activeId = useStore((s) => s.activeSessionId);
  const openSession = useStore((s) => s.openSession);
  const setView = useStore((s) => s.setView);
  const view = useStore((s) => s.view);
  const setFlyout = useStore((s) => s.setFlyout);
  const openSettings = useStore((s) => s.openSettings);
  const deleteSession = useStore((s) => s.deleteSession);
  const flyout = useStore((s) => s.flyout);
  const searchNonce = useStore((s) => s.sessionSearchNonce);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const filterRef = useRef<HTMLInputElement>(null);

  // Ctrl+K（快捷键页承诺过）：展开并聚焦会话搜索框
  useEffect(() => {
    if (searchNonce > 0) {
      setFilterOpen(true);
      setTimeout(() => filterRef.current?.focus(), 30);
    }
  }, [searchNonce]);

  // 按田分组（票 33 方案 B）：工作区顺序 + 默认区殿后
  const groups = useMemo<Group[]>(() => {
    const byWs = new Map<string, string[]>();
    for (const s of sessions) {
      const key = s.workspaceId ?? "__default__";
      const arr = byWs.get(key) ?? [];
      arr.push(s.id);
      byWs.set(key, arr);
    }
    const out: Group[] = workspaces
      .filter((w) => (byWs.get(w.id) ?? []).length > 0)
      .map((w) => ({ key: w.id, name: w.name, prov: w.province, sessionIds: byWs.get(w.id) ?? [] }));
    const def = byWs.get("__default__") ?? [];
    if (def.length > 0 || workspaces.length === 0) {
      out.push({ key: "__default__", name: "默认区", prov: "", sessionIds: def });
    }
    return out;
  }, [sessions, workspaces]);

  const match = (title: string): boolean => !filter.trim() || title.includes(filter.trim());

  return (
    <aside className="col-side">
      <div className="brand">
        <div className="brand-mark">
          <Leaf size={15} />
        </div>
        <div>
          <div className="brand-name">Agshield</div>
          <div className="brand-sub">作物病虫害智能诊断</div>
        </div>
      </div>

      <nav className="nav">
        <button className="nav-item primary" data-flyout-trigger onClick={() => setFlyout(flyout === "session" ? null : "session")}>
          <Plus size={15} />
          新建对话<span className="kbd">Ctrl+N</span>
        </button>
        <button className={`nav-item ${view === "kb" ? "active" : ""}`} onClick={() => setView(view === "kb" ? "chat" : "kb")}>
          <Book size={15} />
          知识库
        </button>
        <button className={`nav-item ${view === "market" ? "active" : ""}`} onClick={() => setView(view === "market" ? "chat" : "market")}>
          <Market size={15} />
          Skill 市场
        </button>
      </nav>

      <div className="sect">
        会话记录 · 全部田块
        <span className="tools">
          <button
            title="搜索会话（Ctrl+K）"
            onClick={() => {
              setFilterOpen((v) => !v);
              setTimeout(() => filterRef.current?.focus(), 30);
            }}
          >
            <Search size={12} />
          </button>
        </span>
      </div>
      {filterOpen && (
        <div style={{ padding: "0 10px 6px" }}>
          <div className="s-search" style={{ height: 28 }}>
            <Search size={12} />
            <input ref={filterRef} placeholder="搜索会话" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
      )}
      <div className="sessions scroll" style={{ flex: 1, minHeight: 0 }}>
        {groups.map((g) => {
          const ids = g.sessionIds.filter((id) => match(sessions.find((s) => s.id === id)?.title ?? ""));
          if (ids.length === 0 && filter.trim()) return null;
          const fold = folded[g.key] ?? false;
          return (
            <div key={g.key} className={`grp ${fold ? "folded" : ""}`}>
              <button className="grp-h" onClick={() => setFolded((f) => ({ ...f, [g.key]: !fold }))}>
                <span className="nm">{g.name}</span>
                {g.prov ? <small>{g.prov}</small> : null}
                <span className="chev">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                </span>
              </button>
              <div className="grp-sessions">
                {ids.map((id) => {
                  const s = sessions.find((x) => x.id === id);
                  if (!s) return null;
                  return (
                    <button
                      key={id}
                      className={`session ${id === activeId ? "active" : ""}`}
                      onClick={() => void openSession(id)}
                      title="右键删除会话"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (window.confirm(`删除会话「${s.title}」？该操作不可恢复。`)) void deleteSession(id);
                      }}
                    >
                      <span className="s-title">{s.title}</span>
                      <span className="s-time">{relTime(s.updatedAt, uiPrefsTimeAbsolute())}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
        <button className="ghost-add" data-flyout-trigger onClick={() => setFlyout(flyout === "workspace" ? null : "workspace")}>
          <Plus size={13} strokeWidth={2} />
          新建工作区
        </button>
      </div>

      <div className="me">
        <div className="avatar">农</div>
        <span className="who">农田小助手</span>
        <button className="icon-btn" title="设置" onClick={() => openSettings("appearance")}>
          <Gear size={15} />
        </button>
      </div>
    </aside>
  );
}

/** 时间格式偏好（外观页设置；相对/绝对）。 */
function uiPrefsTimeAbsolute(): boolean {
  try {
    return localStorage.getItem("agri.ui.timeFormat") === "absolute";
  } catch {
    return false;
  }
}
