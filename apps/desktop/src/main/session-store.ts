/**
 * 会话存储（C2）：会话记录、会话行、记忆读取、open/resume/delete 转换的唯一 SQL 归属。
 * AgentHost 只做子进程 I/O 与协议；handlers 只做命令路由；测试用生产 openDb 打这个 interface。
 */
import {
  conversationRowSchema,
  resolveModelConfig,
  sessionSummarySchema,
  type ConversationRow,
  type DiagnosisRecentItem,
  type RowDelta,
  type SessionInit,
  type SessionSummary,
  type SettingsDoc,
} from "@agri/domain";
import type { Db } from "./db.js";
import { isSafeId, newId } from "./db.js";
import type { McpHost } from "./mcp-host.js";
import { toPackInfo, type PackStore } from "./packs.js";

export interface SessionContext {
  workspaceId: string | null;
  crop: string;
  model: string;
}

export interface SessionStoreDeps {
  db: Db;
  packs: Pick<PackStore, "byId">;
  mcp: Pick<McpHost, "toolDeclarations" | "workspaceDevices">;
  getSettings(): SettingsDoc;
}

export interface SessionStore {
  list(): SessionSummary[];
  create(p: { workspaceId: string | null; cropPackId: string }): { id: string };
  meta(id: string): SessionSummary;
  rows(id: string): ConversationRow[];
  init(id: string): SessionInit;
  rename(id: string, title: string): void;
  autoTitle(id: string, text: string): void;
  delete(id: string): void;
  workspaceSessionIds(workspaceId: string): string[];
  deleteWorkspace(workspaceId: string): void;
  /** 会话所属工作区（默认区为 null；设备 MCP 按它解析，票 43）。 */
  workspaceIdOf(sessionId: string): string | null;
  persistRows(sessionId: string, deltas: RowDelta[]): void;
  /** 删除指定回合及之后的所有行（重新生成用；按 row_id 顺序截断，后续回合一并丢弃）。 */
  truncateFromTurn(sessionId: string, turnId: string): void;
  persistUsage(sessionId: string, turnId: string, usage: { promptTokens: number; completionTokens: number }): void;
  setStatus(sessionId: string, status: "idle" | "streaming" | "error"): void;
  getStatus(sessionId: string): "idle" | "streaming" | "error";
  sessionContext(sessionId: string): SessionContext | undefined;
  markInterrupted(sessionId: string): ConversationRow[];
  recallMemory(sessionId: string, memoryId: string): { title: string; brief: string; body: unknown; createdAt: number } | null;
  recentDiagnoses(limit?: number): DiagnosisRecentItem[];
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
  workspace_id: string | null;
  title: string;
  brief: string;
  body: string;
  created_at: number;
};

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
  const { db, packs, mcp, getSettings } = deps;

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
    const row = db.raw.prepare("SELECT crop_pack_id, workspace_id FROM session WHERE id = ?").get(sessionId) as
      | { crop_pack_id: string; workspace_id: string | null }
      | undefined;
    if (!row) return undefined;
    const pack = packs.byId(row.crop_pack_id);
    return {
      workspaceId: row.workspace_id,
      crop: pack?.crop ?? "",
      model: resolveModelConfig(getSettings())?.model ?? "",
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

  const deleteSessionData = (id: string): void => {
    db.raw.prepare("DELETE FROM session_row WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM asset_ref WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM model_usage WHERE session_id = ?").run(id);
    db.raw.prepare("DELETE FROM memory WHERE source_session_id = ?").run(id);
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

    create(p) {
      const pack = packs.byId(p.cropPackId);
      if (!pack) throw new Error("作物技能包不存在");
      if (p.workspaceId && !isSafeId(p.workspaceId)) throw new Error("非法工作区 id");
      const id = newId("s");
      const now = Date.now();
      db.raw
        .prepare("INSERT INTO session (id, workspace_id, crop_pack_id, title, created_at, updated_at, model_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, p.workspaceId, p.cropPackId, "新会话", now, now, JSON.stringify(resolveModelConfig(getSettings())));
      return { id };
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

    init(id) {
      const session = db.raw
        .prepare("SELECT id, workspace_id, crop_pack_id FROM session WHERE id = ?")
        .get(id) as { id: string; workspace_id: string | null; crop_pack_id: string } | undefined;
      if (!session) throw new Error("会话不存在");
      const pack = packs.byId(session.crop_pack_id);
      if (!pack) throw new Error("作物技能包不存在（可能已被卸载）");

      let workspace: SessionInit["workspace"] = null;
      if (session.workspace_id) {
        const w = db.raw.prepare("SELECT id, name, province, address FROM workspace WHERE id = ?").get(session.workspace_id) as
          | { id: string; name: string; province: string; address: string | null }
          | undefined;
        if (w) workspace = { id: w.id, name: w.name, province: w.province, address: w.address ?? undefined };
      }

      const settings = getSettings();
      // 注入集 = 当前工作区 × 当前会话作物（ADR-0021）；默认区没有记忆
      const memories =
        settings.memoryEnabled && session.workspace_id
          ? (
              db.raw
                .prepare("SELECT id, title, brief, created_at FROM memory WHERE workspace_id = ? AND crop = ? ORDER BY created_at DESC")
                .all(session.workspace_id, pack.crop) as Array<{ id: string; title: string; brief: string; created_at: number }>
            ).map((m) => ({ id: m.id, title: m.title, brief: m.brief, createdAt: m.created_at }))
          : [];

      return {
        sessionId: id,
        workspace,
        cropPack: toPackInfo(pack),
        model: resolveModelConfig(settings) ?? {
          baseUrl: "",
          apiKey: "",
          model: "",
          contextWindow: 131072,
          maxOutputTokens: 8192,
        },
        memories,
        // 设备工具按会话所属工作区的设备配置注册（票 43）：没配/连接失败 → 不注册，默认区恒为 false
        devices: mcp.workspaceDevices(session.workspace_id),
        mcpTools: mcp.toolDeclarations(),
        settings: {
          webSearchEnabled: settings.webSearch.enabled,
          memoryEnabled: settings.memoryEnabled,
          today: new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" }),
        },
        history: rows(id),
      };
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

    persistRows(sessionId, deltas) {
      if (deltas.length === 0) return;
      const upsert = db.raw.prepare(
        "INSERT INTO session_row (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, row_id) DO UPDATE SET payload=excluded.payload",
      );
      for (const d of deltas) {
        upsert.run(sessionId, d.row.rowId, d.row.turnId, d.row.kind, JSON.stringify(d.row), d.row.createdAt);
      }
      db.raw.prepare("UPDATE session SET updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
    },

    truncateFromTurn(sessionId, turnId) {
      inTx(db, () => {
        const first = db.raw.prepare("SELECT MIN(row_id) AS id FROM session_row WHERE session_id = ? AND turn_id = ?").get(sessionId, turnId) as
          | { id: number | null }
          | undefined;
        if (first?.id == null) return;
        const turns = db.raw.prepare("SELECT DISTINCT turn_id FROM session_row WHERE session_id = ? AND row_id >= ?").all(sessionId, first.id) as Array<{
          turn_id: string;
        }>;
        db.raw.prepare("DELETE FROM session_row WHERE session_id = ? AND row_id >= ?").run(sessionId, first.id);
        const delUsage = db.raw.prepare("DELETE FROM model_usage WHERE session_id = ? AND turn_id = ?");
        for (const t of turns) delUsage.run(sessionId, t.turn_id);
        db.raw.prepare("UPDATE session SET updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
      });
    },

    persistUsage(sessionId, turnId, usage) {
      const model = sessionContext(sessionId)?.model ?? "?";
      db.raw
        .prepare("INSERT INTO model_usage (session_id, turn_id, model, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(sessionId, turnId, model, usage.promptTokens, usage.completionTokens, Date.now());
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

    recentDiagnoses(limit = 12) {
      const capped = Math.min(Math.max(limit, 1), 24);
      const result = db.raw
        .prepare(
          `SELECT r.session_id, s.title AS session_title, s.workspace_id, w.name AS workspace_name, r.payload, r.created_at
           FROM session_row r JOIN session s ON s.id = r.session_id LEFT JOIN workspace w ON w.id = s.workspace_id
           WHERE r.kind = 'diagnosis' ORDER BY r.created_at DESC LIMIT ?`,
        )
        .all(capped) as Array<{
        session_id: string;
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
