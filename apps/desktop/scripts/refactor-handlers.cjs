// 一次性重构脚本：handlers.ts 的 settings 访问改为 getter/setter（跑完即删）
const fs = require("fs");
let s = fs.readFileSync("handlers.ts", "utf8");
const pairs = [
  [
    "export interface MainContext {\n  dirs: AppDirs;\n  db: Db;\n  settings: SettingsDoc;\n  saveSettings(): void;",
    "export interface MainContext {\n  dirs: AppDirs;\n  db: Db;\n  getSettings(): SettingsDoc;\n  setSettings(doc: SettingsDoc): void;\n  saveSettings(): void;",
  ],
  ["ctx.settings.theme", "ctx.getSettings().theme"],
  ["JSON.stringify(ctx.settings.model)", "JSON.stringify(ctx.getSettings().model)"],
  [
    "        ctx.settings.memoryEnabled = p.enabled;\n        ctx.saveSettings();\n        return {};",
    "        const doc1 = structuredClone(ctx.getSettings());\n        doc1.memoryEnabled = p.enabled;\n        ctx.setSettings(doc1);\n        ctx.saveSettings();\n        return {};",
  ],
  ['      case "settings.get":\n        return ctx.settings;', '      case "settings.get":\n        return ctx.getSettings();'],
  [
    "        ctx.settings = patchSettings(ctx.settings, p.patch);\n        ctx.saveSettings();\n        return ctx.settings;",
    "        const next = patchSettings(ctx.getSettings(), p.patch);\n        ctx.setSettings(next);\n        ctx.saveSettings();\n        return next;",
  ],
  [
    "        ctx.userArchive.setDir(dir);\n        ctx.settings.archiveDir = dir;\n        ctx.saveSettings();",
    "        ctx.userArchive.setDir(dir);\n        const doc2 = structuredClone(ctx.getSettings());\n        doc2.archiveDir = dir;\n        ctx.setSettings(doc2);\n        ctx.saveSettings();",
  ],
  ["context.settings.memoryEnabled && session.workspace_id", "context.getSettings().memoryEnabled && session.workspace_id"],
  ["model: context.settings.model,", "model: context.getSettings().model,"],
  ["webSearchEnabled: context.settings.webSearch.enabled,", "webSearchEnabled: context.getSettings().webSearch.enabled,"],
  ["consultConfirmation: context.settings.consultConfirmation,", "consultConfirmation: context.getSettings().consultConfirmation,"],
  ["memoryEnabled: context.settings.memoryEnabled,", "memoryEnabled: context.getSettings().memoryEnabled,"],
];
for (const [from, to] of pairs) {
  if (!s.includes(from)) {
    console.error("未命中：" + JSON.stringify(from.slice(0, 60)));
    process.exitCode = 1;
  }
  s = s.split(from).join(to);
}
fs.writeFileSync("handlers.ts", s);
console.log("done");
