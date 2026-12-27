/** 左栏（原型 1:1）：品牌、导航、按田分组会话、新建工作区、底部账号。 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { SessionSummary, Workspace } from "@agri/domain";
import { useStore } from "../store";
import { request } from "../rpc";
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
  /** 工作区 id；默认区为 null（默认区不可删除）。 */
  workspaceId: string | null;
}

type CtxMenu = { kind: "session"; id: string; x: number; y: number } | { kind: "workspace"; id: string; x: number; y: number };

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
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);
  const renameSession = useStore((s) => s.renameSession);
  const showToast = useStore((s) => s.showToast);
  const searchNonce = useStore((s) => s.sessionSearchNonce);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<CtxMenu | null>(null);
  const [renameDlg, setRenameDlg] = useState<{ id: string; value: string } | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (): void => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const exportSession = async (s: SessionSummary): Promise<void> => {
    setMenu(null);
    try {
      const r = await request<{ path: string; images: number }>("session.export", { id: s.id });
      if (!r.path) return;
      showToast(`已导出${r.images > 0 ? `（含 ${r.images} 张图片）` : ""}：${r.path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteWorkspaceFromMenu = async (w: Workspace): Promise<void> => {
    setMenu(null);
    try {
      const preview = await request<{ sessions: number; memories: number }>("workspace.deletePreview", { id: w.id });
      if (
        !(await useStore
          .getState()
          .askConfirm(
            `删除工作区「${w.name}」将连带删除 ${preview.sessions} 条会话、${preview.memories} 条记忆。\n该操作不可恢复，确定删除？`,
            { okText: "删除" },
          ))
      ) {
        return;
      }
      await deleteWorkspace(w.id);
      showToast(`已删除工作区「${w.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  // Electron 不实现 window.prompt（无弹窗、直接返回 null），重命名改用应用内对话框
  const renameFromMenu = (s: SessionSummary): void => {
    setMenu(null);
    setRenameDlg({ id: s.id, value: s.title });
  };

  const commitRename = async (): Promise<void> => {
    const dlg = renameDlg;
    if (!dlg) return;
    const title = dlg.value.trim();
    setRenameDlg(null);
    if (!title) return;
    try {
      await renameSession(dlg.id, title);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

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
    // 所有工作区都显示（含暂无会话的），避免新建后"消失"；默认区仅在有会话或没有工作区时显示
    const out: Group[] = workspaces.map((w) => ({
      key: w.id,
      name: w.name,
      prov: w.province,
      sessionIds: byWs.get(w.id) ?? [],
      workspaceId: w.id,
    }));
    const def = byWs.get("__default__") ?? [];
    if (def.length > 0 || workspaces.length === 0) {
      out.push({ key: "__default__", name: "默认区", prov: "", sessionIds: def, workspaceId: null });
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
        <button
          className="nav-item primary"
          data-flyout-trigger="session"
          title="新建对话"
          onClick={(e) => {
            e.stopPropagation();
            // 始终打开（浮层已开时再点不关闭；关闭用浮层右上角 × 或点空白处）
            setFlyout("session");
          }}
        >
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
              <button
                className="grp-h"
                onClick={() => setFolded((f) => ({ ...f, [g.key]: !fold }))}
                title={g.workspaceId ? "右键：删除工作区" : undefined}
                onContextMenu={
                  g.workspaceId
                    ? (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setMenu({ kind: "workspace", id: g.workspaceId as string, x: e.clientX, y: e.clientY });
                      }
                    : undefined
                }
              >
                <span className="nm">{g.name}</span>
                {g.prov ? <small>{g.prov}</small> : null}
                <span className="chev">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                </span>
              </button>
              <div className="grp-sessions">
                {ids.length === 0 && !filter.trim() ? <div className="grp-empty">暂无会话</div> : null}
                {ids.map((id) => {
                  const s = sessions.find((x) => x.id === id);
                  if (!s) return null;
                  return (
                    <button
                      key={id}
                      className={`session ${id === activeId ? "active" : ""}`}
                      onClick={() => void openSession(id)}
                      title="右键：重命名 / 导出 / 删除"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setMenu({ kind: "session", id, x: e.clientX, y: e.clientY });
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
        <button className="ghost-add" data-flyout-trigger="workspace" onClick={() => setFlyout("workspace")}>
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
      {menu
        ? (() => {
            const style = { left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 150) };
            if (menu.kind === "workspace") {
              const w = workspaces.find((x) => x.id === menu.id);
              if (!w) return null;
              return (
                <div className="ctxmenu" style={style} onClick={(e) => e.stopPropagation()}>
                  <button onClick={() => void deleteWorkspaceFromMenu(w)} className="danger">
                    删除工作区…
                  </button>
                </div>
              );
            }
            const s = sessions.find((x) => x.id === menu.id);
            if (!s) return null;
            return (
              <div className="ctxmenu" style={style} onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => {
                    setMenu(null);
                    void openSession(s.id);
                  }}
                >
                  打开
                </button>
                <button onClick={() => renameFromMenu(s)}>重命名…</button>
                <button onClick={() => void exportSession(s)}>导出为 Markdown…</button>
                <div className="pop-div" />
                <button
                  className="danger"
                  onClick={() => {
                    setMenu(null);
                    void useStore
                      .getState()
                      .askConfirm(`删除会话「${s.title}」？该操作不可恢复。`, { okText: "删除" })
                      .then((ok) => {
                        if (ok) void deleteSession(s.id);
                      });
                  }}
                >
                  删除
                </button>
              </div>
            );
          })()
        : null}
      {renameDlg ? (
        <div className="dlg-ov" onClick={() => setRenameDlg(null)}>
          <div className="dlg" onClick={(e) => e.stopPropagation()}>
            <h4>重命名会话</h4>
            <input
              className="inp"
              autoFocus
              value={renameDlg.value}
              onChange={(e) => setRenameDlg((d) => (d ? { ...d, value: e.target.value } : d))}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitRename();
                else if (e.key === "Escape") setRenameDlg(null);
              }}
            />
            <div className="dlg-act">
              <button className="bs" onClick={() => setRenameDlg(null)}>
                取消
              </button>
              <button className="bp" onClick={() => void commitRename()}>
                确定
              </button>
            </div>
          </div>
        </div>
      ) : null}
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
