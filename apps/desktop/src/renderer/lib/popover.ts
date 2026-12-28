/**
 * 弹层（popover）module：唯一归属「哪个弹层开着 + 点外部/Escape 关闭 + 互斥」规则。
 *
 * interface：
 *   const pop = usePopover(id) → { open, toggle(), close(), setOpen(v) }
 * 实现：模块级单一 open id（渲染进程一窗一个），document 级 click / Escape 监听只挂一次。
 *
 * 约定（调用方必须知道的两条）：
 *   - 弹层根节点加 data-popover-root；触发按钮加 data-popover-trigger（这两类点击不触发全局关闭，
 *     由调用方自己 toggle/close）；
 *   - 打开一个弹层自动关掉当前打开的另一个——互斥是 module 契约，调用方不再手工清别的状态。
 */
import { useEffect, useState } from "react";

type Listener = (openId: string | null) => void;
const listeners = new Set<Listener>();
let currentId: string | null = null;

function emit(id: string | null): void {
  if (currentId === id) return;
  currentId = id;
  for (const l of listeners) l(id);
}

let docBound = false;
function bindDocumentOnce(): void {
  if (docBound || typeof document === "undefined") return;
  docBound = true;
  document.addEventListener("click", (e) => {
    if (!currentId) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-popover-root]") || target?.closest("[data-popover-trigger]")) return;
    emit(null);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && currentId) emit(null);
  });
}

export interface PopoverHandle {
  open: boolean;
  toggle(): void;
  close(): void;
  setOpen(open: boolean): void;
}

/** id 必须是本窗口内唯一的弹层身份（同一组件多个弹层用不同常量；列表项用 useId()）。 */
export function usePopover(id: string): PopoverHandle {
  const [open, setOpenState] = useState(currentId === id);
  useEffect(() => {
    const l: Listener = (openId) => setOpenState(openId === id);
    listeners.add(l);
    bindDocumentOnce();
    return () => {
      listeners.delete(l);
      if (currentId === id) currentId = null;
    };
  }, [id]);
  return {
    open,
    toggle: () => emit(currentId === id ? null : id),
    close: () => {
      if (currentId === id) emit(null);
    },
    setOpen: (v) => {
      if (v) emit(id);
      else if (currentId === id) emit(null);
    },
  };
}
