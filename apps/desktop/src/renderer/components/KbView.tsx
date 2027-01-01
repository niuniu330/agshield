/**
 * 知识库整页视图：官方资料（病虫害图鉴，左列表 + 右详情）与我的资料（本地资料目录）。
 * 右栏「知识库」标签只是概览——完整浏览与本地资料管理在这里。
 */
import React, { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { CROP_LABELS, type KbEntity } from "@agri/domain";
import { KbCropSelect, filterKbEntities } from "./KbCropSwitch";
import { Search, X } from "./icons";

const EMPTY_KB_ENTITIES: KbEntity[] = [];

type KbSourceTab = "official" | "local";
type KbKindFilter = "all" | "disease" | "insect" | "other";

const KIND_LABELS: Record<Exclude<KbKindFilter, "all">, string> = { disease: "病害", insect: "虫害", other: "其他" };

/** 鉴别要点：把「原子特征」与「负例」拆成两段，长文本更好扫读。 */
function Differentials({ text }: { text: string }): React.ReactNode {
  if (!text) return <p>资料暂缺</p>;
  const idx = text.indexOf("。负例：");
  if (idx < 0) return <p>{text}</p>;
  return (
    <>
      <p>{text.slice(0, idx + 1)}</p>
      <p>
        <b className="kb-lead">负例：</b>
        {text.slice(idx + 4)}
      </p>
    </>
  );
}

/** 实体详情（图鉴右侧）：症状 / 发生条件 / 鉴别要点 / 已知缺口 / 出处。 */
function KbEntityArticle({ entity, cropLabel }: { entity: KbEntity; cropLabel: string }): React.ReactNode {
  const eyebrow = entity.type === "other" ? `${cropLabel} · 其他` : `${cropLabel}${KIND_LABELS[entity.type]}`;
  return (
    <article className="kb-article">
      <div className="kb-eyebrow">{eyebrow}</div>
      <h2 className="kb-title">{entity.name}</h2>
      <div className="kb-alias">{entity.aliases.length > 0 ? `也叫 ${entity.aliases.join("、")}` : "暂无别名记录"}</div>

      <section className="kb-sec">
        <h3>看起来什么样</h3>
        <p>{entity.symptoms || "资料暂缺"}</p>
      </section>
      <section className="kb-sec">
        <h3>什么情况下容易发生</h3>
        <p>{entity.conditions || "资料暂缺"}</p>
      </section>
      <section className="kb-sec">
        <h3>怎么和相似的区分</h3>
        <Differentials text={entity.differentials} />
      </section>

      {entity.gaps.length > 0 ? (
        <section className="kb-gap">
          <h3>资料还缺什么</h3>
          <ul>
            {entity.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="kb-sec kb-cites">
        <h3>出处</h3>
        {entity.citations.length > 0 ? (
          <ol>
            {entity.citations.map((c) => (
              <li key={`${c.title}:${c.ref}`}>
                <div className="kb-cite-title">
                  <span>{c.title}</span>
                  {c.authority ? <span className="badge mute">{c.authority}</span> : null}
                </div>
                <div className="kb-cite-ref">{c.ref}</div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="kb-muted">暂无出处记录</p>
        )}
      </section>
    </article>
  );
}

export function KbView(): React.ReactNode {
  const view = useStore((s) => s.view);
  const archive = useStore((s) => s.archive);
  const refreshArchive = useStore((s) => s.refreshArchive);
  const kbData = useStore((s) => s.kbByCrop[s.kbCrop]);
  const entities = kbData?.entities ?? EMPTY_KB_ENTITIES;
  const kbLoaded = kbData !== undefined;
  const kbMeta = kbData?.meta ?? null;
  const kbCrop = useStore((s) => s.kbCrop);
  const refreshKb = useStore((s) => s.refreshKb);
  const showToast = useStore((s) => s.showToast);
  const [scanning, setScanning] = useState(false);
  const [sourceTab, setSourceTab] = useState<KbSourceTab>("official");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<KbKindFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const cropLabel = CROP_LABELS[kbCrop];

  useEffect(() => {
    if (view === "kb") {
      void refreshArchive();
      // 进入整页时刷新当前分区；之后切换由 selectKbCrop 负责（先展示缓存，再后台刷新），避免重复请求。
      void refreshKb(useStore.getState().kbCrop).catch(() => undefined);
    }
  }, [view, refreshArchive, refreshKb]);

  // 切换作物分区时清空搜索/类型筛选/选中项（分区数据在 store 独立缓存，选中项按当前列表回退）。
  useEffect(() => {
    setQuery("");
    setTypeFilter("all");
    setSelectedId(null);
  }, [kbCrop]);

  const kindFilters = useMemo(() => {
    const opts: Array<{ id: KbKindFilter; label: string }> = [
      { id: "all", label: "全部" },
      { id: "disease", label: "病害" },
      { id: "insect", label: "虫害" },
    ];
    if (entities.some((e) => e.type === "other")) opts.push({ id: "other", label: "其他" });
    return opts;
  }, [entities]);

  const activeKind: KbKindFilter = kindFilters.some((o) => o.id === typeFilter) ? typeFilter : "all";

  const rows = useMemo(() => {
    const base = filterKbEntities(entities, query);
    return activeKind === "all" ? base : base.filter((e) => e.type === activeKind);
  }, [entities, query, activeKind]);

  // 选中项始终落在当前可见列表里：未选、被筛选掉或换分区时回退到第一项。
  const selected = rows.find((e) => e.id === selectedId) ?? rows[0] ?? null;

  if (view !== "kb") return null;

  const scan = async (cmd: "archive.scanDir" | "archive.rescan" | "archive.addFiles"): Promise<void> => {
    setScanning(true);
    try {
      const st = useStore.getState();
      if (cmd === "archive.scanDir") await st.scanArchiveDir();
      else if (cmd === "archive.rescan") await st.rescanArchive();
      else await st.addArchiveFiles();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const removeInvalid = async (docId: string): Promise<void> => {
    try {
      await useStore.getState().removeArchiveDoc(docId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const resetFilters = (): void => {
    setQuery("");
    setTypeFilter("all");
  };

  return (
    <section className="content-view kb-view" style={{ display: "flex" }}>
      <header className="kb-head">
        <h1>知识库</h1>
        <div className="seg kb-source-tabs" role="tablist" aria-label="知识库资料来源">
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === "official"}
            className={sourceTab === "official" ? "on" : ""}
            onClick={() => setSourceTab("official")}
          >
            官方资料
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === "local"}
            className={sourceTab === "local" ? "on" : ""}
            onClick={() => setSourceTab("local")}
          >
            我的资料
          </button>
        </div>
      </header>

      {sourceTab === "official" ? (
        <div className="kb-body">
          <aside className="kb-list-col">
            <div className="kb-list-top">
              <KbCropSelect />
              <div className="s-search">
                <Search size={15} />
                <input placeholder="搜名字或土名" value={query} onChange={(e) => setQuery(e.target.value)} />
                {query ? (
                  <button type="button" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery("")}>
                    <X size={11} />
                  </button>
                ) : null}
              </div>
              <div className="kb-filters" role="tablist" aria-label="实体类型筛选">
                {kindFilters.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={activeKind === f.id}
                    className={activeKind === f.id ? "on" : ""}
                    onClick={() => setTypeFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="kb-list scroll">
              {!kbLoaded ? (
                <div className="mem-off">正在加载…</div>
              ) : entities.length === 0 ? (
                <div className="mem-off">该作物分区尚未启用</div>
              ) : rows.length === 0 ? (
                <div className="mem-off">没有匹配的实体</div>
              ) : (
                rows.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    className={`kb-item${selected?.id === e.id ? " on" : ""}`}
                    aria-current={selected?.id === e.id ? "true" : undefined}
                    onClick={() => setSelectedId(e.id)}
                  >
                    <span className="kb-item-nm">{e.name}</span>
                    <span className="kb-item-als">{e.aliases.length > 0 ? `也叫 ${e.aliases.slice(0, 4).join("、")}` : "暂无别名记录"}</span>
                  </button>
                ))
              )}
            </div>

            <div className="kb-list-foot">
              <span>
                {!kbLoaded
                  ? "正在加载…"
                  : entities.length === 0
                    ? `${cropLabel} · 尚未启用`
                    : rows.length === entities.length
                      ? `${cropLabel} · ${entities.length} 个实体`
                      : `${cropLabel} · ${rows.length} / ${entities.length} 个实体`}
              </span>
              {kbMeta ? (
                <span className="kb-foot-meta" title={`${kbMeta.banlistSource ?? ""} 采用前以现行公告为准`}>
                  名录版本 {kbMeta.banlistEffectiveFrom || "—"}
                </span>
              ) : null}
            </div>
          </aside>

          <main className="kb-detail scroll">
            {selected ? (
              <KbEntityArticle entity={selected} cropLabel={cropLabel} />
            ) : !kbLoaded ? (
              <div className="kb-empty">
                <b>正在加载…</b>
              </div>
            ) : entities.length === 0 ? (
              <div className="kb-empty">
                <b>该作物分区尚未启用</b>
                <span>该作物分区尚未启用，暂无实体可浏览；当前会话仍可通过检索使用共享分区（红线名录、权威源目录等）。</span>
              </div>
            ) : (
              <div className="kb-empty">
                <b>没有匹配的实体</b>
                <span>换个关键词，或清空筛选后再看看。</span>
                <button type="button" className="bs" onClick={resetFilters}>
                  清空筛选
                </button>
              </div>
            )}
          </main>
        </div>
      ) : (
        <div className="kb-local scroll">
          <div className="kb-local-inner">
            <h2>本地资料目录</h2>
            <p className="mv-desc">仅支持 docx、pdf、txt、md 格式。</p>
            <div className="scard">
              <div className="srow">
                <div className="slab">
                  <b>索引目录</b>
                  <span className="mono" style={{ display: "inline-block", marginTop: 4 }}>
                    {archive?.dir ?? "未设置"}
                  </span>
                </div>
                <div className="sctl">
                  <button className="bp" disabled={scanning} onClick={() => void scan("archive.scanDir")}>
                    {scanning ? "扫描中…" : archive?.dir ? "更改目录…" : "选择目录并扫描…"}
                  </button>
                  <button className="bs" disabled={scanning || !archive?.dir} onClick={() => void scan("archive.rescan")}>
                    重新扫描
                  </button>
                  <button className="bs" disabled={scanning} onClick={() => void scan("archive.addFiles")}>
                    添加文件…
                  </button>
                </div>
              </div>
              <div className="srow">
                <div className="slab">
                  <b>已索引文档</b>
                  <span>
                    {archive?.docs ?? 0} 个文档 · {archive?.chunks ?? 0} 个片段
                    {archive && archive.truncatedCount > 0 ? ` · ${archive.truncatedCount} 个超长截断` : ""}
                    {archive?.lastScanAt ? ` · 上次扫描 ${new Date(archive.lastScanAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}
                  </span>
                </div>
              </div>
              {archive && archive.docsList.length > 0
                ? archive.docsList.map((d) => (
                    <div className="srow" key={d.docId}>
                      <div className="slab">
                        <b style={{ fontSize: 12.5 }}>{d.title}</b>
                        <span className="mono" style={{ fontSize: 11, overflowWrap: "anywhere" }}>
                          {d.path}
                        </span>
                        <span>
                          {d.chunks} 个片段{d.status === "truncated" ? " · 超长已截断（仅索引前 2000 个片段）" : ""}
                        </span>
                      </div>
                      <div className="sctl">
                        <button className="bs" onClick={() => void removeInvalid(d.docId)}>
                          移除
                        </button>
                      </div>
                    </div>
                  ))
                : null}
              <div className="srow">
                <div className="slab">
                  <b>失效/失败引用</b>
                  <span>文件被移动或删除、解析失败（扫描件/损坏/编码异常）；可重新扫描或移除条目</span>
                </div>
                <div className="sctl">
                  <span className={`badge ${archive && archive.invalidCount > 0 ? "warn" : "mute"}`}>{archive?.invalidCount ?? 0} 项失效</span>
                </div>
              </div>
              {archive && archive.invalidDocs.length > 0
                ? archive.invalidDocs.map((d) => (
                    <div className="srow" key={d.docId}>
                      <div className="slab">
                        <b style={{ fontSize: 12.5 }}>{d.path}</b>
                        <span>{d.reason}</span>
                      </div>
                      <div className="sctl">
                        <button className="bs danger" onClick={() => void removeInvalid(d.docId)}>
                          移除条目
                        </button>
                      </div>
                    </div>
                  ))
                : null}
            </div>
            <p className="snote">本地文件移动或删除后需重新扫描；检索片段会随推理发送至模型端点。</p>
          </div>
        </div>
      )}
    </section>
  );
}
