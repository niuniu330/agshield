/** PackStore：内置包集合/根扫描、knowledgePointer 校验、检索面收窄与内置卸载保护。 */
import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { packInfoSchema, type InstalledPack } from "@agri/domain";
import { resolveDirs, type AppDirs } from "../src/main/paths.js";
import { createPackStore, toPackInfo } from "../src/main/packs.js";

const tmp = mkdtempSync(path.join(tmpdir(), "agri-pack-store-test-"));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

let caseNo = 0;

function newDirs(): { dirs: AppDirs; builtinRoot: string } {
  caseNo += 1;
  const base = path.join(tmp, `case-${caseNo}`);
  const dirs = resolveDirs(path.join(base, "user"), path.join(base, "assets"));
  const builtinRoot = path.join(dirs.appAssets, "packs");
  mkdirSync(builtinRoot, { recursive: true });
  return { dirs, builtinRoot };
}

function writePack(dir: string, meta: Record<string, unknown>, withSkill = true): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "pack.json"), JSON.stringify(meta, null, 2), "utf8");
  if (!withSkill) return;
  const skillDir = path.join(dir, "skills", "diagnosis");
  mkdirSync(path.join(skillDir, "references"), { recursive: true });
  writeFileSync(
    path.join(skillDir, "SKILL.md"),
    `---\nname: ${String(meta.id ?? "pack")}-diagnosis\ndescription: 合成测试包的方法论说明。\n---\n\n# 方法论\n\n合成正文。\n`,
    "utf8",
  );
  writeFileSync(path.join(skillDir, "references", "checklist.md"), "- 检查项\n", "utf8");
}

function officialPack(id: string, pointer?: unknown): Record<string, unknown> {
  return {
    id,
    name: id,
    crop: "水稻",
    version: "1.0.0",
    official: true,
    license: "测试",
    description: "合成官方包",
    ...(pointer === undefined ? {} : { knowledgePointer: pointer }),
  };
}

function thirdPartyPack(id: string, pointer?: unknown): Record<string, unknown> {
  return {
    id,
    name: id,
    crop: "自定义",
    version: "0.1.0",
    official: false,
    license: "MIT",
    description: "合成第三方包",
    ...(pointer === undefined ? {} : { knowledgePointer: pointer }),
  };
}

describe("内置包集合与根目录扫描", () => {
  it("目录集合枚举 rice/wheat/maize 三内置包并解析各自 knowledgePointer", () => {
    const { dirs, builtinRoot } = newDirs();
    const dirsList = ["rice", "wheat", "maize"].map((crop) => {
      const dir = path.join(builtinRoot, crop);
      writePack(dir, officialPack(`builtin-${crop}`, crop));
      return dir;
    });
    const store = createPackStore(dirs, dirsList);
    expect(store.builtins().map((p) => p.id)).toEqual(["builtin-rice", "builtin-wheat", "builtin-maize"]);
    expect(store.builtins().map((p) => p.knowledgePointer)).toEqual(["rice", "wheat", "maize"]);
    expect(store.list().map((p) => p.id)).toEqual(["builtin-rice", "builtin-wheat", "builtin-maize"]);
    const wheat = store.byId("builtin-wheat");
    expect(wheat).toMatchObject({
      builtin: true,
      official: true,
      libraries: ["shared", "pack", "user-archive"],
      knowledgePointer: "wheat",
    });
    expect(wheat?.skills[0]?.name).toBe("builtin-wheat-diagnosis");
  });

  it("根目录扫描发现子目录内置包；缺失作物目录不报错且补齐后可见", () => {
    const { dirs, builtinRoot } = newDirs();
    writePack(path.join(builtinRoot, "rice"), officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, builtinRoot);
    expect(store.builtins().map((p) => p.id)).toEqual(["builtin-rice"]);
    expect(store.byId("builtin-wheat")).toBeNull();

    writePack(path.join(builtinRoot, "wheat"), officialPack("builtin-wheat", "wheat"));
    writePack(path.join(builtinRoot, "maize"), officialPack("builtin-maize", "maize"));
    expect(store.builtins().map((p) => p.id).sort()).toEqual(["builtin-maize", "builtin-rice", "builtin-wheat"]);
  });

  it("目录集合里不存在的内置目录被跳过，不影响其余内置包", () => {
    const { dirs, builtinRoot } = newDirs();
    writePack(path.join(builtinRoot, "rice"), officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, [
      path.join(builtinRoot, "rice"),
      path.join(builtinRoot, "wheat"),
      path.join(builtinRoot, "maize"),
    ]);
    expect(store.builtins().map((p) => p.id)).toEqual(["builtin-rice"]);
  });
});

describe("knowledgePointer 校验", () => {
  it("官方内置包缺失/非法指针时不加载", () => {
    const { dirs, builtinRoot } = newDirs();
    writePack(path.join(builtinRoot, "missing"), officialPack("builtin-missing"));
    writePack(path.join(builtinRoot, "bad"), officialPack("builtin-bad", "potato"));
    writePack(path.join(builtinRoot, "empty"), officialPack("builtin-empty", ""));
    writePack(path.join(builtinRoot, "nonstring"), officialPack("builtin-nonstring", 42));
    writePack(path.join(builtinRoot, "shared"), officialPack("builtin-shared", "shared"));
    writePack(path.join(builtinRoot, "ok"), officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, builtinRoot);
    expect(store.builtins().map((p) => p.id)).toEqual(["builtin-rice"]);
    for (const id of ["builtin-missing", "builtin-bad", "builtin-empty", "builtin-nonstring", "builtin-shared"]) {
      expect(store.byId(id)).toBeNull();
    }
  });

  it("官方包缺失/非法指针时本地安装被拒绝且不残留目录", () => {
    const { dirs, builtinRoot } = newDirs();
    const store = createPackStore(dirs, builtinRoot);
    const missingSrc = path.join(tmp, "src-official-missing");
    writePack(missingSrc, officialPack("official-missing"));
    const missing = store.installFromDir(missingSrc);
    expect(missing.ok).toBe(false);
    expect(missing.message).toBe("包结构无效");
    expect(existsSync(path.join(dirs.packs, "official-missing"))).toBe(false);
    expect(store.list()).toEqual([]);

    const badSrc = path.join(tmp, "src-official-bad");
    writePack(badSrc, officialPack("official-bad", "rice-zone"));
    expect(store.installFromDir(badSrc).ok).toBe(false);
    expect(existsSync(path.join(dirs.packs, "official-bad"))).toBe(false);
  });
});

describe("第三方包检索面收窄与本地安装", () => {
  it("第三方包缺省 pointer 可安装，仅 user-archive，knowledgePointer 为 null", () => {
    const { dirs, builtinRoot } = newDirs();
    writePack(path.join(builtinRoot, "rice"), officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, builtinRoot);
    const src = path.join(tmp, "src-third-ok");
    writePack(src, thirdPartyPack("third-ok"));
    const res = store.installFromDir(src);
    expect(res.ok).toBe(true);
    expect(res.pack).toMatchObject({
      id: "third-ok",
      official: false,
      builtin: false,
      libraries: ["user-archive"],
      knowledgePointer: null,
    });
    expect(store.list().find((p) => p.id === "third-ok")).toMatchObject({
      libraries: ["user-archive"],
      knowledgePointer: null,
    });
    expect(store.byId("third-ok")?.libraries).toEqual(["user-archive"]);
  });

  it("第三方包即使声明合法/非法指针也不获得官方库；非法指针被拒绝", () => {
    const { dirs, builtinRoot } = newDirs();
    const store = createPackStore(dirs, builtinRoot);
    const validSrc = path.join(tmp, "src-third-pointer");
    writePack(validSrc, thirdPartyPack("third-pointer", "rice"));
    const ok = store.installFromDir(validSrc);
    expect(ok.ok).toBe(true);
    expect(ok.pack).toMatchObject({ libraries: ["user-archive"], knowledgePointer: null });

    const badSrc = path.join(tmp, "src-third-bad-pointer");
    writePack(badSrc, thirdPartyPack("third-bad-pointer", "not-a-partition"));
    const bad = store.installFromDir(badSrc);
    expect(bad.ok).toBe(false);
    expect(existsSync(path.join(dirs.packs, "third-bad-pointer"))).toBe(false);
  });

  it("toPackInfo 透出已校验的 knowledgePointer（三作物各自分区），并仍通过 domain schema", () => {
    const { dirs, builtinRoot } = newDirs();
    for (const crop of ["rice", "wheat", "maize"] as const) {
      writePack(path.join(builtinRoot, crop), officialPack(`builtin-${crop}`, crop));
    }
    const store = createPackStore(dirs, builtinRoot);
    for (const crop of ["rice", "wheat", "maize"] as const) {
      const pack = store.byId(`builtin-${crop}`);
      expect(pack?.knowledgePointer).toBe(crop);
      const info = pack ? toPackInfo(pack) : null;
      if (!info) throw new Error("pack missing");
      expect(info.knowledgePointer).toBe(crop);
      expect(packInfoSchema.safeParse(info).success).toBe(true);
    }
  });

  it("第三方包 toPackInfo 的 knowledgePointer 为 null（不获得官方访问），libraries 仍只有 user-archive", () => {
    const { dirs, builtinRoot } = newDirs();
    writePack(path.join(builtinRoot, "rice"), officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, builtinRoot);
    const src = path.join(tmp, "src-third-tolib");
    writePack(src, thirdPartyPack("third-tolib", "wheat")); // 即使声明合法指针也不授予
    const res = store.installFromDir(src);
    expect(res.ok).toBe(true);
    if (!res.pack) throw new Error("pack missing");
    const info = toPackInfo(res.pack);
    expect(info.knowledgePointer).toBeNull();
    expect(info.libraries).toEqual(["user-archive"]);
    expect(info.official).toBe(false);
    expect(packInfoSchema.safeParse(info).success).toBe(true);
  });

  it("toPackInfo 对未带 pointer 的外部 InstalledPack 不伪造 knowledgePointer 字段", () => {
    const external: InstalledPack = {
      id: "ext",
      name: "外部",
      crop: "自定义",
      version: "0.1.0",
      official: false,
      license: "",
      description: "",
      libraries: ["user-archive"],
      skills: [],
      builtin: false,
      installedAt: 0,
      scriptsIgnored: false,
    };
    const info = toPackInfo(external);
    expect("knowledgePointer" in info).toBe(false);
    expect(packInfoSchema.safeParse(info).success).toBe(true);
  });
});

describe("内置卸载保护", () => {
  it("内置包不可卸载、不可被同 id 安装覆盖；第三方可正常卸载", () => {
    const { dirs, builtinRoot } = newDirs();
    const riceDir = path.join(builtinRoot, "rice");
    writePack(riceDir, officialPack("builtin-rice", "rice"));
    const store = createPackStore(dirs, [riceDir]);

    const un = store.uninstall("builtin-rice");
    expect(un.ok).toBe(false);
    expect(un.message).toBe("内置包不可卸载");
    expect(existsSync(riceDir)).toBe(true);

    const conflictSrc = path.join(tmp, "src-conflict");
    writePack(conflictSrc, thirdPartyPack("builtin-rice"));
    const conflict = store.installFromDir(conflictSrc);
    expect(conflict.ok).toBe(false);
    expect(conflict.message).toBe("与内置包冲突的 id");
    expect(existsSync(path.join(dirs.packs, "builtin-rice"))).toBe(false);

    const thirdSrc = path.join(tmp, "src-uninstall");
    writePack(thirdSrc, thirdPartyPack("third-uninstall"));
    expect(store.installFromDir(thirdSrc).ok).toBe(true);
    expect(store.byId("third-uninstall")).not.toBeNull();
    const ok = store.uninstall("third-uninstall");
    expect(ok.ok).toBe(true);
    expect(store.byId("third-uninstall")).toBeNull();
    expect(existsSync(path.join(dirs.packs, "third-uninstall"))).toBe(false);
    expect(store.uninstall("third-uninstall").ok).toBe(false);
  });

  it("内置包结构非法时其 id 仍受保护", () => {
    const { dirs, builtinRoot } = newDirs();
    const wheatDir = path.join(builtinRoot, "wheat");
    writePack(wheatDir, officialPack("builtin-wheat")); // 缺 knowledgePointer
    const store = createPackStore(dirs, [wheatDir]);
    expect(store.builtins()).toEqual([]);
    expect(store.uninstall("builtin-wheat").ok).toBe(false);
    const src = path.join(tmp, "src-conflict-invalid-builtin");
    writePack(src, thirdPartyPack("builtin-wheat"));
    expect(store.installFromDir(src).ok).toBe(false);
  });
});
