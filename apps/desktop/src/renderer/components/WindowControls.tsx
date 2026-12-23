/**
 * 无边框窗口的系统控制（原型 win-dots，参照 ZCode DesktopWindowControls）：
 * 独立组件，挂在「当前拥有标题栏段的面板」右端——chat 右栏 / 右栏收起时的中栏 /
 * 市场与知识库整页 / 设置页。最大化状态订阅 + 挂载时拉一次初态。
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
        <svg width="13" height="13" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M5 12h14" /></svg>
      </button>
      <button className="icon-btn" title={maximized ? "还原" : "最大化"} onClick={() => window.agri.winControl("maximize")}>
        {maximized ? (
          <svg width="13" height="13" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none">
            <rect x="8" y="4" width="12" height="12" />
            <path d="M4 8v12h12" />
          </svg>
        ) : (
          <svg width="13" height="13" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none"><rect x="6" y="6" width="12" height="12" /></svg>
        )}
      </button>
      <button className="icon-btn close" title="关闭" onClick={() => window.agri.winControl("close")}>
        <svg width="13" height="13" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </div>
  );
}
