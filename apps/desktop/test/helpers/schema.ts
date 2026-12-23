/** 测试辅助：与生产 db.ts 相同的表结构（避免 import electron 依赖的 paths/db 模块）。 */
export const SCHEMA_FOR_TEST = `
CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, checksum TEXT, applied_at INTEGER);
CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, province TEXT NOT NULL, address TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, workspace_id TEXT, crop_pack_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '新会话', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, model_snapshot TEXT, status TEXT NOT NULL DEFAULT 'idle');
CREATE TABLE IF NOT EXISTS session_row (session_id TEXT NOT NULL, row_id INTEGER NOT NULL, turn_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (session_id, row_id));
CREATE TABLE IF NOT EXISTS asset (id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, thumb_path TEXT, detector_payload TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS asset_ref (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, session_id TEXT, row_id INTEGER, purpose TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS model_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_id TEXT NOT NULL, model TEXT NOT NULL, prompt_tokens INTEGER NOT NULL, completion_tokens INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, workspace_id TEXT, crop TEXT NOT NULL, created_at INTEGER NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL, body TEXT NOT NULL, source_session_id TEXT);
CREATE TABLE IF NOT EXISTS user_doc (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, chunk_count INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'ok', reason TEXT, indexed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_official_fts USING fts5(id UNINDEXED, title, text, ref UNINDEXED, library UNINDEXED, partition UNINDEXED, version_date UNINDEXED, entity UNINDEXED, tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS kb_user_fts USING fts5(id UNINDEXED, doc_id UNINDEXED, title, text, ref UNINDEXED, path UNINDEXED, tokenize='trigram');
`;
