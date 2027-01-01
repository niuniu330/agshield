/**
 * 资产图像识别与解码错误（P0 #1）：MIME 按文件头识别（不信任扩展名）；
 * nativeImage 无法解码的格式（WebP/BMP）返回可读错误而不是静默丢图。
 */
import fc from "fast-check";
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 模拟 Electron 44 nativeImage：PNG 可解码，WebP/BMP 不可解码（真实行为，见 main/assets.ts 注释）
vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => {
      const png = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50;
      if (!png) return { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) };
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 1, height: 1 }),
        resize: () => ({ toJPEG: () => Buffer.from([0xff, 0xd8, 0xff]) }),
        toJPEG: () => Buffer.from([0xff, 0xd8, 0xff]),
      };
    },
  },
}));

import { openDb, type Db } from "../src/main/db.js";
import { resolveDirs } from "../src/main/paths.js";
import * as assets from "../src/main/assets.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tmp = mkdtempSync(path.join(tmpdir(), "agri-assets-test-"));
const dirs = resolveDirs(tmp, path.join(root, "assets"));
const db: Db = openDb(dirs);
assets.initAssets(dirs, db);

afterAll(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const WEBP = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([0x24, 0, 0, 0]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
  Buffer.alloc(24),
]);
const BMP = Buffer.concat([Buffer.from("BM", "ascii"), Buffer.alloc(52)]);
const FAKE_JPG = Buffer.from("这不是图片，只是改了扩展名的文本文件", "utf8");

describe("sniffImageMime（按文件头识别）", () => {
  it("识别 PNG / JPEG / WebP / BMP / GIF", () => {
    expect(assets.sniffImageMime(PNG)).toBe("image/png");
    expect(assets.sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(assets.sniffImageMime(WEBP)).toBe("image/webp");
    expect(assets.sniffImageMime(BMP)).toBe("image/bmp");
    expect(assets.sniffImageMime(Buffer.from("GIF89a", "ascii"))).toBe("image/gif");
  });

  it("扩展名改名/纯文本返回 application/octet-stream", () => {
    expect(assets.sniffImageMime(FAKE_JPG)).toBe("application/octet-stream");
  });
});

describe("storeAsset + llmImage", () => {
  it("storeAsset 以文件头覆盖错误的 mime 参数（webp 被传成 jpeg 也纠正为 image/webp）", () => {
    const stored = assets.storeAsset(WEBP, "image/jpeg", "upload");
    expect(stored.mimeType).toBe("image/webp");
    expect(assets.assetMeta(stored.id)?.mime).toBe("image/webp");
  });

  it("PNG 正常返回 JPEG base64；WebP 返回可读错误而不静默返回 null", () => {
    const png = assets.storeAsset(PNG, "image/png", "upload");
    const ok = assets.llmImage(png.id);
    expect(ok).not.toBeNull();
    expect(ok && "data" in ok ? ok.mimeType : null).toBe("image/jpeg");

    const webp = assets.storeAsset(WEBP, "image/jpeg", "upload");
    const bad = assets.llmImage(webp.id);
    expect(bad).not.toBeNull();
    expect(bad && "error" in bad ? bad.error : "").toContain("无法解码");
  });

  it("伪造的 .jpg 文本文件：抛错在存储前拦截或 llmImage 明确报错", () => {
    const fake = assets.storeAsset(FAKE_JPG, "image/jpeg", "upload");
    expect(fake.mimeType).toBe("image/jpeg"); // 未识别出图像头时保留调用方 MIME（识别层单独拦截）
    const r = assets.llmImage(fake.id);
    expect(r).not.toBeNull();
    expect(r && "error" in r ? r.error : "").toContain("不是可识别的图像");
  });

  it("不存在的资产返回错误原因而非 null", () => {
    const r = assets.llmImage("0".repeat(64));
    expect(r && "error" in r ? r.error : "").toContain("不存在");
  });
});

it("c96a5a8 · f87fd49 · 任意内容分片按需创建，重复上传幂等，文件头优先于外部 MIME", () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 128 }), fc.constantFrom(PNG, BMP, WEBP), (tail, header) => {
    const bytes = Buffer.concat([header, tail]);
    const first = assets.storeAsset(bytes, "image/jpeg", "upload");
    expect(first.mimeType).toBe(assets.sniffImageMime(header));
    expect(assets.storeAsset(bytes, "other", "upload").id).toBe(first.id);
    expect(readFileSync(path.join(dirs.assets, first.id.slice(0, 2), first.id))).toEqual(bytes);
  }));
});
