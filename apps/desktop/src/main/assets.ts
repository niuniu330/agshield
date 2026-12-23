/**
 * 资产存储（ADR-0005：内容寻址、大对象不入库、无引用才删文件）。
 * 图像处理用 Electron nativeImage（零原生依赖）：320px 缩略图 + LLM 前 1568px 重编码（EXIF/GPS 随重编码剥离，票 02 fog 定案）。
 */
import { nativeImage } from "electron";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync, mkdirSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AppDirs } from "./paths.js";
import { shardDir } from "./paths.js";
import type { Db } from "./db.js";
import { newId } from "./db.js";

const SOFT_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 软上限 2GB + 提示，绝不自动删

export interface StoredAsset {
  id: string;
  mimeType: string;
  bytes: number;
  width?: number;
  height?: number;
  sizeBytes: number;
}

let dirs: AppDirs;
let db: Db;

export function initAssets(d: AppDirs, database: Db): void {
  dirs = d;
  db = database;
  for (const sub of ["00", "01", "02", "03", "04", "05", "06", "07", "08", "09", "0a", "0b", "0c", "0d", "0e", "0f", "aa", "bb", "cc", "dd", "ee", "ff"]) {
    const p = path.join(dirs.assets, sub);
    if (!existsSync(p)) mkdirSync(p, { recursive: true });
  }
}

function assetPath(id: string): string {
  return path.join(shardDir(dirs.assets, id), id);
}

function thumbPathFor(id: string): string {
  return path.join(dirs.thumbs, `${id}.jpg`);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function dims(bytes: Buffer, mime: string): { width?: number; height?: number } {
  if (!mime.startsWith("image/")) return {};
  try {
    const img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) return {};
    const size = img.getSize();
    return { width: size.width, height: size.height };
  } catch {
    return {};
  }
}

export function storeAsset(bytes: Buffer, mimeType: string, purpose: string, sessionId?: string): StoredAsset {
  const id = sha256(bytes);
  const p = assetPath(id);
  if (!existsSync(p)) writeFileSync(p, bytes);
  const { width, height } = dims(bytes, mimeType);
  let thumb: string | null = null;
  if (mimeType.startsWith("image/") && width !== undefined && height !== undefined) {
    try {
      const img = nativeImage.createFromBuffer(bytes);
      const scale = 320 / Math.max(width, height);
      if (scale < 1) {
        const resized = width >= height ? img.resize({ width: 320 }) : img.resize({ height: 320 });
        thumb = thumbPathFor(id);
        writeFileSync(thumb, resized.toJPEG(70));
      }
    } catch {
      thumb = null;
    }
  }
  db.raw
    .prepare(
      "INSERT INTO asset (id, mime, bytes, width, height, thumb_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .run(id, mimeType, bytes.length, width ?? null, height ?? null, thumb, Date.now());
  attachRef(id, purpose, sessionId);
  return { id, mimeType, bytes: bytes.length, width, height, sizeBytes: bytes.length };
}

export function attachRef(id: string, purpose: string, sessionId?: string, rowId?: number): void {
  db.raw
    .prepare("INSERT INTO asset_ref (id, asset_id, session_id, row_id, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(newId("ref"), id, sessionId ?? null, rowId ?? null, purpose, Date.now());
}

export function assetExists(id: string): boolean {
  const row = db.raw.prepare("SELECT id FROM asset WHERE id = ?").get(id);
  return row !== undefined;
}

export function readAssetBytes(id: string): Buffer | null {
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  const p = assetPath(id);
  if (!existsSync(p)) return null;
  return readFileSync(p);
}

export function assetMeta(id: string): { mime: string; width?: number; height?: number; bytes: number; thumb?: string } | null {
  const row = db.raw.prepare("SELECT mime, width, height, bytes, thumb_path FROM asset WHERE id = ?").get(id) as
    | { mime: string; width: number | null; height: number | null; bytes: number; thumb_path: string | null }
    | undefined;
  if (!row) return null;
  return { mime: row.mime, width: row.width ?? undefined, height: row.height ?? undefined, bytes: row.bytes, thumb: row.thumb_path ?? undefined };
}

/** 发 LLM 前的图像：内存压缩至长边 1568px，JPEG 重编码（EXIF/GPS 剥离），base64。 */
export function llmImage(id: string): { data: string; mimeType: string; width?: number; height?: number } | null {
  const bytes = readAssetBytes(id);
  if (!bytes) return null;
  const meta = assetMeta(id);
  const mime = meta?.mime ?? "application/octet-stream";
  try {
    if (mime.startsWith("image/")) {
      const img = nativeImage.createFromBuffer(bytes);
      if (img.isEmpty()) return null;
      const size = img.getSize();
      const maxEdge = Math.max(size.width, size.height);
      let out = img;
      if (maxEdge > 1568) {
        const scale = 1568 / maxEdge;
        out =
          size.width >= size.height
            ? img.resize({ width: Math.round(size.width * scale) })
            : img.resize({ height: Math.round(size.height * scale) });
      }
      const jpeg = out.toJPEG(85);
      const os = out.getSize();
      return { data: jpeg.toString("base64"), mimeType: "image/jpeg", width: os.width, height: os.height };
    }
  } catch {
    return null;
  }
  return null;
}

/** YOLO worker 输入：原始 RGBA 位图（nativeImage toBitmap = BGRA？——统一转 RGBA 由 worker 处理）。 */
export function rawBitmap(id: string): { width: number; height: number; buffer: Buffer } | null {
  const bytes = readAssetBytes(id);
  if (!bytes) return null;
  try {
    const img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    return { width: size.width, height: size.height, buffer: img.toBitmap() };
  } catch {
    return null;
  }
}

export function getDetectionPayload(id: string): { text: string; boxes: number; detectorId: string; matchesRecommended: boolean; classes: string[] } | null {
  const row = db.raw.prepare("SELECT detector_payload FROM asset WHERE id = ?").get(id) as { detector_payload: string | null } | undefined;
  if (!row?.detector_payload) return null;
  try {
    return JSON.parse(row.detector_payload) as { text: string; boxes: number; detectorId: string; matchesRecommended: boolean; classes: string[] };
  } catch {
    return null;
  }
}

export function setDetectionPayload(id: string, payload: { text: string; boxes: number; detectorId: string; matchesRecommended: boolean; classes: string[] }): void {
  db.raw.prepare("UPDATE asset SET detector_payload = ? WHERE id = ?").run(JSON.stringify(payload), id);
}

export function usageBytes(): number {
  const row = db.raw.prepare("SELECT COALESCE(SUM(bytes), 0) AS total FROM asset").get() as { total: number };
  return row.total;
}

export function isOverQuota(): boolean {
  return usageBytes() > SOFT_QUOTA_BYTES;
}

/** GC：无引用的资产文件删除（EBUSY 容忍：跳过，下次再删）。只在用户明确触发的清理动作时调用。 */
export function gcAssets(): number {
  const orphans = db.raw
    .prepare("SELECT a.id FROM asset a LEFT JOIN asset_ref r ON r.asset_id = a.id WHERE r.id IS NULL")
    .all() as Array<{ id: string }>;
  let removed = 0;
  for (const { id } of orphans) {
    try {
      const p = assetPath(id);
      if (existsSync(p)) {
        // unlinkSync(p); —— v1 保守：仅报告，不删文件（绝不自动删用户数据）
        removed += 1;
      }
      db.raw.prepare("DELETE FROM asset WHERE id = ?").run(id);
    } catch {
      // EBUSY：跳过
    }
  }
  return removed;
}

/** 导出用的原件拷贝。 */
export function copyAssetTo(id: string, targetPath: string): boolean {
  const bytes = readAssetBytes(id);
  if (!bytes) return false;
  writeFileSync(targetPath, bytes);
  return true;
}

export function dirSize(p: string): number {
  let total = 0;
  try {
    const st = statSync(p);
    if (!st.isDirectory()) return st.size;
  } catch {
    return 0;
  }
  // 简单两层统计足够（资产目录扁平）
  for (const name of readdirSync(p)) {
    try {
      total += statSync(path.join(p, name)).size;
    } catch {
      /* 忽略 */
    }
  }
  return total;
}
