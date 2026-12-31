/**
 * 知识库整页视图（详细配置页）：知识来源 + 本地资料目录（原地索引/重扫描/失效自愈）。
 * 右栏「知识库」标签只是概览——详细配置在这里（原型 1:1）。
 */
import React, { useEffect, useState } from "react";
import { useStore } from "../store";
import { CROP_LABELS, type KbEntity } from "@agri/domain";
import { KbCropSwitcher, KbEntityList } from "./KbCropSwitch";

const EMPTY_KB_ENTITIES: KbEntity[] = [];

export function KbView(): React.ReactNode {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const archive = useStore((s) => s.archive);
  const refreshArchive = useStore((s) => s.refreshArchive);
  const kbData = useStore((s) => s.kbByCrop[s.kbCrop]);
  const entities = kbData?.entities ?? EMPTY_KB_ENTITIES;
  const kbMeta = kbData?.meta ?? null;
  const kbCrop = useStore((s) => s.kbCrop);
  const refreshKb = useStore((s) => s.refreshKb);
  const showToast = useStore((s) => s.showToast);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<string>("");
  const [query, setQuery] = useState("");
  const cropLabel = CROP_LABELS[kbCrop];

  useEffect(() => {
    if (view === "kb") {
      void refreshArchive();
      // 进入整页时刷新当前分区；之后切换由 selectKbCrop 负责（先展示缓存，再后台刷新），避免重复请求。
      void refreshKb(useStore.getState().kbCrop).catch(() => undefined);
    }
  }, [view, refreshArchive, refreshKb]);

  if (view !== "kb") return null;

  const scan = async (cmd: "archive.scanDir" | "archive.rescan" | "archive.addFiles"): Promise<void> => {
    setScanning(true);
    try {
      const st = useStore.getState();
      const r = cmd === "archive.scanDir" ? await st.scanArchiveDir() : cmd === "archive.rescan" ? await st.rescanArchive() : await st.addArchiveFiles();
      setScanResult(`新增 ${r.added} · 失败 ${r.failed} · 跳过 ${r.skipped}${r.messages.length > 0 ? `\n${r.messages.join("\n")}` : ""}`);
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

  return (
    <section className="content-view kb-view" style={{ display: "block" }}>
      <div className="mv-inner">
        <div className="mv-head">
          <h1>知识库</h1>
          <div className="pk-act">
            <button
              className="bs"
              onClick={() => {
                setView("chat");
              }}
            >
              打开右栏概览
            </button>
          </div>
        </div>
        <p className="mv-desc">诊断检索的来源与本地资料管理在这里详细配置；右栏「知识库」标签只是实体的快速浏览（看个大概）。</p>

        <h2>知识来源</h2>
        <p className="mv-desc" style={{ margin: "0 0 10px" }}>
          诊断检索按 skill 声明的范围选库，结果标注出处（官方知识库 / 本地知识库）。
        </p>
        <div className="scard">
          <div className="srow">
            <div className="slab">
              <b>官方知识库</b>
              <span>
                我们的权威资料（共享分区：红线（禁限用名录 + 法律禁止性条款）+ 权威源目录 + 药名归一化 + 机理分组；作物分区：
                {cropLabel} {entities.length > 0 ? `${entities.length} 个实体` : "尚未启用"}，即作物最小诊断框架，含 L0 入口词表、L1 非病害排除层与分作物标准）。本质是云端服务，v1 为本地替身，同名同接口。
              </span>
              <span style={{ marginTop: 4 }}>
                禁限用名录数据版本：{kbMeta?.banlistEffectiveFrom || "—"}
                {kbMeta?.banlistSource ? `（${kbMeta.banlistSource}）` : ""}，采用前以现行公告为准。
              </span>
            </div>
            <div className="sctl">
              <span className="badge">已就绪</span>
            </div>
          </div>
          <div className="srow">
            <div className="slab">
              <b>本地知识库</b>
              <span>你自己的资料。扫描你指定目录中的文档，原地索引、不复制文件、不上传。</span>
            </div>
            <div className="sctl">
              <span className="badge">{archive && archive.docs > 0 ? "已启用" : "未索引"}</span>
            </div>
          </div>
        </div>

        <h2>官方作物分区</h2>
        <p className="mv-desc" style={{ margin: "0 0 10px" }}>
          按作物分区浏览官方实体卡：症状、发生条件、鉴别要点、已知缺口与出处。未启用的分区不显示任何伪造内容。
        </p>
        <div className="scard">
          <div className="srow">
            <div className="slab">
              <KbCropSwitcher />
              <b style={{ marginTop: 8 }}>{cropLabel}病虫害实体</b>
              <span>
                {entities.length > 0
                  ? `${entities.length} 个实体（${entities.filter((e) => e.type === "disease").length} 病害 + ${entities.filter((e) => e.type === "insect").length} 虫害）`
                  : "该作物分区尚未启用"}
              </span>
            </div>
            <div className="sctl">
              <div className="s-search" style={{ width: 220 }}>
                <input placeholder="搜索病虫害或别名" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
            </div>
          </div>
        </div>
        <KbEntityList entities={entities} query={query} emptyText="该作物分区尚未启用" />

        <h2 style={{ marginTop: 18 }}>本地资料目录</h2>
        <p className="mv-desc" style={{ margin: "0 0 10px" }}>
          支持中文 .docx、带文字层的中文 PDF、.txt、.md；旧版 .doc 不支持（请另存为 .docx）；扫描件（无文字层）将被拒收并说明原因。
        </p>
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
        {scanResult ? <pre className="mono" style={{ whiteSpace: "pre-wrap", maxWidth: "none", marginBottom: 20 }}>{scanResult}</pre> : null}

        <p className="snote">本地文件移动或删除后需重新扫描；检索片段会随推理发送至模型端点。</p>
      </div>
    </section>
  );
}
