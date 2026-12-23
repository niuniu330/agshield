/** 会诊成本门控确认卡（ADR-0007）：发起前需要用户确认。记忆确认卡在对话流内（票 34）。 */
import React from "react";
import { useStore } from "../store";
import { request } from "../rpc";

export function ConfirmCards(): React.ReactNode {
  const pendingConfirm = useStore((s) => s.pendingConfirm);
  if (!pendingConfirm) return null;
  return (
    <div className="confirm-mask">
      <div className="confirm-card">
        <h4>发起专家会诊？</h4>
        <p>agent 建议就以下问题发起会诊（三位专家独立分析，会产生多轮模型调用）：</p>
        <div className="quote">{String(pendingConfirm.args["focus"] ?? "")}</div>
        <div className="acts">
          <button
            className="bs"
            onClick={() => {
              void request("session.consultDecide", { sessionId: pendingConfirm.sessionId, toolCallId: pendingConfirm.toolCallId, approved: false });
              useStore.setState({ pendingConfirm: null });
            }}
          >
            取消
          </button>
          <button
            className="bp"
            onClick={() => {
              void request("session.consultDecide", { sessionId: pendingConfirm.sessionId, toolCallId: pendingConfirm.toolCallId, approved: true });
              useStore.setState({ pendingConfirm: null });
            }}
          >
            发起会诊
          </button>
        </div>
      </div>
    </div>
  );
}
