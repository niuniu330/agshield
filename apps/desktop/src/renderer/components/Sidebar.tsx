/** 左栏（原型 1:1）：品牌、导航、按田分组会话、新建工作区、底部账号。 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { UI_PREF_LIMITS, type SessionMatch, type SessionSummary, type Workspace } from "@agri/domain";
import { useStore, uiPrefs } from "../store";

import { request } from "../rpc";
import { usePopover } from "../lib/popover";

/** 左栏默认宽度：拖动不持久化，每次启动回到此值（与 domain ui-prefs DEFAULTS.sideWidth 一致）。 */
const DEFAULTS_SIDE_WIDTH = 274;
import { CropIcon, Leaf, NewChat, Plus, Book, Market, Search, Gear, X } from "./icons";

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
  sessions: SessionSummary[];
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
  const startNewSession = useStore((s) => s.startNewSession);
  const openSettings = useStore((s) => s.openSettings);
  const deleteSession = useStore((s) => s.deleteSession);
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);
  const renameSession = useStore((s) => s.renameSession);
  const showToast = useStore((s) => s.showToast);
  const searchNonce = useStore((s) => s.sessionSearchNonce);
  const goHome = useStore((s) => s.goHome);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [hits, setHits] = useState<Map<string, SessionMatch>>(new Map());
  const [searching, setSearching] = useState(false);
  const query = filter.trim().toLowerCase();
  const closeSearch = (): void => {
    setFilter("");
    setHits(new Map());
    setFilterOpen(false);
  };

  // 正文/作物/田块全文搜索（session.search 返回每会话最近命中与片段）；无命中字段时按标题兜底
  useEffect(() => {
    setHits(new Map());
    setSearching(Boolean(query));
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => {
      void request("session.search", { query })
        .then((matches) => {
          if (current) setHits(new Map(matches.map((m) => [m.sessionId, m])));
        })
        .catch(() => {
          if (current) showToast("正文搜索失败，已按标题、作物和工作区筛选");
        })
        .finally(() => {
          if (current) setSearching(false);
        });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, sessions, showToast]);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<CtxMenu | null>(null);
  const menuPop = usePopover("sidebar:menu");
  const [renameDlg, setRenameDlg] = useState<{ id: string; value: string } | null>(null);
  // 左栏宽度不持久化：本次运行内拖动有效，重启回到默认（uiPrefs 里的 sideWidth 仅作历史兼容读取）
  const [sideWidth, setSideWidth] = useState(() => DEFAULTS_SIDE_WIDTH);
  const filterRef = useRef<HTMLInputElement>(null);

  // 菜单打开/关闭由 popover module 管（点外部 / Escape / 点别的菜单）；右键换目标时保持打开
  const openMenu = (next: CtxMenu): void => {
    setMenu(next);
    menuPop.setOpen(true);
  };
  const closeMenu = (): void => {
    setMenu(null);
    menuPop.close();
  };
  const menuShown = menuPop.open;
  useEffect(() => {
    if (!menuPop.open) setMenu(null);
  }, [menuPop.open]);
  // 右键菜单额外约定：在空白处再右键或窗口尺寸变化时关闭（click/Escape 由 popover module 统一处理）
  useEffect(() => {
    if (!menuPop.open) return;
    const close = (): void => closeMenu();
    window.addEventListener("contextmenu", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("resize", close);
    };
  }, [menuPop.open]);

  const exportSession = (s: SessionSummary): Promise<void> => {
    closeMenu();
    return useStore.getState().exportSession(s.id);
  };

  const deleteWorkspaceFromMenu = async (w: Workspace): Promise<void> => {
    closeMenu();
    try {
      const preview = await request("workspace.deletePreview", { id: w.id });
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
    closeMenu();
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

  // 按田分组（票 33 方案 B）：工作区顺序 + 默认区殿后；搜索时过滤命中会话
  const groups = useMemo<Group[]>(() => {
    const byWs = new Map<string | null, Group>();
    for (const w of workspaces) {
      byWs.set(w.id, { key: w.id, name: w.name, prov: w.province, sessions: [], workspaceId: w.id });
    }
    byWs.set(null, { key: "__default__", name: "默认区", prov: "", sessions: [], workspaceId: null });
    for (const session of sessions) {
      const group = byWs.get(session.workspaceId);
      if (!group) continue;
      if (query && !hits.has(session.id) && ![session.title, session.cropPackName, group.name, group.prov].some((v) => v?.toLowerCase().includes(query))) continue;
      group.sessions.push(session);
    }
    return [...byWs.values()].filter((g) => g.sessions.length > 0 || (!query && (g.workspaceId !== null || workspaces.length === 0)));
  }, [sessions, workspaces, query, hits]);

  const showSession = (id: string): void => {
    void openSession(id, hits.get(id)?.turnId);
  };

  const matchSession = (id: string): SessionMatch | undefined => hits.get(id);

  // 拖右缘调宽：夹紧 [240, min(480, 窗口宽-560)]
  const startSideResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sideWidth;
    const limits = UI_PREF_LIMITS.sideWidth;
    const maxW = Math.max(limits.min, Math.min(limits.max, window.innerWidth - 560));
    let latest = startW;
    const onMove = (ev: PointerEvent): void => {
      latest = Math.min(maxW, Math.max(limits.min, startW + (ev.clientX - startX)));
      setSideWidth(latest);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      // 宽度只在本次运行内生效；重启回到默认 274（不写入 uiPrefs）
      setSideWidth(Math.round(latest));
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <aside className="col-side" style={{ width: sideWidth }}>
      {/* 右缘拖动条：调整左栏宽度 */}
      <div className="side-resizer" title="拖动调整左栏宽度" onPointerDown={startSideResize} />
      <button className="brand" title="返回诊断首页" onClick={goHome}>
        <div className="brand-mark">
          <Leaf size={15} />
        </div>
        <span className="brand-name">Agshield</span>
      </button>

      <nav className="nav">
        <button
          className="nav-item primary"
          title="新建对话"
          onClick={() => startNewSession()}
        >
          <NewChat size={17} />
          新建对话<span className="kbd">Ctrl+N</span>
        </button>
        <button className={`nav-item ${view === "kb" ? "active" : ""}`} onClick={() => setView(view === "kb" ? "chat" : "kb")}>
          <Book size={17} />
          知识库
        </button>
        <button className={`nav-item ${view === "market" ? "active" : ""}`} onClick={() => setView(view === "market" ? "chat" : "market")}>
          <Market size={17} />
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
            <Search size={16} />
          </button>
        </span>
      </div>
      {filterOpen && (
        <div style={{ padding: "0 10px 6px" }}>
          <div className="s-search" style={{ height: 28 }}>
            <Search size={16} />
            <input
              ref={filterRef}
              placeholder="标题、作物、田块或正文"
              value={filter}
              maxLength={80}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.stopPropagation();
                  closeSearch();
                }
                const first = groups[0]?.sessions[0];
                if (e.key === "Enter" && first) showSession(first.id);
              }}
            />
            <button aria-label="关闭搜索" onClick={closeSearch}>
              <X size={12} />
            </button>
          </div>
        </div>
      )}
      <div className="sessions scroll" style={{ flex: 1, minHeight: 0 }}>
        {query && groups.length === 0 ? <div className="grp-empty" role="status">{searching ? "正在搜索…" : "没有匹配的会话"}</div> : null}
        {groups.map((g) => {
          const ids = g.sessions;
          const fold = !query && (folded[g.key] ?? false);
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
                        openMenu({ kind: "workspace", id: g.workspaceId as string, x: e.clientX, y: e.clientY });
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
                {ids.length === 0 ? <div className="grp-empty">{query && !searching ? "没有匹配的会话" : "暂无会话"}</div> : null}
                {ids.map((s) => {
                  const { id, title, cropPackName } = s;
                  const hit = matchSession(id);
                  return (
                    <div className="session-row" key={id}>
                      <button
                        className={`session ${id === activeId ? "active" : ""}`}
                        onClick={() => showSession(id)}
                        title={title}
                        data-session-id={id}
                      >
                        <CropIcon crop={cropPackName ?? ""} size={17} />
                        <span className="s-title">
                          {title}
                          {hit ? <small>{hit.snippet}</small> : null}
                        </span>
                        <span className="s-time">{relTime(s.updatedAt, uiPrefs.get("timeFormat") === "absolute")}</span>
                      </button>
                      <button
                        className="session-actions"
                        aria-label="会话操作"
                        title="重命名 / 导出 / 删除"
                        data-popover-trigger
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          openMenu({ kind: "session", id, x: rect.right, y: rect.bottom + 2 });
                        }}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="side-bottom">
        <button className="ghost-add" data-flyout-trigger="workspace" onClick={() => setFlyout("workspace")}>
          <Plus size={15} strokeWidth={2} />
          新建工作区
        </button>
      </div>

      <div className="me">
        <button className="me-btn" onClick={() => openSettings("appearance")}>
          <Gear size={17} />
          <span>设置</span>
        </button>
      </div>
      {menuShown && menu
        ? (() => {
            const style = { left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 150) };
            if (menu.kind === "workspace") {
              const w = workspaces.find((x) => x.id === menu.id);
              if (!w) return null;
              return (
                <div className="ctxmenu" style={style} data-popover-root onClick={(e) => e.stopPropagation()}>
                  <button onClick={() => void deleteWorkspaceFromMenu(w)} className="danger">
                    删除工作区…
                  </button>
                </div>
              );
            }
            const s = sessions.find((x) => x.id === menu.id);
            if (!s) return null;
            return (
              <div className="ctxmenu" style={style} data-popover-root onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => {
                    closeMenu();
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
                    closeMenu();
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

