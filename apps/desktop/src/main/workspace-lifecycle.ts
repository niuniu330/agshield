/**
 * 工作区生命周期 module（main，ADR-0020）：删除工作区的全部连带后果的唯一归属。
 * 编排顺序：先关闭运行时会话（失败不阻塞本地删除）→ 回收工作区设备配置行 → 删除存储数据。
 */
import type { SessionStore } from "./session-store.js";
import type { SettingsModule } from "./settings-module.js";

export interface WorkspaceLifecycleDeps {
  store: Pick<SessionStore, "workspaceExists" | "workspaceSessionIds" | "deleteWorkspace">;
  settings: Pick<SettingsModule, "removeWorkspaceDeviceRows">;
  closeSession(sessionId: string): Promise<void>;
}

export interface WorkspaceLifecycle {
  /** 删除工作区及其会话、记忆、设备配置；不存在时抛出。 */
  delete(id: string): Promise<void>;
}

export function createWorkspaceLifecycle(deps: WorkspaceLifecycleDeps): WorkspaceLifecycle {
  return {
    async delete(id) {
      if (!deps.store.workspaceExists(id)) throw new Error("工作区不存在或已删除");
      for (const sid of deps.store.workspaceSessionIds(id)) {
        // 关闭运行时失败（agent 未就绪/崩溃）不阻塞本地数据删除，与会话删除一致
        await deps.closeSession(sid).catch(() => undefined);
      }
      // 票 43：删除工作区连带删设备配置；settings module 负责回收设备连接
      await deps.settings.removeWorkspaceDeviceRows(id);
      deps.store.deleteWorkspace(id);
    },
  };
}
