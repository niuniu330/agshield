import { describe, expect, it } from "vitest";
import { parseSkillMarkdown } from "../src/skills.js";
import { toWireMessages } from "../src/llm.js";
import type { AgentMessage } from "../src/types.js";

describe("skills frontmatter（票 11）", () => {
  it("解析 name/description 与正文", () => {
    const md = `---\nname: rice-diagnosis\ndescription: 水稻诊断方法论\n---\n\n# 正文\n方法论内容。`;
    const meta = parseSkillMarkdown(md, "packs/rice/SKILL.md");
    expect(meta.name).toBe("rice-diagnosis");
    expect(meta.description).toBe("水稻诊断方法论");
    expect(meta.body).toContain("方法论内容");
    expect(meta.location).toBe("packs/rice/SKILL.md");
  });

  it("无 frontmatter 时正文原样", () => {
    const meta = parseSkillMarkdown("# 直接正文", "x.md");
    expect(meta.body).toBe("# 直接正文");
  });
});

describe("OpenAI wire 转换（票 08）", () => {
  it("system + user 文本/图像 + assistant + toolResult", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", data: "AAAA", mimeType: "image/jpeg" }], timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "好的" }, { type: "toolCall", id: "c1", name: "t", arguments: { a: 1 } }], timestamp: 2 },
      { role: "toolResult", toolCallId: "c1", toolName: "t", content: [{ type: "text", text: "结果" }], isError: false, timestamp: 3 },
    ];
    const wire = toWireMessages("SYS", messages);
    expect(wire[0]).toEqual({ role: "system", content: "SYS" });
    expect((wire[1] as { role: string }).role).toBe("user");
    expect(Array.isArray((wire[1] as { content: unknown }).content)).toBe(true);
    const assistant = wire[2] as { role: string; tool_calls?: Array<{ id: string }> };
    expect(assistant.tool_calls?.[0]?.id).toBe("c1");
    expect((wire[3] as { role: string }).role).toBe("tool");
  });

  it("toolResult 图像降级为跟随 user 消息", () => {
    const messages: AgentMessage[] = [
      { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "camera", arguments: {} }], timestamp: 1 },
      { role: "toolResult", toolCallId: "c1", toolName: "camera", content: [{ type: "image", data: "BBB", mimeType: "image/jpeg" }], isError: false, timestamp: 2 },
    ];
    const wire = toWireMessages("", messages);
    const last = wire[wire.length - 1] as { role: string; content: Array<{ type: string }> };
    expect(last.role).toBe("user");
    expect(last.content[0]?.type).toBe("image_url");
  });
});
