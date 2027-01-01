/** ui-prefs：有类型界面偏好（默认值、夹取、旧键兼容、空存储安全）。 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createUiPrefs, UI_PREF_LIMITS } from "../src/ui-prefs.js";

function memStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe("createUiPrefs", () => {
  it("空存储返回默认值", () => {
    const prefs = createUiPrefs(memStorage());
    expect(prefs.get("startup")).toBe("home");
    expect(prefs.get("defaultPack")).toBe("");
    expect(prefs.get("uiSize")).toBe(14);
    expect(prefs.get("showReasoning")).toBe(true);
    expect(prefs.get("sensorPrecision")).toBe(1);
    expect(prefs.get("timeFormat")).toBe("relative");
    expect(prefs.get("paneWidth")).toBe(300);
    expect(prefs.get("sideWidth")).toBe(274);
  });

  it("旧 localStorage 键名/格式可读，坏值回落默认值", () => {
    const prefs = createUiPrefs(
      memStorage({
        "agri.ui.startup": "wat",
        "agri.ui.defaultPack": "pack_x",
        "agri.ui.uiSize": "99",
        "agri.ui.showReasoning": "off",
        "agri.ui.sensorPrecision": "2",
        "agri.ui.timeFormat": "absolute",
        "agri.ui.paneWidth": "10",
      }),
    );
    expect(prefs.get("startup")).toBe("home");
    expect(prefs.get("defaultPack")).toBe("pack_x");
    expect(prefs.get("uiSize")).toBe(UI_PREF_LIMITS.uiSize.max);
    expect(prefs.get("showReasoning")).toBe(false);
    expect(prefs.get("sensorPrecision")).toBe(2);
    expect(prefs.get("timeFormat")).toBe("absolute");
    expect(prefs.get("paneWidth")).toBe(UI_PREF_LIMITS.paneWidth.min);
  });

  it("set 写入编码并夹取范围（布尔 on/off、字号 12–18、右栏宽 260–640、左栏宽 240–480）", () => {
    const storage = memStorage();
    const prefs = createUiPrefs(storage);
    prefs.set("showReasoning", false);
    prefs.set("uiSize", 999);
    prefs.set("paneWidth", 1);
    prefs.set("sideWidth", 9999);
    prefs.set("sensorPrecision", 0);
    prefs.set("timeFormat", "absolute");
    prefs.set("startup", "new");
    expect(storage.data.get("agri.ui.showReasoning")).toBe("off");
    expect(storage.data.get("agri.ui.uiSize")).toBe("18");
    expect(storage.data.get("agri.ui.paneWidth")).toBe("260");
    expect(storage.data.get("agri.ui.sideWidth")).toBe("480");
    expect(prefs.get("sensorPrecision")).toBe(0);
    expect(prefs.get("timeFormat")).toBe("absolute");
    expect(prefs.get("startup")).toBe("new");
  });

  it("存储抛错时读回默认值且写入不抛错", () => {
    const throwing = {
      getItem: (): string => {
        throw new Error("blocked");
      },
      setItem: (): void => {
        throw new Error("blocked");
      },
    };
    const prefs = createUiPrefs(throwing);
    expect(prefs.get("uiSize")).toBe(14);
    expect(() => prefs.set("uiSize", 16)).not.toThrow();
  });
});

it("d36fc6a · 33d4fb0 · 任意旧存储读取和写入都夹在允许区间，重复读写幂等", () => {
  fc.assert(fc.property(fc.constantFrom("paneWidth", "sideWidth", "uiSize"), fc.double(), fc.string(), fc.boolean(), (key, n, raw, flag) => {
    const storage = memStorage({ ["agri.ui." + key]: raw });
    const prefs = createUiPrefs(storage);
    const { min, max, fallback } = UI_PREF_LIMITS[key];
    const expected = (x: number) => Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : fallback;
    expect(prefs.get(key)).toBe(expected(Number(raw)));
    prefs.set(key, n);
    expect(prefs.get(key)).toBe(expected(n));
    prefs.set(key, prefs.get(key));
    expect(prefs.get(key)).toBe(expected(n));
    prefs.set("showReasoning", flag);
    expect(storage.data.get("agri.ui.showReasoning")).toBe(flag ? "on" : "off");
    expect(prefs.get("showReasoning")).toBe(flag);
  }));
});
