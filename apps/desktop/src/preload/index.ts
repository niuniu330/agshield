/**
 * preload 暴露面（票 02 Q6）：只有四件；渲染层永远拿不到文件系统路径。
 * CJS 单文件 .cjs（沙箱 preload 不支持 ESM import）。
 *
 * 端口转移走 `window.postMessage(..., [port])` —— MessagePort 不能经 contextBridge 传递（zcode preload 实测注释）。
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agri", {
  /**
   * dialog.showOpenDialog → 存资产；返回逐文件结果（无路径、无字节）：
   * - ok：已按文件头识别 MIME 并入资产库；
   * - transcode：nativeImage 不解码的格式（WebP/BMP），渲染层用 canvas 转码后经 asset.ingestImage 回传；
   * - error：坏文件/改名文件，给出可读原因，由渲染层提示用户。
   */
  pickImage: (): Promise<
    Array<
      | { status: "ok"; assetId: string; mimeType: string; width?: number; height?: number; sizeBytes: number }
      | { status: "transcode"; name: string; mimeType: string; dataBase64: string }
      | { status: "error"; name: string; error: string }
    >
  > => ipcRenderer.invoke("pick-image"),
  /**
   * 请求主进程转移服务端口；端口经 `window.postMessage("agri-service-port", "*", [port])` 抵达页面。
   * 握手方向：渲染层就绪后**主动请求** —— did-finish-load 就转移会在 React 挂载前发出而丢失（实测踩坑）。
   */
  onServicePort: (): void => {
    ipcRenderer.on("service-port", (event) => {
      const [port] = event.ports;
      if (port) window.postMessage("agri-service-port", "*", [port]);
    });
    ipcRenderer.send("request-service-port");
  },
  /** 崩溃排查入口：打开数据目录。 */
  revealUserData: (): Promise<void> => ipcRenderer.invoke("reveal-user-data"),
  /**
   * 无边框窗口的系统控制（titleBarStyle:"hidden"，原型 win-dots 设计）：
   * minimize / maximize（还原切换）/ close；最大化状态经 onWinState 推送。
   */
  winControl: (cmd: "minimize" | "maximize" | "close"): void => {
    ipcRenderer.send("win-control", cmd);
  },
  onWinState: (cb: (state: { maximized: boolean }) => void): (() => void) => {
    // 返回退订函数：WindowControls 随折叠/视图切换频繁挂卸，不退订会积累监听器
    const listener = (_e: Electron.IpcRendererEvent, state: { maximized: boolean }): void => cb(state);
    ipcRenderer.on("win-state", listener);
    return () => {
      ipcRenderer.removeListener("win-state", listener);
    };
  },
  /** 静态元信息（版本/平台/协议版本/数据目录显示用字符串）。 */
  appMeta: (): Promise<{ version: string; platform: string; protocolVersion: number; dataDir: string }> => ipcRenderer.invoke("app-meta"),
});
