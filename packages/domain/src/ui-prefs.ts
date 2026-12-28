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

const DEFAULTS: UiPreferences = {
  startup: "home",
  defaultPack: "",
  uiSize: 14,
  showReasoning: true,
  sensorPrecision: 1,
  timeFormat: "relative",
  paneWidth: 300,
  sideWidth: 274,
};

const STARTUP_SCHEMA = z.enum(STARTUP);
const TIME_FORMAT_SCHEMA = z.enum(TIME_FORMAT);
const SENSOR_PRECISION_SCHEMA = z.enum(SENSOR_PRECISION);

export const UI_PREF_LIMITS = {
  uiSize: { min: 12, max: 18, fallback: 14 },
  paneWidth: { min: 260, max: 640, fallback: 300 },
  sideWidth: { min: 240, max: 480, fallback: 274 },
} as const;

function clamp(v: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/** 存储键（含旧键名，兼容已写入 localStorage 的用户数据）。 */
const STORAGE_KEYS: Record<keyof UiPreferences, string> = {
  startup: "agri.ui.startup",
  defaultPack: "agri.ui.defaultPack",
  uiSize: "agri.ui.uiSize",
  showReasoning: "agri.ui.showReasoning",
  sensorPrecision: "agri.ui.sensorPrecision",
  timeFormat: "agri.ui.timeFormat",
  paneWidth: "agri.ui.paneWidth",
  sideWidth: "agri.ui.sideWidth",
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

/** 读取 + 解析 + 夹取一条偏好：authoritative 的唯一实现（getter 与测试同一条路径）。 */
function readPref<K extends keyof UiPreferences>(storage: StorageLike, key: K): UiPreferences[K] {
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEYS[key]);
  } catch {
    raw = null;
  }
  switch (key) {
    case "startup": {
      const parsed = STARTUP_SCHEMA.safeParse(raw);
      return (parsed.success ? parsed.data : DEFAULTS.startup) as UiPreferences[K];
    }
    case "defaultPack":
      return (raw ?? DEFAULTS.defaultPack) as UiPreferences[K];
    case "uiSize": {
      const v = raw === null ? NaN : Number(raw);
      return clamp(v, UI_PREF_LIMITS.uiSize.min, UI_PREF_LIMITS.uiSize.max, DEFAULTS.uiSize) as UiPreferences[K];
    }
    case "showReasoning":
      return (raw === "on" ? true : raw === "off" ? false : DEFAULTS.showReasoning) as UiPreferences[K];
    case "sensorPrecision": {
      const parsed = SENSOR_PRECISION_SCHEMA.safeParse(raw);
      return (parsed.success ? Number(parsed.data) : DEFAULTS.sensorPrecision) as UiPreferences[K];
    }
    case "timeFormat": {
      const parsed = TIME_FORMAT_SCHEMA.safeParse(raw);
      return (parsed.success ? parsed.data : DEFAULTS.timeFormat) as UiPreferences[K];
    }
    case "paneWidth": {
      const v = raw === null ? NaN : Number(raw);
      return clamp(v, UI_PREF_LIMITS.paneWidth.min, UI_PREF_LIMITS.paneWidth.max, DEFAULTS.paneWidth) as UiPreferences[K];
    }
    case "sideWidth": {
      const v = raw === null ? NaN : Number(raw);
      return clamp(v, UI_PREF_LIMITS.sideWidth.min, UI_PREF_LIMITS.sideWidth.max, DEFAULTS.sideWidth) as UiPreferences[K];
    }
    default:
      return DEFAULTS[key];
  }
}

function writePref<K extends keyof UiPreferences>(storage: StorageLike, key: K, value: UiPreferences[K]): void {
  let raw: string;
  switch (key) {
    case "uiSize":
      raw = String(clamp(Number(value), UI_PREF_LIMITS.uiSize.min, UI_PREF_LIMITS.uiSize.max, DEFAULTS.uiSize));
      break;
    case "paneWidth":
      raw = String(clamp(Number(value), UI_PREF_LIMITS.paneWidth.min, UI_PREF_LIMITS.paneWidth.max, DEFAULTS.paneWidth));
      break;
    case "sideWidth":
      raw = String(clamp(Number(value), UI_PREF_LIMITS.sideWidth.min, UI_PREF_LIMITS.sideWidth.max, DEFAULTS.sideWidth));
      break;
    case "showReasoning":
      raw = value ? "on" : "off";
      break;
    default:
      raw = String(value);
  }
  try {
    storage.setItem(STORAGE_KEYS[key], raw);
  } catch {
    /* 忽略持久化失败 */
  }
}

export function createUiPrefs(storage: StorageLike = defaultStorage()): {
  get<K extends keyof UiPreferences>(key: K): UiPreferences[K];
  set<K extends keyof UiPreferences>(key: K, value: UiPreferences[K]): void;
} {
  return {
    get: (key) => readPref(storage, key),
    set: (key, value) => writePref(storage, key, value),
  };
}
