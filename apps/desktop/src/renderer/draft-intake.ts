/**
 * 草稿附件上限与合并规则（renderer，纯 TS）：
 * 一个草稿最多 4 个附件、按 assetId 去重并就地替换；超限给出统一提示。
 * 选图 / 粘贴·拖拽图片文件都经 store 的同一动作走到这里；Chat 与快捷键只调用动作。
 */
import type { Attachment, Draft } from "./chat-controller";

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENTS_MESSAGE = "每次最多发送 4 张照片";

export interface AttachOutcome {
  draft: Draft;
  /** 新增的附件（已按上限截断）。 */
  added: Attachment[];
  /** 超限时的提示（供 toast）；未超限为空。 */
  error?: string;
}

/**
 * 把若干附件并入草稿：
 * - 已存在的 assetId 就地替换（不占新额度）；
 * - 新附件按剩余额度截断，溢出给统一提示。
 */
export function attachToDraft(draft: Draft, incoming: ReadonlyArray<Attachment>): AttachOutcome {
  const attachments = [...draft.attachments];
  const added: Attachment[] = [];
  let overflow = false;
  for (const a of incoming) {
    const existing = attachments.findIndex((x) => x.assetId === a.assetId);
    if (existing >= 0) {
      attachments[existing] = a;
      continue;
    }
    if (attachments.length >= MAX_ATTACHMENTS) {
      overflow = true;
      continue;
    }
    attachments.push(a);
    added.push(a);
  }
  return {
    draft: { ...draft, attachments },
    added,
    ...(overflow ? { error: MAX_ATTACHMENTS_MESSAGE } : {}),
  };
}

/** 把入库图片挂为草稿附件（kind 默认 image）。 */
export function imageAttachments(assets: ReadonlyArray<{ assetId: string; mimeType: string }>): Attachment[] {
  return assets.map((a) => ({ assetId: a.assetId, mimeType: a.mimeType, kind: "image" as const }));
}

/** 校验粘贴/拖拽的文件只含图片；非图片给出提示。 */
export function filterImageFiles(files: ReadonlyArray<File>): { images: File[]; error?: string } {
  const images = files.filter((f) => f.type.startsWith("image/"));
  if (images.length > 0) return { images };
  return { images, ...(files.length > 0 ? { error: "只能添加图片文件" } : {}) };
}
