/**
 * Skill 市场整页视图：与知识库「官方资料」一致的左列表 + 右详情双栏布局。
 * 左栏：搜索 + 列表；右栏：包详情。安装统一走 设置 → 作物技能包（本地导入）。
 */
import React, { useMemo, useState } from "react";
import { useStore } from "../store";
import { CropIcon, Search, X } from "./icons";

export function MarketView(): React.ReactNode {
  const market = useStore((s) => s.market);
  const packs = useStore((s) => s.packs);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const openSettings = useStore((s) => s.openSettings);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const installed = useMemo(() => new Set(packs.map((p) => p.id)), [packs]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return market;
    return market.filter((p) => (p.name + (p.brief ?? "") + p.crop).toLowerCase().includes(q));
  }, [market, query]);

  const selected = rows.find((p) => p.id === selectedId) ?? rows[0] ?? null;

  if (view !== "market") return null;

  return (
    <section className="content-view kb-view" style={{ display: "flex" }}>
      <header className="kb-head">
        <h1>Skill 市场</h1>
      </header>

      <div className="kb-body">
        <aside className="kb-list-col">
          <div className="kb-list-top">
            <div className="s-search">
              <Search size={15} />
              <input placeholder="搜索作物或病害" value={query} onChange={(e) => setQuery(e.target.value)} />
              {query ? (
                <button type="button" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery("")}>
                  <X size={11} />
                </button>
              ) : null}
            </div>
          </div>

          <div className="kb-list scroll">
            {rows.length === 0 ? (
              <div className="mem-off">没有匹配的技能包</div>
            ) : (
              rows.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`kb-item${selected?.id === p.id ? " on" : ""}`}
                  aria-current={selected?.id === p.id ? "true" : undefined}
                  onClick={() => setSelectedId(p.id)}
                >
                  <span className="kb-item-nm">
                    {p.name}
                    <span className="badge mute" style={{ marginLeft: 6 }}>
                      {p.builtin ? "已内置" : installed.has(p.id) ? "已导入" : "未导入"}
                    </span>
                  </span>
                  <span className="kb-item-als">{p.section ?? `v${p.version}`}</span>
                </button>
              ))
            )}
          </div>

          <div className="kb-list-foot">
            <span>{rows.length} 个技能包</span>
          </div>
        </aside>

        <main className="kb-detail scroll">
          {selected ? (
            <article className="kb-article">
              <div className="kb-eyebrow">
                {selected.official ? "官方" : "社区"} · v{selected.version} · {selected.section ?? "待接入分区"}
              </div>
              <h2 className="kb-title">{selected.name}技能包</h2>
              <div className="kb-alias">
                覆盖 {selected.entitiesCount ?? "—"} 个实体 · 许可 {selected.license}
              </div>

              <section className="kb-sec">
                <h3>简介</h3>
                <p>{selected.intro || selected.brief || selected.description}</p>
              </section>

              <section className="kb-sec">
                <h3>包内容</h3>
                <div className="scard">
                  <div className="srow">
                    <div className="slab">
                      <b>诊断方法论</b>
                      <span>skills/{selected.id}-diagnosis/SKILL.md · 按需读取</span>
                    </div>
                  </div>
                  <div className="srow">
                    <div className="slab">
                      <b>知识库分区指针</b>
                      <span>官方知识库 · {selected.section ?? "待接入"}</span>
                    </div>
                  </div>
                </div>
              </section>

              <section className="kb-sec">
                <h3>版本</h3>
                <div className="scard">
                  {(selected.changelog ?? [[`v${selected.version}`, selected.description]]).map(([v, text]) => (
                    <div className="srow" key={v}>
                      <div className="slab">
                        <b>{v}</b>
                        <span>{text}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="kb-sec">
                {selected.builtin ? (
                  <span className="badge">随应用内置</span>
                ) : installed.has(selected.id) ? (
                  <span className="badge">已导入</span>
                ) : (
                  <button
                    className="bp"
                    onClick={() => {
                      setView("chat");
                      openSettings("packs");
                    }}
                  >
                    去 设置 → 作物技能包 导入
                  </button>
                )}
              </section>
            </article>
          ) : (
            <div className="kb-empty">
              <b>没有匹配的技能包</b>
              <span>换个关键词后再看看。</span>
            </div>
          )}
        </main>
      </div>
    </section>
  );
}
