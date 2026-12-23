/**
 * 应用壳（原型 1:1）：左栏 + 中栏/内容区整页 + 右栏，设置全窗口、浮层、快捷键。
 * 事件接线：boot 后订阅 rows/status/usage/agent/mcp/tool.confirm/detector。
 */
import React, { useEffect } from "react";
import { useStore } from "./store";
import { connect, onEvent } from "./rpc";
import { Sidebar } from "./components/Sidebar";
import { Chat } from "./components/Chat";
import { RightPane } from "./components/RightPane";
import { Settings } from "./components/Settings";
import { MarketView } from "./components/MarketView";
import { KbView } from "./components/KbView";
import { Flyouts } from "./components/Flyouts";
import { ConfirmCards } from "./components/ConfirmCards";

function applyTheme(theme: "light" | "dark" | "system") {
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export default function App(): React.ReactNode {
  const booted = useStore((s) => s.booted);
  const settings = useStore((s) => s.settings);
  const view = useStore((s) => s.view);
  const paneCollapsed = useStore((s) => s.paneCollapsed);
  const toast = useStore((s) => s.toast);
  const handleEvent = useStore((s) => s.handleEvent);

  useEffect(() => {
    void (async () => {
      await connect();
      onEvent((evt) => handleEvent(evt));
      await useStore.getState().boot();
    })();
    const timer = setInterval(() => {
      if (useStore.getState().sensorLive !== null) {
        void useStore.getState().refreshSensor();
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [handleEvent]);

  useEffect(() => {
    if (settings?.theme) applyTheme(settings.theme);
  }, [settings?.theme]);

  // 界面字号（外观页可调，localStorage 持久化）
  useEffect(() => {
    const v = Number(localStorage.getItem("agri.ui.uiSize") ?? "14");
    document.documentElement.style.zoom = String(Math.min(18, Math.max(12, Number.isFinite(v) ? v : 14)) / 14);
  }, []);

  // 全局快捷键（票 22 收口清单：Ctrl+N/K/B/U/, + Escape）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = useStore.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        s.setView("chat");
        s.setFlyout("session");
      } else if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        s.openSettings("appearance");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        s.pingSessionSearch();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        s.togglePane();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u") {
        e.preventDefault();
        window.agri.pickImage().then((picked) => {
          for (const p of picked) {
            s.addAttachment({ assetId: p.assetId, mimeType: p.mimeType, kind: "image", detection: p.detection });
          }
        }).catch(() => undefined);
      } else if (e.key === "Escape") {
        if (s.settingsOpen) s.closeSettings();
        else if (s.flyout) s.setFlyout(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (!booted) {
    return <div className="h-full grid place-items-center" style={{ color: "var(--fg-2)", fontSize: 13 }}>正在启动…</div>;
  }

  return (
    <div className="app">
      <Sidebar />
      {view === "chat" && <Chat />}
      {view === "chat" && !paneCollapsed && <RightPane />}
      <MarketView />
      <KbView />
      <Flyouts />
      <Settings />
      <ConfirmCards />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
