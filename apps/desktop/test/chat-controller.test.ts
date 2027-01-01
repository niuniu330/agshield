/** 聊天发送 / 排队控制器：注入内存 transport 与手动时钟，覆盖排队、失败重试、首条建会话回滚与草稿恢复。 */
import { describe, expect, it, vi } from "vitest";
import { createChatController, type ChatContext, type ChatTransport, type Draft } from "../src/renderer/chat-controller.js";

function harness(over: { ctx?: Partial<ChatContext>; transport?: Partial<ChatTransport> } = {}) {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let seq = 1;
  const calls: string[] = [];
  let ctx: ChatContext = {
    activeSessionId: "s1",
    draftWorkspaceId: null,
    draftPackId: "builtin-rice",
    modelConfigured: true,
    statusOf: () => "idle",
    ...over.ctx,
  };
  const transport: ChatTransport = {
    createSession: vi.fn(async () => ({ id: "s_new" })),
    sendMessage: vi.fn(async () => ({ turnId: "t1" })),
    deleteSession: vi.fn(async () => undefined),
    ...over.transport,
  };
  const controller = createChatController({
    transport,
    getContext: () => ctx,
    openSession: async (id) => {
      calls.push(`open:${id}`);
      ctx = { ...ctx, activeSessionId: id };
    },
    onSessionRollback: (id) => calls.push(`rollback:${id}`),
    refreshSessions: () => calls.push("refresh"),
    openSettings: (page) => calls.push(`settings:${page}`),
    showToast: (msg) => calls.push(`toast:${msg}`),
    onChange: () => undefined,
    now: () => 1000 + seq,
    setTimeout: (fn, ms) => {
      const id = seq++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
    pickImages: vi.fn(async () => ({ assets: [], errors: [] })),
    ingestFiles: vi.fn(async () => ({ assets: [], errors: [] })),
  });
  const setStatus = (status: "idle" | "streaming" | "error", sessionId = "s1") => {
    ctx = { ...ctx, statusOf: (id) => (id === sessionId ? status : ctx.statusOf(id)) };
    controller.onStatus(sessionId, status);
  };
  const runTimers = async (ms?: number) => {
    for (const [id, t] of timers) {
      if (ms !== undefined && t.ms !== ms) continue;
      timers.delete(id);
      t.fn();
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  return { controller, transport, calls, setStatus, runTimers, timers, getCtx: () => ctx };
}

const draft = (text: string, attachments: Draft["attachments"] = []): Draft => ({ text, attachments });

describe("chat controller", () => {
  it("运行中提交入队并清草稿；idle 后延迟自动发送队首", async () => {
    const h = harness({ ctx: { statusOf: () => "streaming" } });
    h.controller.updateDraft("s1", draft("草稿"));
    const queued = await h.controller.submit("排队消息", [], { draftKey: "s1", fromComposer: true });
    expect(queued).toEqual({ status: "queued" });
    expect(h.controller.snapshot().drafts.s1).toBeUndefined();
    expect(h.controller.snapshot().queues.s1?.map((q) => q.text)).toEqual(["排队消息"]);
    expect(h.transport.sendMessage).not.toHaveBeenCalled();

    h.setStatus("idle");
    await h.runTimers(500);
    expect(h.transport.sendMessage).toHaveBeenCalledWith({ sessionId: "s1", text: "排队消息", assetIds: [] });
    expect(h.controller.snapshot().queues.s1).toEqual([]);
  });

  it("队列发送失败回到队首并暂停；重试后恢复自动发送", async () => {
    const h = harness({ ctx: { statusOf: () => "streaming" } });
    await h.controller.submit("失败消息", [], {});
    expect(h.controller.snapshot().queues.s1).toHaveLength(1);
    (h.transport.sendMessage as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    h.setStatus("idle");
    await h.runTimers(500);
    const failed = h.controller.snapshot().queues.s1?.[0];
    expect(failed?.failed).toBe(true);
    expect(h.calls).toContain("toast:boom");

    h.controller.retryQueued("s1");
    expect(h.controller.snapshot().queues.s1?.[0]?.failed).toBe(false);
    await h.runTimers(500);
    expect(h.transport.sendMessage).toHaveBeenCalledTimes(2);
    expect(h.controller.snapshot().queues.s1).toEqual([]);
  });

  it("首条消息建会话后发送失败：回滚会话并恢复草稿", async () => {
    const h = harness({
      ctx: { activeSessionId: null },
      transport: { sendMessage: vi.fn(async () => { throw new Error("send failed"); }) },
    });
    h.controller.addDraftAttachment("", { assetId: "a1", mimeType: "image/jpeg", kind: "image" });
    h.controller.updateDraft("", draft("看图", [{ assetId: "a1", mimeType: "image/jpeg", kind: "image" }]));
    const res = await h.controller.submit("看图", ["a1"], { draftKey: "", fromComposer: true });
    expect(res).toEqual({ status: "error", error: "send failed" });
    expect(h.transport.createSession).toHaveBeenCalledWith({ workspaceId: null, cropPackId: "builtin-rice" });
    expect(h.calls).toContain("open:s_new");
    expect(h.transport.deleteSession).toHaveBeenCalledWith("s_new");
    expect(h.calls).toContain("rollback:s_new");
    expect(h.controller.snapshot().drafts[""]).toEqual(draft("看图", [{ assetId: "a1", mimeType: "image/jpeg", kind: "image" }]));
  });

  it("未配置模型时打开设置且不清草稿", async () => {
    const h = harness({ ctx: { modelConfigured: false } });
    h.controller.updateDraft("s1", draft("保留"));
    const res = await h.controller.submit("保留", [], { draftKey: "s1", fromComposer: true });
    expect(res).toEqual({ status: "blocked" });
    expect(h.calls).toContain("settings:model");
    expect(h.controller.snapshot().drafts.s1?.text).toBe("保留");
    expect(h.transport.sendMessage).not.toHaveBeenCalled();
  });
});
