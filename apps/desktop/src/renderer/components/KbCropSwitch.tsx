/**
 * 官方知识库多作物分区的共享 UI（右栏知识库标签与知识库整页共用）。
 * 只呈现后端返回的真实实体：未启用的作物分区显式提示，不伪造实体，也不硬编码实体数。
 */
import React, { useState } from "react";
import { KB_CROPS, type KbEntity } from "@agri/domain";
import { KB_CROP_LABELS, useStore } from "../store";

/** 三作物分区切换器：切换只改当前查看的分区，各分区数据在 store 里独立缓存。 */
export function KbCropSwitcher(): React.ReactNode {
  const kbCrop = useStore((s) => s.kbCrop);
  const selectKbCrop = useStore((s) => s.selectKbCrop);
  const kbByCrop = useStore((s) => s.kbByCrop);
  return (
    <div className="kb-crops" role="tablist" aria-label="官方知识库作物分区">
      {KB_CROPS.map((crop) => {
        const count = kbByCrop[crop]?.entities.length;
        const active = crop === kbCrop;
        return (
          <button
            key={crop}
            type="button"
            role="tab"
            aria-selected={active}
            className={`kb-crop${active ? " on" : ""}`}
            onClick={() => void selectKbCrop(crop)}
          >
            {KB_CROP_LABELS[crop]}
            {count !== undefined ? <span className="cnt">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** 实体卡详情：症状 / 发生条件 / 鉴别要点 / 已知缺口 / 出处（不显示防治要点）。 */
export function KbEntityDetail({ entity }: { entity: KbEntity }): React.ReactNode {
  return (
    <div className="kbdetail">
      <dl>
        <dt>症状</dt>
        <dd>{entity.symptoms || "—"}</dd>
        <dt>发生条件</dt>
        <dd>{entity.conditions || "—"}</dd>
        <dt>鉴别要点</dt>
        <dd>{entity.differentials || "—"}</dd>
        {entity.gaps.length > 0 ? (
          <>
            <dt>已知缺口</dt>
            <dd>{entity.gaps.join("；")}</dd>
          </>
        ) : null}
        <dt>出处</dt>
        <dd>
          {entity.citations.length > 0
            ? entity.citations.map((c, i) => (
                <div key={i} className="kbsrc">
                  {c.title}（{c.ref}）
                </div>
              ))
            : "—"}
        </dd>
      </dl>
    </div>
  );
}

/** 按名称/别名过滤实体（纯函数，供各视图共用）。 */
export function filterKbEntities(entities: KbEntity[], query: string): KbEntity[] {
  const q = query.trim().toLowerCase();
  if (!q) return entities;
  return entities.filter((e) => (e.name + e.aliases.join()).toLowerCase().includes(q));
}

/** 实体清单 + 点开详情：空态区分「未启用分区」与「无匹配」。 */
export function KbEntityList({ entities, query, emptyText }: { entities: KbEntity[]; query: string; emptyText: string }): React.ReactNode {
  const [selected, setSelected] = useState<string | null>(null);
  const rows = filterKbEntities(entities, query);
  if (entities.length === 0) {
    return <div className="mem-off">{emptyText}</div>;
  }
  return (
    <div>
      {rows.map((e) => {
        const open = selected === e.id;
        return (
          <React.Fragment key={e.id}>
            <div className={`kbrow${open ? " on" : ""}`} onClick={() => setSelected(open ? null : e.id)}>
              <span className="nm">{e.name}</span>
              <span className={`tag ${e.type === "insect" ? "tw" : ""}`}>
                {e.type === "insect" ? "虫害" : e.type === "disease" ? "病害" : "其他"}
              </span>
              <span className="als">
                {e.aliases.slice(0, 4).map((a) => (
                  <span key={a} className="ali">
                    {a}
                  </span>
                ))}
              </span>
            </div>
            {open ? <KbEntityDetail entity={e} /> : null}
          </React.Fragment>
        );
      })}
      {rows.length === 0 && <div className="mem-off">没有匹配的实体</div>}
    </div>
  );
}
