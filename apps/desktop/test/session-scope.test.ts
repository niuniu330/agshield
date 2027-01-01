/** 会话作用域 module：打开 / 遗忘 / 回滚 / 状态与用量事件统一维护 bySession / memCards / focusTurn。 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ConversationRow } from "@agri/domain";
import {
  emptySessionScope,
  memCardKey,
  scopeClearFocus,
  scopeForget,
  scopeOpen,
  scopeRows,
  scopeSetMemCard,
  scopeStatus,
  scopeUsage,
} from "../src/renderer/session-scope.js";

const userRow = (rowId: number, text: string): ConversationRow => ({ kind: "userInput", rowId, turnId: "t1", createdAt: rowId, text, assetIds: [] });

describe("session-scope", () => {
  it("scopeOpen 写入 rows/status/usage，以持久化记录重置该会话确认卡，其余会话不受影响", () => {
    let state = emptySessionScope();
    state = scopeSetMemCard(state, "s1", 1, "saved");
    state = scopeSetMemCard(state, "s2", 1, "dismissed");
    state = scopeOpen(
      state,
      "s2",
      { rows: [userRow(1, "新内容")], status: "idle", lastUsage: { promptTokens: 10, contextWindow: 128000 }, memoryCards: { 1: "saved" } },
      { latest: true, turnId: "t1" },
    );
    expect(state.memCards[memCardKey("s1", 1)]).toBe("saved");
    expect(state.memCards[memCardKey("s2", 1)]).toBe("saved");
    expect(state.bySession.s2).toEqual({ rows: [userRow(1, "新内容")], status: "idle", usage: { promptTokens: 10, contextWindow: 128000 } });
    expect(state.focusTurn).toEqual({ id: "t1" });
  });

  it("scopeOpen 非 latest 时不改焦点回合；status 缺省保留旧值", () => {
    let state = scopeSetMemCard(emptySessionScope(), "s1", 1, "saved");
    state = { ...state, bySession: { s1: { rows: [], status: "streaming" } }, focusTurn: { id: "t9" } };
    state = scopeOpen(state, "s1", { rows: [] }, { latest: false });
    expect(state.focusTurn).toEqual({ id: "t9" });
    expect(state.bySession.s1?.status).toBe("streaming");
  });

  it("scopeForget 一次清掉 bySession 与所有带会话前缀的确认卡；active 被删时清空 active 与焦点", () => {
    let state = emptySessionScope();
    state = scopeOpen(state, "s1", { rows: [], status: "idle" }, { latest: true, turnId: "t1" });
    state = scopeOpen(state, "s2", { rows: [], status: "idle" }, { latest: true, turnId: "t2" });
    state = scopeSetMemCard(state, "s1", 0, "saved");
    state = scopeSetMemCard(state, "s1", 2, "dismissed");
    state = scopeSetMemCard(state, "s2", 0, "saved");

    const out = scopeForget(state, ["s1"], "s1");
    expect(out.activeSessionId).toBeNull();
    expect(out.state.focusTurn).toBeNull();
    expect(out.state.bySession.s1).toBeUndefined();
    expect(out.state.bySession.s2).toBeDefined();
    expect(Object.keys(out.state.memCards)).toEqual(["s2:0"]);

    const keep = scopeForget(out.state, ["s2", "missing"], "s2");
    expect(Object.keys(keep.state.bySession)).toEqual([]);
    expect(Object.keys(keep.state.memCards)).toEqual([]);
  });

  it("行增量/快照、状态、用量按会话落到同一本字典；清焦点无变化时返回原引用", () => {
    let state = emptySessionScope();
    state = scopeRows(state, "s1", { mode: "deltas", deltas: [{ op: "appended", row: userRow(1, "你好") }] });
    expect(state.bySession.s1?.rows).toHaveLength(1);
    state = scopeRows(state, "s1", { mode: "snapshot", rows: [] });
    expect(state.bySession.s1?.rows).toEqual([]);
    state = scopeStatus(state, "s1", "streaming");
    state = scopeUsage(state, "s1", { promptTokens: 5, contextWindow: 64000 });
    expect(state.bySession.s1).toMatchObject({ status: "streaming", usage: { promptTokens: 5, contextWindow: 64000 } });

    const cleared = scopeClearFocus(state);
    expect(cleared).toBe(state);
    const withFocus = { ...state, focusTurn: { id: "t1" } };
    expect(scopeClearFocus(withFocus).focusTurn).toBeNull();
  });
});

it("957b793 · 重开和级联遗忘仅替换对应会话的行、焦点和确认卡，即使会话名共享前缀", () => {
  fc.assert(fc.property(fc.uuid(), fc.nat(), fc.boolean(), (id, rowId, latest) => {
    const sibling = id + ":other";
    let state = scopeOpen(emptySessionScope(), sibling, { rows: [userRow(rowId, "old")] }, { latest: true, turnId: "old" });
    state = scopeSetMemCard(state, sibling, rowId, "saved");
    state = scopeOpen(state, id, { rows: [userRow(rowId, "new")], memoryCards: { [rowId]: "dismissed" } }, { latest, turnId: "new" });
    expect(state.focusTurn?.id).toBe(latest ? "new" : "old");
    expect(state.memCards[memCardKey(sibling, rowId)]).toBe("saved");
    const out = scopeForget(state, [id, id], latest ? id : sibling);
    expect(out.activeSessionId).toBe(latest ? null : sibling);
    expect(out.state.memCards).toEqual({ [memCardKey(sibling, rowId)]: "saved" });
    expect(out.state.bySession).toEqual({ [sibling]: state.bySession[sibling] });
    expect(scopeForget(out.state, [sibling], sibling).state).toEqual(emptySessionScope());
  }));
});
