/**
 * 无边框窗口的系统控制（参照 ZCode DesktopWindowControls）：
 * 全窗口唯一实例，由 App 壳固定渲染在窗口右上角（.win-dots position:fixed），
 * 不随视图/面板切换而移动。最大化状态由 main 推送（win-state）。
 */
import React, { useEffect, useState } from "react";

export function WindowControls(): React.ReactNode {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    // 订阅 + 卸载时退订（preload 返回退订函数，防多次挂卸积累监听器）
    const off = window.agri.onWinState((s) => setMaximized(s.maximized));
    return off;
  }, []);
  return (
    <div className="win-dots">
      <button className="icon-btn" title="最小化" onClick={() => window.agri.winControl("minimize")}>
        <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M5 12h14" /></svg>
      </button>
      <button className="icon-btn" title={maximized ? "还原" : "最大化"} onClick={() => window.agri.winControl("maximize")}>
        {maximized ? (
          <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none">
            <rect x="8" y="4" width="12" height="12" />
            <path d="M4 8v12h12" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none"><rect x="6" y="6" width="12" height="12" /></svg>
        )}
      </button>
      <button className="icon-btn close" title="关闭" onClick={() => window.agri.winControl("close")}>
        <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </div>
  );
}
