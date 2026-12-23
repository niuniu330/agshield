Type: grilling
Status: resolved
Blocked by: 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12

## Question

底座定稿：把前面 12 张票的结论合成一份可开工的结构。

- 包结构：切几个包、依赖方向、哪些是纯函数可单测。
- 模块边界：每个包的公开接口与不变量。
- 借鉴清单：逐模块落表「从 pi 抄 / 抄后改 / 自写 / 不用」，写明依据与改动点；zcode 的借鉴同样落表。
- 上游同步：pi 的哪个 commit 作为参照基线；以后如何对照新版本。
- 许可与归属：MIT 归属声明的位置与形式。
- 目录布局与命名：源码、测试、资产、文档。

这张票是底座的出口：它关闭后，功能票才允许开工。

参考：`pi/packages/*` 的包划分与依赖方向（`agent` 不依赖 `coding-agent` 是硬约束）。

## Answer

**定案 ADR：docs/adr/0026.md**（本仓）

三包结构（harness/domain/apps.desktop）+ 依赖方向与不变量（agent 无 DB 无文件、renderer 无 node 模块）；底座自写（对 0001 改判），逐模块借鉴清单（抄后改/自写/不用）见 ADR 0026 表；版本基线汇总（Electron 44.11.5 钉死等）；PROVENANCE.md 记 pi 语义参照（MIT 归属声明）。

> 决策过程与理由全文见对应 ADR；本 Answer 为摘要。实现位置在各 ADR 的 Consequences 与仓库源码。
