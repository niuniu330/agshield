/**
 * 资产存储（ADR-0005：内容寻址、大对象不入库、无引用才删文件）。
 * 图像处理用 Electron nativeImage（零原生依赖）：320px 缩略图 + LLM 前 1568px 重编码（EXIF/GPS 随重编码剥离，票 02 fog 定案）。
 */
import { nativeImage } from "electron";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync, mkdirSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AssetReadResult } from "@agri/domain";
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
  for (const p of [dirs.assets, dirs.thumbs]) {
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
    if (img.isEmpty()) {
      const px = sniffDimensions(bytes);
      return px ?? {};
    }
    const size = img.getSize();
    return { width: size.width, height: size.height };
  } catch {
    return sniffDimensions(bytes) ?? {};
  }
}

/**
 * 按文件头魔数识别图像 MIME：不信任扩展名（.png 改名行不通，.webp/.bmp 也不能被标成 jpeg）。
 * 无法识别时返回 application/octet-stream。
 */
export function sniffImageMime(bytes: Buffer): string {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (bytes.length >= 6 && (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a")) return "image/gif";
  return "application/octet-stream";
}

/** 仅解析宽高头（nativeImage 不支持的格式用；PNG/WEBP/BMP/JPEG）。解析不出返回 null。 */
function sniffDimensions(bytes: Buffer): { width: number; height: number } | null {
  const mime = sniffImageMime(bytes);
  try {
    if (mime === "image/png" && bytes.length >= 24) {
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (mime === "image/bmp" && bytes.length >= 26) {
      return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) };
    }
    if (mime === "image/webp" && bytes.length >= 30) {
      const chunk = bytes.subarray(12, 16).toString("ascii");
      if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
      if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L" && bytes.length >= 25) {
        const bits = bytes.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    if (mime === "image/jpeg") {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) break;
        const marker = bytes[i + 1];
        if (marker === undefined) break;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
        }
        const segLen = bytes.readUInt16BE(i + 2);
        i += 2 + segLen;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** nativeImage 能否解码该图片（PNG/JPEG/GIF 可行；WebP/BMP 在 Electron 44 里返回空图）。 */
export function isNativeDecodable(bytes: Buffer): boolean {
  try {
    return !nativeImage.createFromBuffer(bytes).isEmpty();
  } catch {
    return false;
  }
}

export function storeAsset(bytes: Buffer, mimeType: string, purpose: string, sessionId?: string): StoredAsset {
  // 以文件头为准：调用方按扩展名猜的 MIME 不可信
  const sniffed = sniffImageMime(bytes);
  if (sniffed !== "application/octet-stream") mimeType = sniffed;
  const id = sha256(bytes);
  const p = assetPath(id);
  if (!existsSync(p)) {
    // 分片目录按需创建：sha256 前两位有 256 种，不能靠启动时预建固定子集
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, bytes);
  }
  const { width, height } = dims(bytes, mimeType);
  let thumb: string | null = null;
  if (mimeType.startsWith("image/") && width !== undefined && height !== undefined) {
    try {
      const img = nativeImage.createFromBuffer(bytes);
      if (!img.isEmpty()) {
        const scale = 320 / Math.max(width, height);
        if (scale < 1) {
          const resized = width >= height ? img.resize({ width: 320 }) : img.resize({ height: 320 });
          thumb = thumbPathFor(id);
          writeFileSync(thumb, resized.toJPEG(70));
        }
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

/**
 * 发 LLM 前的图像：内存压缩至长边 1568px，JPEG 重编码（EXIF/GPS 剥离），base64。
 * 返回 `{ error }` 而不是 null：资产存在但无法解码时调用方必须把原因写进消息，不能静默丢图。
 */
export function llmImage(id: string): AssetReadResult | null {
  const bytes = readAssetBytes(id);
  if (!bytes) return { error: "资产文件不存在（可能已被清理）" };
  const meta = assetMeta(id);
  const sniffed = sniffImageMime(bytes);
  if (sniffed === "application/octet-stream") {
    return { error: `文件内容不是可识别的图像格式${meta?.mime ? `（记录的 MIME 为 ${meta.mime}，与文件头不符）` : ""}` };
  }
  const mime = sniffed;
  try {
    const img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) {
      return { error: `当前环境无法解码 ${mime} 图像，请转为 PNG/JPEG 后重试` };
    }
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
  } catch (err) {
    return { error: `图像解码失败：${err instanceof Error ? err.message : String(err)}` };
  }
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
