/**
 * 设置页通用小件（Row / Field / Toggle / Dropdown）：设置壳及各设置页面共用。
 */
import { useId, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePopover } from "../lib/popover";

export function Row({ label, hint, control }: { label: ReactNode; hint?: ReactNode; control?: ReactNode }): ReactNode {
  return (
    <div className="srow">
      <div className="slab">
        <b>{label}</b>
        {hint ? <span>{hint}</span> : null}
      </div>
      {control ? <div className="sctl">{control}</div> : null}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <label className="sfield">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Toggle({ checked, onChange, title }: { checked: boolean; onChange: (v: boolean) => void; title?: string }): ReactNode {
  return (
    <label className="tg" title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i />
    </label>
  );
}

export function ChevDown(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function Dropdown<T extends string>({ value, options, onChange, className }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; className?: string }): ReactNode {
  const ddId = useId();
  const pop = usePopover(`settings:dd:${ddId}`);
  const btnRef = useRef<HTMLButtonElement>(null);
  const cur = options.find((o) => o.value === value) ?? options[0];
  // portal 到 body 并按触发按钮定位：卡片 overflow:hidden 不再裁剪菜单
  const rect = pop.open ? btnRef.current?.getBoundingClientRect() : undefined;
  // 界面字号缩放（html zoom）下 getBoundingClientRect 已是设备像素，直接用它即可
  const below = rect ? rect.bottom + 4 + Math.min(options.length * 30 + 8, 260) <= window.innerHeight : true;
  return (
    <div className={`sdd ${pop.open ? "open" : ""}`} data-popover-root>
      <button ref={btnRef} type="button" className={`sel ${className ?? ""}`} data-popover-trigger onClick={() => pop.toggle()}>
        <span className="v">{cur?.label ?? ""}</span>
        <span className="cv">
          <ChevDown />
        </span>
      </button>
      {pop.open && rect
        ? createPortal(
            <div
              className="sdd-menu"
              style={{
                position: "fixed",
                left: Math.max(8, Math.min(rect.left, window.innerWidth - 168)),
                top: below ? rect.bottom + 4 : undefined,
                bottom: below ? undefined : window.innerHeight - rect.top + 4,
                maxHeight: below ? Math.min(260, window.innerHeight - rect.bottom - 12) : Math.min(260, rect.top - 12),
                minWidth: rect.width,
              }}
            >
              {options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={`sdd-item ${o.value === value ? "on" : ""}`}
                  onClick={() => {
                    onChange(o.value);
                    pop.close();
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
