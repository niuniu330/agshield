/**
 * 官方知识库多作物分区的共享 UI（右栏知识库标签与知识库整页共用）。
 * 只呈现后端返回的真实实体：未启用的作物分区显式提示，不伪造实体，也不硬编码实体数。
 */
import React, { useEffect, useRef, useState } from "react";
import { CROP_LABELS, KB_CROPS, type KbEntity } from "@agri/domain";
import { useStore } from "../store";
import { EntityCard, entityKindLabel, filterKbEntities } from "../kb/entity-card";
import { Check, ChevD, CropIcon } from "./icons";

/**
 * 作物分区下拉选择器：按 KB_CROPS 动态列出全部作物（后续新增作物包无需改布局），
 * 切换只改当前查看的分区，各分区数据在 store 里独立缓存。
 */
export function KbCropSelect(): React.ReactNode {
  const kbCrop = useStore((s) => s.kbCrop);
  const selectKbCrop = useStore((s) => s.selectKbCrop);
  const kbByCrop = useStore((s) => s.kbByCrop);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const currentCount = kbByCrop[kbCrop]?.entities.length;
  return (
    <div className={`kb-crop-select${open ? " open" : ""}`} ref={ref}>
      <button
        type="button"
        className="kb-crop-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="选择作物分区"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="kb-crop-ic">
          <CropIcon crop={CROP_LABELS[kbCrop]} size={16} />
        </span>
        <span className="kb-crop-name">{CROP_LABELS[kbCrop]}</span>
        {currentCount !== undefined ? <span className="kb-crop-cnt">{currentCount} 个实体</span> : null}
        <span className="chev">
          <ChevD size={12} />
        </span>
      </button>
      {open ? (
        <div className="kb-crop-menu" role="listbox" aria-label="作物分区">
          {KB_CROPS.map((crop) => {
            const count = kbByCrop[crop]?.entities.length;
            const active = crop === kbCrop;
            return (
              <button
                key={crop}
                type="button"
                role="option"
                aria-selected={active}
                className={`kb-crop-opt${active ? " on" : ""}`}
                onClick={() => {
                  setOpen(false);
                  void selectKbCrop(crop);
                }}
              >
                <span className="kb-crop-ic">
                  <CropIcon crop={CROP_LABELS[crop]} size={15} />
                </span>
                <span className="nm">{CROP_LABELS[crop]}</span>
                {count !== undefined ? <span className="cnt">{count}</span> : null}
                {active ? (
                  <span className="chk">
                    <Check size={13} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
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
              <span className={`tag ${e.type === "insect" ? "tw" : ""}`}>{entityKindLabel(e.type)}</span>
              <span className="als">
                {e.aliases.slice(0, 4).map((a) => (
                  <span key={a} className="ali">
                    {a}
                  </span>
                ))}
              </span>
            </div>
            {open ? <EntityCard entity={e} density="compact" /> : null}
          </React.Fragment>
        );
      })}
      {rows.length === 0 && <div className="mem-off">没有匹配的实体</div>}
    </div>
  );
}
