/**
 * 应用壳（原型 1:1）：左栏 + 中栏/内容区整页 + 右栏，设置模态框、浮层、快捷键。
 * 事件接线：boot 后订阅 rows/status/usage/agent/mcp/tool.confirm/detector。
 */
import React, { lazy, Suspense, useEffect } from "react";
import { useStore, uiPrefs } from "./store";
import { connect, onEvent, request } from "./rpc";
import { resolvePickedImages } from "./lib/assets";
import { Sidebar } from "./components/Sidebar";
import { Chat } from "./components/Chat";
import { Flyouts } from "./components/Flyouts";
import { WindowControls } from "./components/WindowControls";

// 首屏只装配左栏 + 中栏；右栏 / 设置 / 知识库 / 市场按需加载
const RightPane = lazy(() => import("./components/RightPane").then((m) => ({ default: m.RightPane })));
const Settings = lazy(() => import("./components/Settings").then((m) => ({ default: m.Settings })));
const MarketView = lazy(() => import("./components/MarketView").then((m) => ({ default: m.MarketView })));
const KbView = lazy(() => import("./components/KbView").then((m) => ({ default: m.KbView })));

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
      const st = useStore.getState();
      const startup = uiPrefs.get("startup");
      if (startup === "new") {
        st.startNewSession();
      } else if (startup === "last") {
        const last = [...st.sessions].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (last) await st.openSession(last.id);
      }
    })();
  }, [handleEvent]);

  // 主题：与设置 schema 同步在首帧前应用（未配置时按系统，避免 light 默认闪屏/图标错位）；此后随设置变化更新
  applyTheme(settings?.theme ?? "system");
  useEffect(() => {
    if (settings?.theme) applyTheme(settings.theme);
  }, [settings?.theme]);

  // 界面字号：原生缩放（webFrame.setZoomFactor），避免 CSS zoom 的命中区/滚动条偏差
  useEffect(() => {
    window.agri.setUiSize(uiPrefs.get("uiSize"));
  }, []);

  // 全局快捷键（票 22 收口清单：Ctrl+N/K/B/U/, + Escape）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return;
      const key = e.key?.toLowerCase() ?? "";
      const s = useStore.getState();
      if ((e.ctrlKey || e.metaKey) && key === "n") {
        e.preventDefault();
        s.startNewSession();
      } else if ((e.ctrlKey || e.metaKey) && key === ",") {
        e.preventDefault();
        s.openSettings("appearance");
      } else if ((e.ctrlKey || e.metaKey) && key === "k") {
        e.preventDefault();
        s.pingSessionSearch();
      } else if ((e.ctrlKey || e.metaKey) && key === "b") {
        e.preventDefault();
        s.togglePane();
      } else if ((e.ctrlKey || e.metaKey) && key === "u") {
        e.preventDefault();
        window.agri
          .pickImage()
          .then(async (picked) => {
            const { assets, errors } = await resolvePickedImages(picked, (p) => request("asset.ingestImage", p));
            const key = useStore.getState().activeSessionId ?? "";
            for (const a of assets) {
              s.addDraftAttachment(key, { assetId: a.assetId, mimeType: a.mimeType, kind: "image" });
            }
            if (errors.length > 0) s.showToast(errors.join("；"));
          })
          .catch(() => undefined);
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
      <Suspense fallback={null}>
        {view === "chat" && <Chat />}
        {view === "chat" && !paneCollapsed && <RightPane />}
        <MarketView />
        <KbView />
        <Settings />
      </Suspense>
      <Flyouts />
      <WindowControls />
      <ConfirmDialog />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** 应用内确认框：不依赖 Electron 原生对话框（沙箱/失焦窗口下原生 confirm 可能不弹或恒返回 false）。 */
function ConfirmDialog(): React.ReactNode {
  const req = useStore((s) => s.confirmReq);
  const resolve = useStore((s) => s.resolveConfirm);
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        resolve(false);
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        resolve(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [req, resolve]);
  if (!req) return null;
  return (
    <div className="dlg-ov" onClick={() => resolve(false)}>
      <div className="dlg" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h4>请确认</h4>
        <div className="dlg-msg">{req.message}</div>
        <div className="dlg-act">
          <button className="bs" onClick={() => resolve(false)}>
            取消
          </button>
          <button className={`bp${req.danger ? " danger" : ""}`} autoFocus onClick={() => resolve(true)}>
            {req.okText}
          </button>
        </div>
      </div>
    </div>
  );
}
