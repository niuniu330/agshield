/**
 * 界面偏好（字号 / 显示开关 / 时间格式 / 启动页 / 默认包）：localStorage 持久化，不走后端。
 *
 * 唯一归属：读默认值、夹取范围（字号 12–18、右栏宽 260–640、左栏宽 240–480、精度 0/1/2）、布尔 "on"/"off" 编码、
 * 旧版本裸 `localStorage.getItem("agri.ui.…")` 的键名与格式。调用方只面对有类型的 getter/setter。
 */
import { z } from "zod";

const STARTUP = ["home", "last", "new"] as const;
const TIME_FORMAT = ["relative", "absolute"] as const;
const SENSOR_PRECISION = ["0", "1", "2"] as const;

export interface UiPreferences {
  startup: (typeof STARTUP)[number];
  /** 默认作物技能包 id；空字符串 = 跟随内置包。 */
  defaultPack: string;
  uiSize: number;
  showReasoning: boolean;
  sensorPrecision: 0 | 1 | 2;
  timeFormat: (typeof TIME_FORMAT)[number];
  paneWidth: number;
  sideWidth: number;
}

export const UI_PREF_LIMITS = {
  uiSize: { min: 12, max: 18, fallback: 14 },
  paneWidth: { min: 260, max: 640, fallback: 300 },
  sideWidth: { min: 240, max: 480, fallback: 274 },
} as const;

function clamp(key: keyof typeof UI_PREF_LIMITS, raw: unknown): number {
  const { min, max, fallback } = UI_PREF_LIMITS[key];
  const value = raw == null ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

// 旧版存储键均为 agri.ui.<偏好名>。解析器同时约束默认值、合法值和返回类型。
const startup = z.enum(STARTUP).catch("home");
const timeFormat = z.enum(TIME_FORMAT).catch("relative");
const precision = z.enum(SENSOR_PRECISION).catch("1");
const parse: { [K in keyof UiPreferences]: (raw: string | null) => UiPreferences[K] } = {
  startup: (raw) => startup.parse(raw),
  defaultPack: (raw) => raw ?? "",
  uiSize: (raw) => clamp("uiSize", raw),
  showReasoning: (raw) => raw !== "off",
  sensorPrecision: (raw) => Number(precision.parse(raw)) as UiPreferences["sensorPrecision"],
  timeFormat: (raw) => timeFormat.parse(raw),
  paneWidth: (raw) => clamp("paneWidth", raw),
  sideWidth: (raw) => clamp("sideWidth", raw),
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike {
  try {
    return localStorage;
  } catch {
    return {
      getItem: () => null,
      setItem: () => undefined,
    };
  }
}

export function createUiPrefs(storage: StorageLike = defaultStorage()) {
  return {
    get<K extends keyof UiPreferences>(key: K): UiPreferences[K] {
      let raw: string | null = null;
      try {
        raw = storage.getItem(`agri.ui.${key}`);
      } catch {
        // 受限环境使用默认值
      }
      return parse[key](raw);
    },
    set<K extends keyof UiPreferences>(key: K, value: UiPreferences[K]): void {
      let raw = String(value);
      if (key === "showReasoning") raw = value ? "on" : "off";
      if (key === "uiSize" || key === "sideWidth" || key === "paneWidth") raw = String(clamp(key, value));
      try {
        storage.setItem(`agri.ui.${key}`, raw);
      } catch {
        // 受限环境忽略持久化失败
      }
    },
  };
}
