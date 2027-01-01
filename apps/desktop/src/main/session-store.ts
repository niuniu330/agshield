/**
 * 会话存储（C2）：会话记录、会话行、记忆读取、open/resume/delete 转换的唯一 SQL 归属。
 * AgentHost 只做子进程 I/O 与协议；handlers 只做命令路由；测试用生产 openDb 打这个 interface。
 */
import {
  PROVINCES,
  conversationRowSchema,
  sessionSummarySchema,
  type ConversationRow,
  type DiagnosisRecentItem,
  type MemoryItem,
  type RowDelta,
  type InstalledPack,
  type SessionMatch,
  type SessionSummary,
  type Workspace,
} from "@agri/domain";
import type { Db } from "./db.js";
import { isSafeId, newId } from "./db.js";
import type { PackStore } from "./packs.js";

export interface SessionContext {
  workspaceId: string | null;
  crop: string;
  model: string;
}

export interface SessionStoreDeps {
  db: Db;
  packs: Pick<PackStore, "byId">;
}

export interface SessionStore {
  list(): SessionSummary[];
  search(query: string): SessionMatch[];
  /** 创建会话；modelSnapshot 由调用方按当时设置给出（存储不读设置）。 */
  create(p: { workspaceId: string | null; cropPackId: string; modelSnapshot: unknown }): SessionSummary;
  meta(id: string): SessionSummary;
  rows(id: string): ConversationRow[];
  sessionCount(): number;
  /** 存储事实：会话归属的工作区与作物技能包（会话不存在返回 null）。 */
  sessionRecord(id: string): { workspaceId: string | null; cropPack: InstalledPack | null } | null;
  /** 工作区行（不存在返回 null）。 */
  workspaceGet(id: string): { id: string; name: string; province: string; address?: string } | null;
  /** 注入集事实：工作区 × 作物的记忆摘要（ADR-0021）；排除当前会话自己保存的记忆（本会话不回灌）。 */
  memoryBriefs(workspaceId: string, crop: string, excludeSessionId?: string): Array<{ id: string; title: string; brief: string; createdAt: number }>;
  /** 最近一次用量和实际上下文窗口，旧数据回退到创建时的快照。 */
  lastUsage(sessionId: string): { promptTokens: number; contextWindow: number | null } | null;
  /** 工作区（ADR-0020：不可变，只有创建与删除）。 */
  workspaceList(): Workspace[];
  workspaceCreate(p: { name: string; province: string; address?: string }): Workspace;
  workspaceDeletePreview(id: string): { sessions: number; memories: number };
  workspaceExists(id: string): boolean;
  /** 长期记忆（ADR-0021：宿主介导写入；默认区不保存）。 */
  memoryList(workspaceId: string | null): MemoryItem[];
  memoryCreate(p: { workspaceId: string | null; crop: string; title: string; brief: string; body: unknown; sourceSessionId?: string; rowId?: number }): MemoryItem;
  /** 就地更新标题/简述/正文，保留 id、创建时间、归属与来源（ADR-0021：可删可编辑）。 */
  memoryUpdate(p: { id: string; title: string; brief: string; body: unknown }): MemoryItem;
  memoryDelete(id: string): void;
  /** 清空某工作区的全部记忆（ADR-0021 记忆管理页）。 */
  memoryClearWorkspace(workspaceId: string): void;
  /** 持久化确认卡状态（rowId 为会话行号；memory.create 带 rowId 时自动记 saved）。 */
  memoryCardSet(sessionId: string, rowId: number, state: "saved" | "dismissed", memoryId?: string): void;
  memoryCards(sessionId: string): Record<string, "saved" | "dismissed">;
  rename(id: string, title: string): void;
  autoTitle(id: string, text: string): void;
  delete(id: string): void;
  workspaceSessionIds(workspaceId: string): string[];
  deleteWorkspace(workspaceId: string): void;
  /** 会话所属工作区（默认区为 null；设备 MCP 按它解析，票 43）。 */
  workspaceIdOf(sessionId: string): string | null;
  persistRows(sessionId: string, deltas: RowDelta[], replaceFromTurn?: string): void;
  /** 删除指定回合及之后的所有行（重新生成用；按 row_id 顺序截断，后续回合一并丢弃）。 */
  truncateFromTurn(sessionId: string, turnId: string): void;
  persistUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number; modelId?: string; contextWindow?: number }): void;
  setStatus(sessionId: string, status: "idle" | "streaming" | "error"): void;
  getStatus(sessionId: string): "idle" | "streaming" | "error";
  sessionContext(sessionId: string): SessionContext | undefined;
  markInterrupted(sessionId: string): ConversationRow[];
  recallMemory(sessionId: string, memoryId: string): { title: string; brief: string; body: unknown; createdAt: number } | null;
  recentDiagnoses(limit?: number, workspaceId?: string | null): DiagnosisRecentItem[];
}

type SessionRow = {
  id: string;
  title: string;
  workspace_id: string | null;
  crop_pack_id: string;
  created_at: number;
  updated_at: number;
  workspace_name: string | null;
};

type MemoryRow = {
  id: string;
  workspace_id: string | null;
  crop: string;
  title: string;
  brief: string;
  body: string;
  created_at: number;
  source_session_id: string | null;
};

/** 从会话创建时的 model_snapshot 取模型名（快照损坏/为空返回空串）。 */
function modelFromSnapshot(raw: string | null): string {
  if (!raw) return "";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "model" in parsed && typeof parsed.model === "string") return parsed.model;
  } catch {
    /* 快照损坏按空模型 */
  }
  return "";
}

function toMemoryItem(r: MemoryRow): MemoryItem {
  let body: unknown = {};
  try {
    body = JSON.parse(r.body) as unknown;
  } catch {
    /* 坏 body 按空对象返回 */
  }
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    crop: r.crop,
    createdAt: r.created_at,
    title: r.title,
    brief: r.brief,
    body: body as MemoryItem["body"],
    sourceSessionId: r.source_session_id ?? undefined,
  };
}

function inTx<T>(db: Db, fn: () => T): T {
  db.raw.exec("BEGIN");
  try {
    const out = fn();
    db.raw.exec("COMMIT");
    return out;
  } catch (err) {
    db.raw.exec("ROLLBACK");
    throw err;
  }
}

export function createSessionStore(deps: SessionStoreDeps): SessionStore {
  const { db, packs } = deps;

  const rows = (id: string): ConversationRow[] => {
    const result = db.raw.prepare("SELECT payload FROM session_row WHERE session_id = ? ORDER BY row_id ASC").all(id) as Array<{ payload: string }>;
    const out: ConversationRow[] = [];
    for (const r of result) {
      try {
        const parsed = conversationRowSchema.safeParse(JSON.parse(r.payload));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // 坏行 / 已移除的行类型（如旧版 consultation）跳过，不让整个会话打不开
      }
    }
    return out;
  };

  const sessionContext = (sessionId: string): SessionContext | undefined => {
    const row = db.raw.prepare("SELECT crop_pack_id, workspace_id, model_snapshot FROM session WHERE id = ?").get(sessionId) as
      | { crop_pack_id: string; workspace_id: string | null; model_snapshot: string | null }
      | undefined;
    if (!row) return undefined;
    const pack = packs.byId(row.crop_pack_id);
    return {
      workspaceId: row.workspace_id,
      crop: pack?.crop ?? "",
      model: modelFromSnapshot(row.model_snapshot),
    };
  };

  const toSummary = (r: SessionRow): SessionSummary =>
    sessionSummarySchema.parse({
      id: r.id,
      title: r.title,
      workspaceId: r.workspace_id,
      workspaceName: r.workspace_name,
      cropPackId: r.crop_pack_id,
      cropPackName: packs.byId(r.crop_pack_id)?.name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });

  // 调用方负责事务。重生成时，撤回旧回合与写入新问题必须一同提交。
  const truncate = (sessionId: string, turnId: string): void => {
    const first = db.raw.prepare("SELECT MIN(row_id) AS id FROM session_row WHERE session_id = ? AND turn_id = ?")
      .get(sessionId, turnId) as { id: number | null };
    if (first.id == null) return;
    db.raw.prepare(
      "DELETE FROM model_usage WHERE session_id = ? AND turn_id IN (SELECT turn_id FROM session_row WHERE session_id = ? AND row_id >= ?)",
    ).run(sessionId, sessionId, first.id);
    db.raw.prepare("DELETE FROM memory_card WHERE session_id = ? AND row_id >= ?").run(sessionId, first.id);
    db.raw.prepare("DELETE FROM asset_ref WHERE session_id = ? AND row_id >= ?").run(sessionId, first.id);
    db.raw.prepare("DELETE FROM session_row WHERE session_id = ? AND row_id >= ?").run(sessionId, first.id);
    db.raw.prepare("UPDATE session SET updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
  };

  const deleteSessionData = (id: string): void => {
    db.raw.prepare("DELETE FROM session_row WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM asset_ref WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM model_usage WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM memory_card WHERE session_id = ?").run(id);
    // 记忆是用户显式保存的数据：删单个会话不删记忆（只随工作区删除，ADR-0020/0021）
    db.raw.prepare("DELETE FROM session WHERE id = ?").run(id);
  };

  return {
    list() {
      const result = db.raw
        .prepare(
          `SELECT s.id, s.title, s.workspace_id, s.crop_pack_id, s.created_at, s.updated_at, w.name AS workspace_name
           FROM session s LEFT JOIN workspace w ON w.id = s.workspace_id ORDER BY s.updated_at DESC`,
        )
        .all() as SessionRow[];
      return result.map(toSummary);
    },

    search(query) {
      // 只返回每个会话最近的可见命中。不把整段会话、思考过程或工具参数传给侧栏。
      // 匹配范围 = 正文（userInput / assistantText / diagnosis.entity）+ 标题 + 作物包名 + 工作区名/省份；
      // 正文命中优先（带 turnId 供高亮定位），只有标题/作物/田块命中时 turnId 缺省。
      const term = query.trim();
      if (!term) return [];
      const bodyHits = db.raw.prepare(
        `WITH visible AS (
           SELECT session_id, turn_id, row_id,
             CASE WHEN json_valid(payload) THEN json_extract(payload,
               CASE kind WHEN 'diagnosis' THEN '$.card.entity' ELSE '$.text' END) END AS body
           FROM session_row WHERE kind IN ('userInput', 'assistantText', 'diagnosis')
         ), matches AS (
           SELECT session_id, turn_id, body, instr(lower(body), lower(?)) AS pos,
             row_number() OVER (PARTITION BY session_id ORDER BY row_id DESC) AS rank
           FROM visible WHERE instr(lower(body), lower(?)) > 0
         )
         SELECT session_id AS sessionId, turn_id AS turnId,
           CASE WHEN pos > 9 THEN '…' ELSE '' END || substr(body, max(pos - 8, 1), 96) AS snippet
         FROM matches WHERE rank = 1`,
      ).all(term, term) as SessionMatch[];
      const hitIds = new Set(bodyHits.map((h) => h.sessionId));
      const lower = term.toLowerCase();
      const metaHits: SessionMatch[] = [];
      for (const s of this.list()) {
        if (hitIds.has(s.id)) continue;
        const fields = [s.title, s.cropPackName, s.workspaceName, this.workspaceGet(s.workspaceId ?? "")?.province];
        const matched = fields.find((f) => f?.toLowerCase().includes(lower));
        if (!matched) continue;
        metaHits.push({ sessionId: s.id, snippet: matched });
      }
      return [...bodyHits, ...metaHits];
    },

    create(p) {
      const pack = packs.byId(p.cropPackId);
      if (!pack) throw new Error("作物技能包不存在");
      if (p.workspaceId && !isSafeId(p.workspaceId)) throw new Error("非法工作区 id");
      const id = newId("s");
      const now = Date.now();
      db.raw
        .prepare("INSERT INTO session (id, workspace_id, crop_pack_id, title, created_at, updated_at, model_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, p.workspaceId, p.cropPackId, "新会话", now, now, p.modelSnapshot == null ? null : JSON.stringify(p.modelSnapshot));
      return this.meta(id);
    },

    meta(id) {
      const r = db.raw
        .prepare(
          `SELECT s.id, s.title, s.workspace_id, s.crop_pack_id, s.created_at, s.updated_at, w.name AS workspace_name
           FROM session s LEFT JOIN workspace w ON w.id = s.workspace_id WHERE s.id = ?`,
        )
        .get(id) as SessionRow | undefined;
      if (!r) throw new Error("会话不存在");
      return toSummary(r);
    },

    rows,

    sessionRecord(id) {
      const row = db.raw.prepare("SELECT workspace_id, crop_pack_id FROM session WHERE id = ?").get(id) as
        | { workspace_id: string | null; crop_pack_id: string }
        | undefined;
      if (!row) return null;
      return { workspaceId: row.workspace_id, cropPack: packs.byId(row.crop_pack_id) };
    },

    workspaceGet(id) {
      const w = db.raw.prepare("SELECT id, name, province, address FROM workspace WHERE id = ?").get(id) as
        | { id: string; name: string; province: string; address: string | null }
        | undefined;
      return w ? { id: w.id, name: w.name, province: w.province, address: w.address ?? undefined } : null;
    },

    memoryBriefs(workspaceId, crop, excludeSessionId) {
      const rows = excludeSessionId
        ? (db.raw
            .prepare(
              "SELECT id, title, brief, created_at FROM memory WHERE workspace_id = ? AND crop = ? AND (source_session_id IS NULL OR source_session_id != ?) ORDER BY created_at DESC",
            )
            .all(workspaceId, crop, excludeSessionId) as Array<{ id: string; title: string; brief: string; created_at: number }>)
        : (db.raw
            .prepare("SELECT id, title, brief, created_at FROM memory WHERE workspace_id = ? AND crop = ? ORDER BY created_at DESC")
            .all(workspaceId, crop) as Array<{ id: string; title: string; brief: string; created_at: number }>);
      return rows.map((m) => ({ id: m.id, title: m.title, brief: m.brief, createdAt: m.created_at }));
    },

    sessionCount() {
      const row = db.raw.prepare("SELECT COUNT(*) AS c FROM session").get() as { c: number };
      return row.c;
    },

    lastUsage(sessionId) {
      const lastU = db.raw.prepare("SELECT prompt_tokens, context_window FROM model_usage WHERE session_id = ? ORDER BY id DESC LIMIT 1").get(sessionId) as
        | { prompt_tokens: number; context_window: number | null }
        | undefined;
      if (!lastU) return null;
      if (lastU.context_window) return { promptTokens: lastU.prompt_tokens, contextWindow: lastU.context_window };
      const snap = db.raw.prepare("SELECT model_snapshot FROM session WHERE id = ?").get(sessionId) as
        | { model_snapshot: string | null }
        | undefined;
      let contextWindow: number | null = null;
      if (snap?.model_snapshot) {
        try {
          const parsed: unknown = JSON.parse(snap.model_snapshot);
          if (parsed && typeof parsed === "object" && "contextWindow" in parsed && typeof parsed.contextWindow === "number" && parsed.contextWindow > 0) {
            contextWindow = parsed.contextWindow;
          }
        } catch {
          /* 快照损坏按无快照处理 */
        }
      }
      return { promptTokens: lastU.prompt_tokens, contextWindow };
    },

    workspaceList() {
      const rows = db.raw
        .prepare(
          `SELECT w.id, w.name, w.province, w.address, w.created_at,
           (SELECT COUNT(*) FROM session s WHERE s.workspace_id = w.id) AS session_count,
           (SELECT COUNT(*) FROM memory m WHERE m.workspace_id = w.id) AS memory_count
           FROM workspace w ORDER BY w.created_at DESC`,
        )
        .all() as Array<{ id: string; name: string; province: string; address: string | null; created_at: number; session_count: number; memory_count: number }>;
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        province: r.province,
        address: r.address ?? undefined,
        createdAt: r.created_at,
        sessionCount: r.session_count,
        memoryCount: r.memory_count,
      }) satisfies Workspace);
    },

    workspaceCreate(p) {
      if (!PROVINCES.includes(p.province as (typeof PROVINCES)[number])) throw new Error("省份不在枚举内");
      if (!p.name.trim()) throw new Error("名称不能为空");
      const id = newId("w");
      db.raw
        .prepare("INSERT INTO workspace (id, name, province, address, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, p.name.trim(), p.province, p.address ?? null, Date.now());
      return {
        id,
        name: p.name.trim(),
        province: p.province,
        address: p.address ?? undefined,
        createdAt: Date.now(),
      };
    },

    workspaceDeletePreview(id) {
      const sessionsRow = db.raw.prepare("SELECT COUNT(*) AS c FROM session WHERE workspace_id = ?").get(id) as { c: number };
      // 与实际删除范围一致：工作区记忆 + 以该工作区会话为来源的记忆
      const memoriesRow = db.raw
        .prepare("SELECT COUNT(*) AS c FROM memory WHERE workspace_id = ? OR source_session_id IN (SELECT id FROM session WHERE workspace_id = ?)")
        .get(id, id) as { c: number };
      return { sessions: sessionsRow.c, memories: memoriesRow.c };
    },

    workspaceExists(id) {
      return Boolean(db.raw.prepare("SELECT 1 AS ok FROM workspace WHERE id = ?").get(id));
    },

    memoryList(workspaceId) {
      const rows = workspaceId
        ? (db.raw.prepare("SELECT * FROM memory WHERE workspace_id = ? ORDER BY created_at DESC").all(workspaceId) as MemoryRow[])
        : (db.raw.prepare("SELECT * FROM memory ORDER BY created_at DESC").all() as MemoryRow[]);
      return rows.map(toMemoryItem);
    },

    memoryCreate(p) {
      if (!p.workspaceId) throw new Error("默认区不保存长期记忆（记忆按工作区隔离）");
      // 同一张确认卡只落库一次（双击/重试幂等）：已 saved 则返回原记忆
      if (p.sourceSessionId && p.rowId != null) {
        const card = db.raw
          .prepare("SELECT memory_id FROM memory_card WHERE session_id = ? AND row_id = ? AND state = 'saved'")
          .get(p.sourceSessionId, p.rowId) as { memory_id: string | null } | undefined;
        if (card?.memory_id) {
          const existing = db.raw.prepare("SELECT * FROM memory WHERE id = ?").get(card.memory_id) as MemoryRow | undefined;
          if (existing) return toMemoryItem(existing);
        }
      }
      const id = newId("m");
      const now = Date.now();
      inTx(db, () => {
        db.raw
          .prepare("INSERT INTO memory (id, workspace_id, crop, created_at, title, brief, body, source_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, p.workspaceId, p.crop, now, p.title, p.brief, JSON.stringify(p.body ?? {}), p.sourceSessionId ?? null);
        if (p.sourceSessionId && p.rowId != null) {
          db.raw
            .prepare(
              "INSERT INTO memory_card (session_id, row_id, state, memory_id, created_at) VALUES (?, ?, 'saved', ?, ?) ON CONFLICT(session_id, row_id) DO UPDATE SET state = 'saved', memory_id = excluded.memory_id",
            )
            .run(p.sourceSessionId, p.rowId, id, now);
        }
      });
      const row = db.raw.prepare("SELECT * FROM memory WHERE id = ?").get(id) as MemoryRow;
      return toMemoryItem(row);
    },

    memoryUpdate(p) {
      const existing = db.raw.prepare("SELECT id FROM memory WHERE id = ?").get(p.id);
      if (!existing) throw new Error("记忆不存在或已删除");
      db.raw.prepare("UPDATE memory SET title = ?, brief = ?, body = ? WHERE id = ?").run(p.title, p.brief, JSON.stringify(p.body ?? {}), p.id);
      const row = db.raw.prepare("SELECT * FROM memory WHERE id = ?").get(p.id) as MemoryRow;
      return toMemoryItem(row);
    },

    memoryDelete(id) {
      db.raw.prepare("DELETE FROM memory WHERE id = ?").run(id);
    },

    memoryClearWorkspace(workspaceId) {
      db.raw.prepare("DELETE FROM memory WHERE workspace_id = ?").run(workspaceId);
    },

    memoryCardSet(sessionId, rowId, state, memoryId) {
      db.raw
        .prepare(
          "INSERT INTO memory_card (session_id, row_id, state, memory_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, row_id) DO UPDATE SET state = excluded.state, memory_id = COALESCE(excluded.memory_id, memory_card.memory_id)",
        )
        .run(sessionId, rowId, state, memoryId ?? null, Date.now());
    },

    memoryCards(sessionId) {
      const rows = db.raw.prepare("SELECT row_id, state FROM memory_card WHERE session_id = ?").all(sessionId) as Array<{
        row_id: number;
        state: string;
      }>;
      const out: Record<string, "saved" | "dismissed"> = {};
      for (const r of rows) {
        if (r.state === "saved" || r.state === "dismissed") out[String(r.row_id)] = r.state;
      }
      return out;
    },

    rename(id, title) {
      db.raw.prepare("UPDATE session SET title = ? WHERE id = ?").run(title, id);
    },

    autoTitle(id, text) {
      // 首条用户消息截断 24 字；用户可经 session.rename 手改，改后不再覆盖
      const cur = db.raw.prepare("SELECT title FROM session WHERE id = ?").get(id) as { title: string } | undefined;
      if (cur && cur.title === "新会话" && text.trim()) {
        db.raw.prepare("UPDATE session SET title = ? WHERE id = ?").run(text.trim().slice(0, 24), id);
      }
    },

    delete(id) {
      inTx(db, () => deleteSessionData(id));
    },

    workspaceSessionIds(workspaceId) {
      const result = db.raw.prepare("SELECT id FROM session WHERE workspace_id = ?").all(workspaceId) as Array<{ id: string }>;
      return result.map((r) => r.id);
    },

    workspaceIdOf(sessionId) {
      const r = db.raw.prepare("SELECT workspace_id FROM session WHERE id = ?").get(sessionId) as { workspace_id: string | null } | undefined;
      return r?.workspace_id ?? null;
    },

    deleteWorkspace(workspaceId) {
      inTx(db, () => {
        const sessionIds = (db.raw.prepare("SELECT id FROM session WHERE workspace_id = ?").all(workspaceId) as Array<{ id: string }>).map((r) => r.id);
        // 记忆按工作区删除，同时清掉以该工作区会话为来源的残留记忆
        db.raw
          .prepare("DELETE FROM memory WHERE workspace_id = ? OR source_session_id IN (SELECT id FROM session WHERE workspace_id = ?)")
          .run(workspaceId, workspaceId);
        for (const sid of sessionIds) deleteSessionData(sid);
        db.raw.prepare("DELETE FROM workspace WHERE id = ?").run(workspaceId);
      });
    },

    persistRows(sessionId, deltas, replaceFromTurn) {
      if (deltas.length === 0) return;
      const upsert = db.raw.prepare(
        "INSERT INTO session_row (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, row_id) DO UPDATE SET payload=excluded.payload",
      );
      inTx(db, () => {
        if (replaceFromTurn) truncate(sessionId, replaceFromTurn);
        for (const { row } of deltas) {
          upsert.run(sessionId, row.rowId, row.turnId, row.kind, JSON.stringify(row), row.createdAt);
        }
        db.raw.prepare("UPDATE session SET updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
      });
    },

    truncateFromTurn(sessionId, turnId) {
      inTx(db, () => truncate(sessionId, turnId));
    },

    persistUsage(sessionId, turnId, usage) {
      const model = usage.modelId || sessionContext(sessionId)?.model || "?";
      db.raw
        .prepare("INSERT INTO model_usage (session_id, turn_id, model, prompt_tokens, completion_tokens, context_window, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(sessionId, turnId, model, usage.promptTokens, usage.completionTokens, usage.contextWindow ?? null, Date.now());
    },

    setStatus(sessionId, status) {
      db.raw.prepare("UPDATE session SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), sessionId);
    },

    getStatus(sessionId) {
      const r = db.raw.prepare("SELECT status FROM session WHERE id = ?").get(sessionId) as { status: string } | undefined;
      return r?.status === "streaming" || r?.status === "error" ? r.status : "idle";
    },

    sessionContext,

    markInterrupted(sessionId) {
      // 中断归一化：running 行 → interrupted；streaming 文本 → interrupted；reasoning streaming → done（票 24）
      const all = db.raw.prepare("SELECT row_id, kind, payload FROM session_row WHERE session_id = ?").all(sessionId) as Array<{
        row_id: number;
        kind: string;
        payload: string;
      }>;
      const update = db.raw.prepare("UPDATE session_row SET payload = ? WHERE session_id = ? AND row_id = ?");
      for (const r of all) {
        try {
          const payload = JSON.parse(r.payload) as Record<string, unknown>;
          let changed = false;
          if (r.kind === "toolCall" && payload["status"] === "running") {
            payload["status"] = "interrupted";
            if (!payload["output"]) payload["output"] = "（结果随进程中断丢失）";
            changed = true;
          } else if (r.kind === "assistantText" && payload["status"] === "streaming") {
            payload["status"] = "interrupted";
            changed = true;
          } else if (r.kind === "reasoning" && payload["status"] === "streaming") {
            payload["status"] = "done";
            changed = true;
          }
          if (changed) update.run(JSON.stringify(payload), sessionId, r.row_id);
        } catch {
          // 坏行忽略
        }
      }
      return rows(sessionId);
    },

    recallMemory(sessionId, memoryId) {
      const row = db.raw.prepare("SELECT workspace_id, title, brief, body, created_at FROM memory WHERE id = ?").get(memoryId) as MemoryRow | undefined;
      if (!row) return null;
      // 记忆按工作区隔离（ADR-0021）：默认区没有记忆，跨工作区不可取
      const ctx = sessionContext(sessionId);
      if (!ctx?.workspaceId || row.workspace_id !== ctx.workspaceId) return null;
      try {
        return { title: row.title, brief: row.brief, body: JSON.parse(row.body) as unknown, createdAt: row.created_at };
      } catch {
        return null;
      }
    },

    recentDiagnoses(limit = 12, workspaceId) {
      const capped = Math.min(Math.max(limit, 1), 24);
      const result = db.raw
        .prepare(
          `SELECT r.session_id, r.turn_id, s.title AS session_title, s.workspace_id, w.name AS workspace_name, r.payload, r.created_at
           FROM session_row r JOIN session s ON s.id = r.session_id LEFT JOIN workspace w ON w.id = s.workspace_id
           WHERE r.kind = 'diagnosis' AND (? OR s.workspace_id IS ?) ORDER BY r.created_at DESC LIMIT ?`,
        )
        .all(Number(workspaceId === undefined), workspaceId ?? null, capped) as Array<{
        session_id: string;
        turn_id: string;
        session_title: string;
        workspace_id: string | null;
        workspace_name: string | null;
        payload: string;
        created_at: number;
      }>;
      const out: DiagnosisRecentItem[] = [];
      for (const r of result) {
        try {
          const payload = JSON.parse(r.payload) as { card?: { entity?: string; severity?: string; confidence?: number; refused?: boolean } };
          const card = payload.card;
          if (!card?.entity) continue;
          out.push({
            sessionId: r.session_id,
            turnId: r.turn_id,
            sessionTitle: r.session_title,
            workspaceId: r.workspace_id,
            workspaceName: r.workspace_name,
            entity: card.entity,
            severity: card.severity,
            confidence: card.confidence ?? 0,
            refused: card.refused ?? false,
            createdAt: r.created_at,
          });
        } catch {
          /* 坏 payload 跳过 */
        }
      }
      return out;
    },
  };
}
