/**
 * 作物技能包（ADR-0006 两块结构 / 票 21）：内置包 + 本地安装 + git 安装 + 静态市场清单。
 * 包是纯指针不携带知识；scripts/ 目录若出现将被忽略并警告（零可执行代码）。
 * 2026-12-22 起 YOLO 为 v2 可选扩展，v1 包不含 detector.json。
 */
import { readFileSync, readdirSync, existsSync, statSync, rmSync, mkdirSync, cpSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { parseSkillMarkdown } from "@agri/harness";
import { KB_CROPS, type InstalledPack, type KbCrop, type PackInfo, type PackSkill } from "@agri/domain";
import type { AppDirs } from "./paths.js";

export interface PackStore {
  list(): InstalledPack[];
  builtins(): InstalledPack[];
  byId(id: string): InstalledPack | null;
  installFromDir(src: string): { ok: boolean; message: string; pack?: InstalledPack };
  installFromGit(url: string): Promise<{ ok: boolean; message: string; pack?: InstalledPack }>;
  uninstall(id: string): { ok: boolean; message: string };
}

interface CachedPack {
  /** 目录与 pack.json 的 mtime 组合：变更为安装/卸载/替换时自动失效。 */
  stamp: string;
  pack: InstalledPack | null;
}

/**
 * 校验 pack.json 的 knowledgePointer：
 * - 官方包：必填且必须为 rice/wheat/maize 之一；
 * - 第三方包：可缺省（只查本地库）；若填写则同样必须是合法分区名，但不授予官方库指针（返回 null）。
 * 返回 undefined 表示结构非法，整包不加载/安装失败。
 */
function parseKnowledgePointer(raw: unknown, official: boolean): KbCrop | null | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return official ? undefined : null;
  }
  if (typeof raw !== "string" || !(KB_CROPS as readonly string[]).includes(raw)) return undefined;
  return official ? (raw as KbCrop) : null;
}

function packStamp(packRoot: string): string | null {
  const packJsonPath = path.join(packRoot, "pack.json");
  if (!existsSync(packJsonPath)) return null;
  try {
    return `${statSync(packRoot).mtimeMs}:${statSync(packJsonPath).mtimeMs}`;
  } catch {
    return null;
  }
}

function readPackDir(packRoot: string, builtin: boolean, cache: Map<string, CachedPack>): InstalledPack | null {
  const stamp = packStamp(packRoot);
  if (stamp === null) {
    cache.delete(packRoot);
    return null;
  }
  const hit = cache.get(packRoot);
  if (hit && hit.stamp === stamp) return hit.pack;
  const pack = readPackDirUncached(packRoot, builtin);
  cache.set(packRoot, { stamp, pack });
  return pack;
}

function readPackDirUncached(packRoot: string, builtin: boolean): InstalledPack | null {
  const packJsonPath = path.join(packRoot, "pack.json");
  if (!existsSync(packJsonPath)) return null;
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(readFileSync(packJsonPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const official = Boolean(meta.official);
  const knowledgePointer = parseKnowledgePointer(meta.knowledgePointer, official);
  if (knowledgePointer === undefined) return null;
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
    builtin,
    installedAt: statSync(packRoot).mtimeMs,
    scriptsIgnored,
    knowledgePointer,
  };
  return pack;
}

/**
 * 解析内置包配置：支持「内置包目录集合」或「根目录扫描」。
 * - 目录本身含 pack.json → 视为一个内置包目录；
 * - 否则作为根目录，扫描其直接子目录中带 pack.json 的目录（按名称排序）；
 * - 不存在的目录保留为候选（readPackDir 返回 null），资产未齐时不影响启动。
 */
function resolveBuiltinPackDirs(spec: string | readonly string[]): string[] {
  const inputs = typeof spec === "string" ? [spec] : [...spec];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string): void => {
    const key = path.resolve(dir);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(dir);
  };
  for (const input of inputs) {
    if (!existsSync(input)) {
      add(input);
      continue;
    }
    if (!statSync(input).isDirectory()) continue;
    if (existsSync(path.join(input, "pack.json"))) {
      add(input);
      continue;
    }
    for (const name of readdirSync(input).sort()) {
      const child = path.join(input, name);
      if (!statSync(child).isDirectory()) continue;
      if (existsSync(path.join(child, "pack.json"))) add(child);
    }
  }
  return out;
}

export function createPackStore(dirs: AppDirs, builtinPackSpec: string | readonly string[]): PackStore {
  const cache = new Map<string, CachedPack>();
  const builtinPacks = (): InstalledPack[] => {
    const out: InstalledPack[] = [];
    const seen = new Set<string>();
    for (const dir of resolveBuiltinPackDirs(builtinPackSpec)) {
      const p = readPackDir(dir, true, cache);
      if (!p || seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    return out;
  };

  /** 内置身份按配置目录中的 pack.json id 判定（含结构校验失败的内置包，防止第三方占用其 id）。 */
  const builtinIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const dir of resolveBuiltinPackDirs(builtinPackSpec)) {
      if (!existsSync(path.join(dir, "pack.json"))) continue;
      try {
        const raw = JSON.parse(readFileSync(path.join(dir, "pack.json"), "utf8")) as { id?: unknown };
        const id = typeof raw.id === "string" && raw.id ? raw.id : path.basename(dir);
        ids.add(id);
      } catch {
        // 坏 JSON 的内置目录不占用 id
      }
    }
    return ids;
  };

  const load = (id: string): InstalledPack | null => {
    const builtinPack = builtinPacks().find((p) => p.id === id);
    if (builtinPack) return builtinPack;
    const root = path.join(dirs.packs, id);
    if (!existsSync(root)) return null;
    return readPackDir(root, false, cache);
  };

  return {
    list() {
      const out: InstalledPack[] = [];
      const seen = new Set<string>();
      for (const p of builtinPacks()) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
      }
      if (existsSync(dirs.packs)) {
        for (const name of readdirSync(dirs.packs).sort()) {
          const p = readPackDir(path.join(dirs.packs, name), false, cache);
          if (!p || seen.has(p.id)) continue;
          seen.add(p.id);
          out.push(p);
        }
      }
      return out;
    },
    builtins() {
      return builtinPacks();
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
      const id = String(meta.id ?? path.basename(src));
      if (builtinIds().has(id)) return { ok: false, message: "与内置包冲突的 id" };
      const dest = path.join(dirs.packs, id);
      if (existsSync(dest)) return { ok: false, message: "同名包已存在，先卸载再安装" };
      try {
        mkdirSync(dest, { recursive: true });
        cpSync(src, dest, { recursive: true });
        const pack = readPackDir(dest, false, cache);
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
      if (builtinIds().has(id)) return { ok: false, message: "内置包不可卸载" };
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
    // 已校验的知识库指针随 pack 信息透出（官方包指向作物分区；第三方包恒为 null）。
    // 仅当显式存在时输出，避免把外部构造的 InstalledPack 伪造成 "已校验"。
    ...(p.knowledgePointer !== undefined ? { knowledgePointer: p.knowledgePointer } : {}),
    version: p.version,
    official: p.official,
    license: p.license,
    description: p.description,
    libraries: p.libraries,
    skills: p.skills,
    builtin: p.builtin,
  };
}
