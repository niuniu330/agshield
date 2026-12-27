/** 会话资产 URL（agri-asset:// 协议：sha256 内容寻址，不暴露文件路径）。 */
export function assetUrl(assetId: string): string {
  return `agri-asset://${assetId}/${assetId}`;
}

export interface PickedAsset {
  assetId: string;
  mimeType: string;
  width?: number;
  height?: number;
  sizeBytes: number;
}

export interface PickedImageResult {
  status: "ok" | "transcode" | "error";
  assetId?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  name?: string;
  dataBase64?: string;
  error?: string;
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 图片文件 → 纯 base64（不含 data: 前缀）；超过 20MB 抛错。 */
export async function fileToBase64(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error("图片超过 20MB");
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 把浏览器能解码（nativeImage 不解码）的图片字节转成 PNG base64（Chromium canvas）。 */
async function transcodeToPngBase64(dataBase64: string, mimeType: string): Promise<string> {
  const raw = atob(dataBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法创建 canvas 上下文");
    ctx.drawImage(bitmap, 0, 0);
    const dataUrl = canvas.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    if (comma < 0) throw new Error("canvas 转码失败");
    return dataUrl.slice(comma + 1);
  } finally {
    bitmap.close();
  }
}

/**
 * 处理 pickImage 的逐文件结果：
 * - ok → 直接可用；
 * - transcode（WebP/BMP）→ 浏览器 canvas 转 PNG 回传 asset.ingestImage；
 * - error → 返回可读错误给调用方 toast（不静默丢弃）。
 */
export async function resolvePickedImages(
  picked: PickedImageResult[],
  ingest: (p: { dataBase64: string; mimeType?: string; name?: string }) => Promise<Omit<PickedAsset, "assetId"> & { assetId: string }>,
): Promise<{ assets: PickedAsset[]; errors: string[] }> {
  const assets: PickedAsset[] = [];
  const errors: string[] = [];
  for (const p of picked) {
    const name = p.name ?? "图像";
    if (p.status === "ok" && p.assetId && p.mimeType) {
      assets.push({
        assetId: p.assetId,
        mimeType: p.mimeType,
        width: p.width,
        height: p.height,
        sizeBytes: p.sizeBytes ?? 0,
      });
      continue;
    }
    if (p.status === "transcode" && p.dataBase64 && p.mimeType) {
      try {
        const pngBase64 = await transcodeToPngBase64(p.dataBase64, p.mimeType);
        const stored = await ingest({ dataBase64: pngBase64, mimeType: "image/png", name });
        assets.push(stored);
      } catch (err) {
        errors.push(`${name}：图片解码失败，无法使用（${err instanceof Error ? err.message : String(err)}）`);
      }
      continue;
    }
    errors.push(`${name}：${p.error ?? "无法读取该图片"}`);
  }
  return { assets, errors };
}
