/**
 * Skill 市场整页视图（票 16：静态清单浏览，安装统一走设置 → 作物技能包）。
 * 左栏原样保留，视图占用内容区（照 zcode 插件市场布局）。
 */
import React, { useMemo, useState } from "react";
import { useStore } from "../store";
import type { MarketEntry } from "@agri/domain";
import { CropIcon, Search } from "./icons";
import { WindowControls } from "./WindowControls";

export function MarketView(): React.ReactNode {
  const market = useStore((s) => s.market);
  const packs = useStore((s) => s.packs);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const openSettings = useStore((s) => s.openSettings);
  const [query, setQuery] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);

  const installed = useMemo(() => new Set(packs.map((p) => p.id)), [packs]);
  const rows = market.filter((p) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (p.name + (p.brief ?? "") + p.crop).toLowerCase().includes(q);
  });
  const detail = detailId ? market.find((p) => p.id === detailId) : null;

  if (view !== "market") return null;

  return (
    <section className="content-view market-view" style={{ display: "block" }}>
      <div className="mv-inner">
        <div className="mv-head">
          <h1>Skill 市场</h1>
          <div className="mv-search">
            <Search size={14} />
            <input placeholder="搜索作物或病害" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="mv-wc">
            <WindowControls />
          </div>
        </div>
        <p className="mv-desc">
          浏览官方技能包并查看介绍与内容。市场不承担安装：统一在 设置 → 作物技能包 中以本地导入完成（选中文件 → 校验格式 → 进入已安装列表）。第三方包不在市场列出，同样走本地导入。
        </p>

        {detail ? (
          <div>
            <button className="bs" onClick={() => setDetailId(null)}>
              ← 返回列表
            </button>
            <div className="pk-head" style={{ marginTop: 12 }}>
              <span className="mic">
                <CropIcon crop={detail.crop} size={20} />
              </span>
              <div>
                <h1>{detail.name}技能包</h1>
                <div className="sub">
                  v{detail.version} · {detail.official ? "官方" : "社区"} · 许可 {detail.license}
                </div>
              </div>
              <div className="pk-act">
                {detail.builtin ? (
                  <span className="badge">已内置</span>
                ) : installed.has(detail.id) ? (
                  <span className="badge">已安装</span>
                ) : (
                  <button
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
              <div className="mv-wc">
                <WindowControls />
              </div>
            </div>
            <div className="pk-meta">
              <span className="tag">官方知识库 · {detail.section ?? "待接入分区"}</span>
              <span className="tag">覆盖 {detail.entitiesCount ?? "—"} 个实体</span>
              {detail.detectorMeta ? (
                <span className="tag">
                  检测器 {detail.detectorMeta.id} · {detail.detectorMeta.input}
                </span>
              ) : null}
            </div>
            <p className="sdesc" style={{ marginTop: 12 }}>
              {detail.intro ?? detail.description}
            </p>
            <h2>包内容</h2>
            <div className="scard">
              <div className="srow">
                <div className="slab">
                  <b>诊断方法论</b>
                  <span>skills/{detail.id}-diagnosis/SKILL.md — Agent 按需读取：问诊要点、症状鉴别、用药与农艺开方顺序。启动只注入名称与简介，命中才载入全文。</span>
                </div>
              </div>
              <div className="srow">
                <div className="slab">
                  <b>推荐检测器</b>
                  <span>
                    detector.json — {detail.detectorMeta ? `${detail.detectorMeta.id}（${detail.detectorMeta.use}），输入 ${detail.detectorMeta.input}，约 ${detail.detectorMeta.size}` : "随包登记"}；class_id → 实体映射随包登记，照片上传瞬间自动匹配。
                  </span>
                </div>
              </div>
              <div className="srow">
                <div className="slab">
                  <b>知识库分区指针</b>
                  <span>knowledgePointer → 官方知识库 · {detail.section ?? "待接入分区"}。包不携带知识：检索按分区取官方库数据并标注出处，卸载包不影响库内容。</span>
                </div>
              </div>
            </div>
            <h2>版本</h2>
            <div className="scard">
              {(detail.changelog ?? [[`v${detail.version}`, detail.description]]).map(([v, text]) => (
                <div className="srow" key={v}>
                  <div className="slab">
                    <b>{v}</b>
                    <span>{text}</span>
                  </div>
                </div>
              ))}
            </div>
            <p className="snote">
              {detail.builtin ? "随应用内置，无需导入；升级随应用版本走。" : "本页只做浏览与介绍；安装统一在 设置 → 作物技能包 中以本地导入完成（选中文件 → 校验格式）。"} 市场为静态清单（票 16）。
            </p>
          </div>
        ) : (
          <div className="mgrid">
            {rows.map((p) => (
              <div key={p.id} className="mcard" onClick={() => setDetailId(p.id)}>
                <div className="mtop">
                  <span className="mic">
                    <CropIcon crop={p.crop} />
                  </span>
                  <span className="mnm">
                    <b>{p.name}</b>
                    <small>
                      v{p.version} · {p.builtin ? "官方内置" : p.official ? "官方" : "社区"}
                    </small>
                  </span>
                </div>
                <div className="mdesc">{p.brief ?? p.description}</div>
                <div className="mfoot">
                  <span className="tag">官方知识库 · {p.section ?? "待接入分区"}</span>
                  <span className={`mcov ${p.builtin || installed.has(p.id) ? "on" : ""}`}>{p.builtin ? "已内置" : installed.has(p.id) ? "已安装" : "未安装"}</span>
                </div>
              </div>
            ))}
            {rows.length === 0 && <div className="newtab-h">没有匹配的技能包</div>}
          </div>
        )}
      </div>
    </section>
  );
}
