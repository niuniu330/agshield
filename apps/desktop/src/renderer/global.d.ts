/** preload 暴露面的类型（票 02 Q6 四件 + 无边框窗口系统控制）。 */
export interface AgriPreload {
  pickImage(): Promise<
    Array<{ assetId: string; mimeType: string; width?: number; height?: number; sizeBytes: number; detection?: { boxes: number } }>
  >;
  onServicePort(): void;
  revealUserData(): Promise<void>;
  appMeta(): Promise<{ version: string; platform: string; protocolVersion: number; dataDir: string }>;
  winControl(cmd: "minimize" | "maximize" | "close"): void;
  onWinState(cb: (state: { maximized: boolean }) => void): () => void;
}

declare global {
  interface Window {
    agri: AgriPreload;
  }
}

export {};
