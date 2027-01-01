/** 草稿附件合并规则：去重、就地替换、4 张上限与溢出提示。 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { attachToDraft, filterImageFiles, MAX_ATTACHMENTS, MAX_ATTACHMENTS_MESSAGE } from "../src/renderer/draft-intake.js";
import { EMPTY_DRAFT, type Attachment } from "../src/renderer/chat-controller.js";

const img = (assetId: string): Attachment => ({ assetId, mimeType: "image/jpeg", kind: "image" });

describe("attachToDraft（草稿附件 intake）", () => {
  it("同 assetId 就地替换、不占新额度；新附件按剩余额度追加", () => {
    const cur = { ...EMPTY_DRAFT, attachments: [img("a1"), img("a2")] };
    const replaced = attachToDraft(cur, [img("a1")]);
    expect(replaced.draft.attachments.map((a) => a.assetId)).toEqual(["a1", "a2"]);
    expect(replaced.added).toEqual([]);

    const added = attachToDraft(cur, [img("a3"), img("a4"), img("a5")]);
    expect(added.draft.attachments.map((a) => a.assetId)).toEqual(["a1", "a2", "a3", "a4"]);
    expect(added.added.map((a) => a.assetId)).toEqual(["a3", "a4"]);
    expect(added.error).toBe(MAX_ATTACHMENTS_MESSAGE);
  });

  it("已满 4 张时新附件全部溢出并提示", () => {
    const cur = { ...EMPTY_DRAFT, attachments: Array.from({ length: MAX_ATTACHMENTS }, (_, i) => img(`a${i}`)) };
    const out = attachToDraft(cur, [img("x")]);
    expect(out.added).toEqual([]);
    expect(out.draft.attachments).toHaveLength(MAX_ATTACHMENTS);
    expect(out.error).toBe(MAX_ATTACHMENTS_MESSAGE);
  });

  it("只收图片文件：非图片给统一提示，空列表无提示", () => {
    const png = new File(["x"], "leaf.png", { type: "image/png" });
    const txt = new File(["x"], "notes.txt", { type: "text/plain" });
    expect(filterImageFiles([png]).images).toEqual([png]);
    expect(filterImageFiles([txt]).error).toBe("只能添加图片文件");
    expect(filterImageFiles([])).toEqual({ images: [] });
  });
});

it("957b793 · 任意批次的附件取前四个不同 id，同一 id 以最后一次元数据为准", () => {
  fc.assert(fc.property(fc.array(fc.array(fc.nat(7), { maxLength: 12 })), (batches) => {
    let current = EMPTY_DRAFT;
    const expected = new Map<string, Attachment>();
    for (const [i, ids] of batches.entries()) {
      const incoming = ids.map((id) => ({ ...img(String(id)), mimeType: i % 2 ? "image/png" : "image/jpeg" }));
      const before = expected.size;
      for (const asset of incoming) expected.set(asset.assetId, asset);
      const result = attachToDraft(current, incoming);
      current = result.draft;
      expect(current.attachments).toEqual([...expected.values()].slice(0, 4));
      expect(result.added).toEqual(current.attachments.slice(before));
    }
  }));
});
