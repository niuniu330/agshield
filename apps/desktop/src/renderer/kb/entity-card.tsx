/**
 * 官方知识库实体卡呈现 module：实体类型标签、清单过滤与两种密度的实体卡（full / compact）。
 * 整页图鉴与右栏知识库共用同一份字段结构、出处格式与标签，不再各写一套。
 */
import type { ReactNode } from "react";
import type { KbEntity } from "@agri/domain";

export type EntityType = KbEntity["type"];

const KIND_LABELS: Record<EntityType, string> = { disease: "病害", insect: "虫害", other: "其他" };

/** 实体类型标签（病害 / 虫害 / 其他）唯一归属。 */
export function entityKindLabel(type: EntityType): string {
  return KIND_LABELS[type];
}

/** 按名称/别名过滤实体（整页与右栏共用）。 */
export function filterKbEntities(entities: KbEntity[], query: string): KbEntity[] {
  const q = query.trim().toLowerCase();
  if (!q) return entities;
  return entities.filter((e) => (e.name + e.aliases.join()).toLowerCase().includes(q));
}

/** 鉴别要点：把「原子特征」与「负例」拆成两段，长文本更好扫读。 */
function Differentials({ text }: { text: string }): ReactNode {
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

function CitationList({ entity, compact }: { entity: KbEntity; compact: boolean }): ReactNode {
  if (entity.citations.length === 0) return <p className="kb-muted">{compact ? "—" : "暂无出处记录"}</p>;
  return (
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
  );
}

export interface EntityCardProps {
  entity: KbEntity;
  /** full = 整页图鉴文章；compact = 列表内联详情（右栏）。 */
  density: "full" | "compact";
  /** 作物展示名（只有 full 用作出处眉标）。 */
  cropLabel?: string;
}

/**
 * 实体卡唯一呈现：
 * - full：谷穗/虫害眉标 + 标题 + 别名 + 症状 / 发生条件 / 鉴别要点 / 缺口 / 出处；
 * - compact：定义列表（症状 / 发生条件 / 鉴别要点 / 缺口 / 出处）。
 * 两种密度共享同一批字段与出处格式（含 authority 徽标）。
 */
export function EntityCard({ entity, density, cropLabel }: EntityCardProps): ReactNode {
  if (density === "compact") {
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
            ? entity.citations.map((c) => (
                <div key={`${c.title}:${c.ref}`} className="kbsrc">
                  {c.title}（{c.ref}）{c.authority ? ` · ${c.authority}` : ""}
                </div>
              ))
              : "—"}
          </dd>
        </dl>
      </div>
    );
  }

  const crop = cropLabel ?? "";
  const eyebrow = entity.type === "other" ? `${crop} · 其他` : `${crop}${entityKindLabel(entity.type)}`;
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
        <CitationList entity={entity} compact={false} />
      </section>
    </article>
  );
}
