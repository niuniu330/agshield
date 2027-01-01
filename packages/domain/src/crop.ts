/**
 * 作物（crop）领域事实的唯一归属：代码 ↔ 中文名 ↔ 官方知识库分区。
 * 新增作物只改这里与 protocol.ts 的 KB_CROPS；main / renderer / prompt 都从这里取。
 */
import { KB_CROPS, type KbCrop } from "./protocol.js";

export const CROP_LABELS: Record<KbCrop, string> = { rice: "水稻", wheat: "小麦", maize: "玉米" };

/** 作物代码 / 中文名（大小写不敏感）→ 作物分区代码；无法识别返回 null。 */
export function cropFromName(raw: string): KbCrop | null {
  const name = raw.trim().toLowerCase();
  return KB_CROPS.find((code) => code === name || CROP_LABELS[code] === name) ?? null;
}

/** knowledgePointer → 作物分区代码（只认合法分区值）。 */
export function cropFromPointer(pointer: unknown): KbCrop | null {
  return typeof pointer === "string" && (KB_CROPS as readonly string[]).includes(pointer) ? (pointer as KbCrop) : null;
}

/** 按当前技能包解析官方库作物分区：优先已校验的 knowledgePointer，其次 crop 名称/代码。 */
export function resolvePackCrop(pack: { crop: string; knowledgePointer?: unknown }): KbCrop | null {
  return cropFromPointer(pack.knowledgePointer) ?? cropFromName(pack.crop);
}

/** 技能包展示用作物的中文名：第三方包忽略指针，按 crop 文案/名称解析；无法识别时原样返回 crop。 */
export function packCropLabel(pack: { official?: boolean; crop: string; knowledgePointer?: unknown }): string {
  const code = pack.official === false ? cropFromName(pack.crop) : resolvePackCrop(pack);
  return code ? CROP_LABELS[code] : pack.crop;
}

/** 展示名：已知作物给中文名，未知自由文案原样返回。 */
export function cropLabel(crop: string): string {
  const code = cropFromPointer(crop);
  return code ? CROP_LABELS[code] : crop;
}
