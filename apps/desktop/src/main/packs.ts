/**
 * 作物技能包（ADR-0006 三块结构 / 票 21）：内置包 + 本地安装 + git 安装 + 静态市场清单。
 * 包是纯指针不携带知识；scripts/ 目录若出现将被忽略并警告（零可执行代码）。
 */
import { readFileSync, readdirSync, existsSync, statSync, rmSync, mkdirSync, cpSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { parseSkillMarkdown } from "@agri/harness";
import type { InstalledPack, PackInfo, PackDetectorMeta, PackSkill, DetectorClassMapping } from "@agri/domain";
import type { AppDirs } from "./paths.js";

export interface PackStore {
  list(): InstalledPack[];
  builtin(): InstalledPack | null;
  byId(id: string): InstalledPack | null;
  installFromDir(src: string): { ok: boolean; message: string; pack?: InstalledPack };
  installFromGit(url: string): Promise<{ ok: boolean; message: string; pack?: InstalledPack }>;
  uninstall(id: string): { ok: boolean; message: string };
}

function readPackDir(packRoot: string, builtin: boolean): InstalledPack | null {
  const packJsonPath = path.join(packRoot, "pack.json");
  if (!existsSync(packJsonPath)) return null;
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(readFileSync(packJsonPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  // skills/*/SKILL.md + references/*.md
  const skills: PackSkill[] = [];
  const skillsDir = path.join(packRoot, "skills");
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir)) {
      const skillDir = path.join(skillsDir, name);
      if (!statSync(skillDir).isDirectory()) continue;
      const skillMd = path.join(skillDir, "SKILL.md");
      if (!existsSync(skillMd)) continue;
      const parsed = parseSkillMarkdown(readFileSync(skillMd, "utf8"), `packs/${meta.id as string}/${name}/SKILL.md`);
      const references: Array<{ name: string; body: string }> = [];
      const refDir = path.join(skillDir, "references");
      if (existsSync(refDir)) {
        for (const ref of readdirSync(refDir).sort()) {
          if (!ref.endsWith(".md")) continue;
          references.push({ name: ref.replace(/\.md$/, ""), body: readFileSync(path.join(refDir, ref), "utf8").trim() });
        }
      }
      skills.push({ name: parsed.name || name, description: parsed.description, body: parsed.body, references });
    }
  }
  // detector.json
  let detector: PackDetectorMeta | null = null;
  const detPath = path.join(packRoot, "detector.json");
  if (existsSync(detPath)) {
    try {
      const d = JSON.parse(readFileSync(detPath, "utf8")) as Record<string, unknown>;
      detector = {
        id: String(d.id ?? ""),
        sha256: String(d.sha256 ?? ""),
        downloadUrl: String(d.downloadUrl ?? ""),
        license: String(d.license ?? ""),
        inputSize: Number(d.inputSize ?? 640),
        opset: Number(d.opset ?? 12),
        classes: (d.classes as DetectorClassMapping[]) ?? [],
      };
    } catch {
      detector = null;
    }
  }
  const official = Boolean(meta.official);
  const scriptsIgnored = existsSync(path.join(packRoot, "scripts"));
  const pack: InstalledPack = {
    id: String(meta.id ?? path.basename(packRoot)),
    name: String(meta.name ?? ""),
    crop: String(meta.crop ?? ""),
    version: String(meta.version ?? "0.0.0"),
    official,
    license: String(meta.license ?? ""),
    description: String(meta.description ?? ""),
    // 检索面收窄（ADR-0006）：官方包三值全允许；第三方包仅 user-archive —— 结构性保证
    libraries: official ? ["shared", "pack", "user-archive"] : ["user-archive"],
    skills,
    detector,
    builtin,
    installedAt: statSync(packRoot).mtimeMs,
    scriptsIgnored,
  };
  return pack;
}

export function createPackStore(dirs: AppDirs, builtinPackDir: string): PackStore {
  const load = (id: string): InstalledPack | null => {
    if (id === "builtin-rice" || id.startsWith("builtin:")) {
      return readPackDir(builtinPackDir, true);
    }
    const root = path.join(dirs.packs, id);
    if (!existsSync(root)) return null;
    return readPackDir(root, false);
  };

  return {
    list() {
      const out: InstalledPack[] = [];
      const builtin = readPackDir(builtinPackDir, true);
      if (builtin) out.push(builtin);
      if (existsSync(dirs.packs)) {
        for (const name of readdirSync(dirs.packs)) {
          const p = readPackDir(path.join(dirs.packs, name), false);
          if (p) out.push(p);
        }
      }
      return out;
    },
    builtin() {
      return readPackDir(builtinPackDir, true);
    },
    byId(id) {
      return load(id);
    },
    installFromDir(src) {
      if (!existsSync(path.join(src, "pack.json"))) {
        return { ok: false, message: "所选目录没有 pack.json（不是有效的技能包）" };
      }
      let meta: { id?: string };
      try {
        meta = JSON.parse(readFileSync(path.join(src, "pack.json"), "utf8")) as { id?: string };
      } catch {
        return { ok: false, message: "pack.json 解析失败" };
      }
      const id = meta.id ?? path.basename(src);
      if (id === "builtin-rice") return { ok: false, message: "与内置包冲突的 id" };
      const dest = path.join(dirs.packs, id);
      if (existsSync(dest)) return { ok: false, message: "同名包已存在，先卸载再安装" };
      try {
        mkdirSync(dest, { recursive: true });
        cpSync(src, dest, { recursive: true });
        const pack = readPackDir(dest, false);
        if (!pack) {
          rmSync(dest, { recursive: true, force: true });
          return { ok: false, message: "包结构无效" };
        }
        return { ok: true, message: pack.scriptsIgnored ? "已安装（注意：包内 scripts/ 目录已忽略——包必须是纯声明式）" : "已安装", pack };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    installFromGit(url) {
      return new Promise((resolve) => {
        // 安装即 clone（市场 = 静态 JSON + git 仓库地址）；无 git 时给出明确提示
        const child = spawn("git", ["clone", "--depth", "1", url, path.join(dirs.packs, `git-${Date.now().toString(36)}`)], { windowsHide: true });
        let stderr = "";
        child.stderr?.on("data", (d: Buffer) => {
          stderr += d.toString();
        });
        child.on("error", () => {
          resolve({ ok: false, message: "未找到 git 命令。请安装 git 后重试，或改用「从本地目录安装」。" });
        });
        child.on("exit", (code) => {
          if (code !== 0) {
            resolve({ ok: false, message: `git clone 失败：${stderr.slice(0, 300)}` });
            return;
          }
          resolve({ ok: false, message: "clone 已完成，请在包目录确认后手动安装（v1 从 git 安装为半自动）" });
        });
      });
    },
    uninstall(id) {
      if (id === "builtin-rice") return { ok: false, message: "内置包不可卸载" };
      const root = path.join(dirs.packs, id);
      if (!existsSync(root)) return { ok: false, message: "包不存在" };
      rmSync(root, { recursive: true, force: true });
      return { ok: true, message: "已卸载（官方知识库不受影响——包不携带知识）" };
    },
  };
}

export function toPackInfo(p: InstalledPack): PackInfo {
  return {
    id: p.id,
    name: p.name,
    crop: p.crop,
    version: p.version,
    official: p.official,
    license: p.license,
    description: p.description,
    libraries: p.libraries,
    skills: p.skills,
    detector: p.detector,
    builtin: p.builtin,
  };
}
