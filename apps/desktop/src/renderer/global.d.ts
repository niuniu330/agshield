import type { PickedImageResult } from "@agri/domain";

/** preload 暴露面的类型（票 02 Q6 四件 + 无边框窗口系统控制）。 */
export interface AgriPreload {
  pickImage(): Promise<PickedImageResult[]>;
  onServicePort(): void;
  revealUserData(): Promise<void>;
  winControl(cmd: "minimize" | "maximize" | "close"): void;
  onWinState(cb: (state: { maximized: boolean }) => void): () => void;
  /** 界面字号 → webFrame.setZoomFactor（原生缩放，设置页外观调用）。 */
  setUiSize(size: number): void;
}

declare global {
  interface Window {
    agri: AgriPreload;
  }
}

export {};
