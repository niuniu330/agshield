/**
 * 数据目录布局（票 08：一切数据在 app.getPath('userData')）。
 * 资产按 sha256 前两位分层（MAX_PATH 处置，票 02 Q9）。
 */
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";

export interface AppDirs {
  root: string;
  assets: string;
  thumbs: string;
  packs: string;
  logs: string;
  exports: string;
  db: string;
  settings: string;
  frame: string;
  appAssets: string;
}

export function resolveDirs(userDataDir: string, appAssetsDir: string): AppDirs {
  const root = userDataDir;
  const assets = path.join(root, "assets");
  const thumbs = path.join(root, "assets-thumbs");
  const packs = path.join(root, "packs");
  const logs = path.join(root, "logs");
  const exportsDir = path.join(root, "exports");
  for (const d of [root, assets, thumbs, packs, logs, exportsDir]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
  return {
    root,
    assets,
    thumbs,
    packs,
    logs,
    exports: exportsDir,
    db: path.join(root, "agri.db"),
    settings: path.join(root, "settings.json"),
    frame: path.join(root, "camera-frame.png"),
    appAssets: appAssetsDir,
  };
}

/** sha256 → 分层子目录（ab/deadbeef…）。 */
export function shardDir(assetsDir: string, sha256: string): string {
  return path.join(assetsDir, sha256.slice(0, 2));
}
