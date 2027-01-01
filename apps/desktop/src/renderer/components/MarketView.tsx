/**
 * Skill 市场整页视图：顶部标题与搜索，卡片网格按「官方内置 / 可导入」分组，点击进入包详情。
 * 安装统一走 设置 → 作物技能包（本地导入）。
 */
import React, { useMemo, useState } from "react";
import { useStore } from "../store";
import { CropIcon, Search, X } from "./icons";

type MarketFilter = "official" | "third";

export function MarketView(): React.ReactNode {
  const market = useStore((s) => s.market);
  const packs = useStore((s) => s.packs);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const openSettings = useStore((s) => s.openSettings);
  const showToast = useStore((s) => s.showToast);
  const installPackFromDir = useStore((s) => s.installPackFromDir);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MarketFilter>("official");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const installed = useMemo(() => new Set(packs.map((p) => p.id)), [packs]);
  const officialRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return market;
    return market.filter((p) => (p.name + (p.brief ?? "") + p.crop).toLowerCase().includes(q));
  }, [market, query]);
  const detail = detailId ? market.find((p) => p.id === detailId) : null;

  const importThirdParty = async (): Promise<void> => {
    setImporting(true);
    try {
      const r = await installPackFromDir();
      if (r.ok) showToast(`已导入「${r.pack?.name ?? "技能包"}」`);
      else if (r.message !== "已取消") showToast(r.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  if (view !== "market") return null;

  return (
    <section className="content-view market-view" style={{ display: "block" }}>
      <div className="market-inner">
        <div className="market-head">
          <div className="market-title">
            <h1>Skill 市场</h1>
            <span className="market-total">{market.length} 个技能包</span>
          </div>
        </div>

        {detail ? (
          <div className="market-detail">
            <div className="market-detail-bar">
              <button type="button" className="bs" onClick={() => setDetailId(null)}>
                返回列表
              </button>
            </div>
            <div className="market-hero">
              <div className="market-hero-top">
                <span className="market-ic lg">
                  <CropIcon crop={detail.crop} size={24} />
                </span>
                <div className="market-hero-title">
                  <h1>{detail.name}技能包</h1>
                  <div className="market-chips">
                    <span className="market-chip accent">
                      {detail.builtin ? "官方内置" : detail.official ? "官方" : "社区"}
                    </span>
                    <span className="market-chip">v{detail.version}</span>
                  </div>
                </div>
                <div className="market-hero-act">
                  {detail.builtin ? (
                    <span className="badge">已内置</span>
                  ) : installed.has(detail.id) ? (
                    <span className="badge">已导入</span>
                  ) : (
                    <button
                      type="button"
                      className="bp"
                      onClick={() => {
                        setView("chat");
                        openSettings("packs");
                      }}
                    >
                      去导入
                    </button>
                  )}
                </div>
              </div>
              <p className="market-hero-desc">{detail.intro ?? detail.description}</p>
              <div className="market-hero-meta">
                <span className="market-tag">官方知识库 · {detail.section ?? "待接入分区"}</span>
                <span className="market-tag">覆盖 {detail.entitiesCount ?? "—"} 个实体</span>
              </div>
            </div>

            <h2>包内容</h2>
            <div className="scard">
              <div className="srow">
                <div className="slab">
                  <b>诊断方法论</b>
                  <span>skills/{detail.id}-diagnosis/SKILL.md</span>
                </div>
              </div>
              <div className="srow">
                <div className="slab">
                  <b>知识库分区指针</b>
                  <span>官方知识库 · {detail.section ?? "待接入"}</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="market-bar">
              <div className="market-seg" role="tablist" aria-label="技能包来源">
                {(
                  [
                    ["official", "官方", market.length],
                    ["third", "第三方", 0],
                  ] as Array<[MarketFilter, string, number]>
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={filter === id}
                    className={filter === id ? "on" : ""}
                    onClick={() => setFilter(id)}
                  >
                    {label}
                    <span className="market-seg-n">{count}</span>
                  </button>
                ))}
              </div>
              {filter === "official" ? (
                <div className="market-search">
                  <Search size={16} />
                  <input placeholder="搜索作物或病害" value={query} onChange={(e) => setQuery(e.target.value)} />
                  {query ? (
                    <button type="button" className="market-clear" aria-label="清空搜索" onClick={() => setQuery("")}>
                      <X size={11} />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {filter === "official" ? (
              officialRows.length === 0 ? (
                <div className="market-empty">没有匹配的技能包</div>
              ) : (
                <section className="market-group">
                  <div className="market-group-head">
                    <h2>官方技能包</h2>
                    <span className="market-group-n">{officialRows.length}</span>
                  </div>
                  <div className="market-grid">
                    {officialRows.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="market-card"
                        onClick={() => setDetailId(p.id)}
                      >
                        <div className="market-card-top">
                          <span className="market-ic">
                            <CropIcon crop={p.crop} size={20} />
                          </span>
                          <span className="market-name">
                            <b>{p.name}</b>
                            <small>v{p.version}</small>
                          </span>
                          <span className={`market-state ${p.builtin || installed.has(p.id) ? "on" : ""}`}>
                            {p.builtin ? "已内置" : installed.has(p.id) ? "已导入" : "未导入"}
                          </span>
                        </div>
                        <p className="market-brief">{p.brief ?? p.description}</p>
                      </button>
                    ))}
                  </div>
                </section>
              )
            ) : (
              <div className="market-third">
                <div className="market-third-empty">
                  <b>暂无第三方技能包</b>
                  <span>选择本地技能包目录（含 pack.json），系统校验格式后即可导入使用。</span>
                </div>
                <button type="button" className="bp" disabled={importing} onClick={() => void importThirdParty()}>
                  {importing ? "导入中…" : "导入技能包"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
