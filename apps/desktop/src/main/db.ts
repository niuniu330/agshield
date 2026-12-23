/**
 * sqlite 持久化（ADR-0005 + ADR-0020 + ADR-0021：七张表 + FTS + 迁移）。
 * node:sqlite DatabaseSync（Electron ≥35.0.2 内建，零 ABI 重编译）；WAL；main 独占单写者。
 */
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AppDirs } from "./paths.js";

export interface Db {
  raw: DatabaseSync;
  close(): void;
}

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS workspace (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  province TEXT NOT NULL,
  address TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspace(id),
  crop_pack_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '新会话',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  model_snapshot TEXT,
  status TEXT NOT NULL DEFAULT 'idle'
);
CREATE TABLE IF NOT EXISTS session_row (
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  row_id INTEGER NOT NULL,
  turn_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, row_id)
);
CREATE INDEX IF NOT EXISTS idx_session_row_session ON session_row(session_id, row_id);
CREATE TABLE IF NOT EXISTS asset (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  thumb_path TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_ref (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES asset(id),
  session_id TEXT,
  row_id INTEGER,
  purpose TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memory (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspace(id) ON DELETE CASCADE,
  crop TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  body TEXT NOT NULL,
  source_session_id TEXT
);
CREATE TABLE IF NOT EXISTS user_doc (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  reason TEXT,
  indexed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_official_fts USING fts5(
  id UNINDEXED, title, text, ref UNINDEXED, library UNINDEXED, partition UNINDEXED, version_date UNINDEXED, entity UNINDEXED,
  tokenize='trigram'
);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_user_fts USING fts5(
  id UNINDEXED, doc_id UNINDEXED, title, text, ref UNINDEXED, path UNINDEXED,
  tokenize='trigram'
);
`;

const MIGRATIONS: Array<{ version: number; checksum: string; sql: string }> = [
  {
    version: 1,
    checksum: sha256(SCHEMA_V1),
    sql: SCHEMA_V1,
  },
  {
    // v2：YOLO 降为 v2 可选扩展（2026-12-22），v1 移除本地检测——资产不再保存检测载荷。
    // 条件执行：仅当旧库仍存在 detector_payload 列时才 DROP（新库 SCHEMA_V1 已无此列）。
    version: 2,
    checksum: sha256("drop-asset-detector-payload"),
    sql: "",
  },
];

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function openDb(dirs: AppDirs): Db {
  const db = new DatabaseSync(dirs.db);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      version INTEGER PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migration").all() as Array<{ version: number }>).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    if (m.version === 2) {
      const cols = (db.prepare("PRAGMA table_info(asset)").all() as Array<{ name: string }>).map((c) => c.name);
      if (cols.includes("detector_payload")) db.exec("ALTER TABLE asset DROP COLUMN detector_payload;");
    } else {
      db.exec(m.sql);
    }
    db.prepare("INSERT INTO schema_migration (version, checksum, applied_at) VALUES (?, ?, ?)").run(m.version, m.checksum, Date.now());
  }
  return {
    raw: db,
    close() {
      db.close();
    },
  };
}

// ---------------------------------------------------------------------------
// SAFE id（票 08：防路径逃逸；id 只允许 url-safe 字符）
// ---------------------------------------------------------------------------

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(id);
}

// ---------------------------------------------------------------------------
// 常用查询封装
// ---------------------------------------------------------------------------

export function getKv(db: Db, key: string): string | undefined {
  const row = db.raw.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function setKv(db: Db, key: string, value: string): void {
  db.raw
    .prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export function hashFile(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}
