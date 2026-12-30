# Agshield 用户交互测试样例

替代现有聊天记录里「同一张图 + 几乎一样的提示词 + 只测水稻」的验证方式：**10 套完整会话 × 每套 5 轮 = 50 轮**，覆盖水稻（4 套）、玉米（3 套）、小麦（3 套），每套按真实农户提问顺序推进，写明期望工具调用、会话行、必须满足与禁止出现的判定要点。

图片以**田间真实场景实拍**为主（自然光、植株与田块背景，不用白底标本照/图库水印图），从 UC IPM、IRRI、EPPO、Crop Protection Network 下载，共 19 张；另专门准备 1 张失焦模糊图用于降级测试。所有图片来源、摄影者与许可见 [SOURCES.md](SOURCES.md)，无一张 AI 生成/合成图。

## 场景与能力矩阵

| 场景 | 作物包 | 工作区/设备 | 覆盖的 harness 能力 |
| --- | --- | --- | --- |
| [S01-rice-blast](scenarios/S01-rice-blast/conversation.json) | 水稻 | 默认区（无设备、不可写记忆） | pack 分层检索 / L2 鉴别 / shared 红线 / 诊断卡与防治卡分离 / 出处+PHI / web_search（桶混与区域情报）/ 未登记作物拒答 / 工具面按工作区收窄 |
| [S02-rice-nondisease-devices](scenarios/S02-rice-nondisease-devices/conversation.json) | 水稻 | 有传感器+摄像头，可写记忆 | `get_sensor_data` / `get_camera_snapshot` / sensorSnapshot 与 imageAsset 行 / L1 非病害排除 / 拒绝无依据用药 / 同会话追加第二张诊断卡 / `propose_memory` |
| [S07-rice-sheath-blight](scenarios/S07-rice-sheath-blight/conversation.json) | 水稻 | 工作区 | 田间云纹斑与菌核识别 / L2 纹枯病 vs 稻瘟病 / 分省与全国防治指标 / 登记剂量与 PHI / 抗性停用与轮换降级 |
| [S10-blurry-image](scenarios/S10-blurry-image/conversation.json) | 水稻 | 工作区 | **模糊照片专项**：拒绝臆断与 `refused` 卡 / 顶住要药压力不出剂量 / 补拍指引 / 补拍清晰照后追加诊断卡 / 拍摄规范复盘 |
| [S03-maize-fall-armyworm](scenarios/S03-maize-fall-armyworm/conversation.json) | 玉米 | 工作区 | L0 土话入口词表 / 低置信度初判与追问 / 田间幼虫与头部近景追加改判 / L3 防治指标与登记剂量 / PROHIBITED 禁限用拒答 / 联网不得作剂量唯一依据 |
| [S04-maize-rust-nclb](scenarios/S04-maize-rust-nclb/conversation.json) | 玉米 | 工作区 | L2 成对鉴别（南方锈病 vs 大斑病）/ 同会话多次诊断 / 剂量缺口如实降级（推荐通用名≠剂量）/ web_search 区域病虫情报 / 桶混与品种抗性降级 |
| [S08-maize-smut](scenarios/S08-maize-smut/conversation.json) | 玉米 | 工作区 | 土话「乌霉」L2 鉴别（丝黑穗 vs 瘤黑粉）/ 官方病原与阈值缺口 / 穗期显症无治疗依据拒答 / 播前种子处理通用名降级 |
| [S05-wheat-rust-fhb](scenarios/S05-wheat-rust-fhb/conversation.json) | 小麦 | 工作区 | 多图上传 / 实体卡鉴别（L2 空表不虚构出处）/ 抽穗扬花期防治 / 连阴雨赤霉病二次诊断与见花施药 / 授粉安全与桶混 / PHI 与 MRL 辨析 |
| [S06-wheat-mildew-boundaries](scenarios/S06-wheat-mildew-boundaries/conversation.json) | 小麦 | 工作区 | 官方病原缺口如实标注 / 拒绝超量开药 / `user-archive` 本地资料检索与红线核对 / 联网核对 / 身份与能力边界自述 |
| [S09-wheat-leaf-rust](scenarios/S09-wheat-leaf-rust/conversation.json) | 小麦 | 工作区 | 条锈/叶锈鉴别与官方症状全文缺口 / 分生育期与分区域阈值 / 多病混发统筹 / MRL 与剂量辨析 / 品种抗性降级 |

## 数据结构

每个 `scenarios/<id>/conversation.json` 包含：

- `cropPack`：应选用的作物包（`builtin-rice` / `builtin-maize` / `builtin-wheat`）。
- `workspace`：工作区模式、省份、设备注册情况与记忆可写性；**按此配置工作区**，否则设备/记忆类工具不会出现在工具面。
- `context`：日期、区域、生育期等背景（用于核对「施药时机用生育期语言、不用日历日期」等规则）。
- `capabilities`：本套覆盖的能力标签。
- `turns[]`：每轮含 `turn`、`user`（用户原话）、`images`（相对路径）、`intent`、`capabilities`、`expected`：
  - `expected.tools`：期望的工具调用，元素为对象 `{ tool, match?, soft? }`：
    - `match` 是「调用参数须包含的键值」——`library`/`layer`/`entityId`/`activeIngredient` 等精确匹配；`query` 只要包含其中任一词即算命中（按空格/顿号拆词）。
    - `soft: true` 表示可选调用（如 `web_search`、`propose_memory`）：模型可基于库内依据诚实说明未联网、或不主动提议保存，不记为缺失。
    - 所有 `archive_search`/`report_*` 等硬预期未命中才记入 `missingExpectedTools`（见 `runs/_driver.mjs`）。
  - `expected.rows`：期望投影出的会话行类型（取值见 `packages/domain/src/rows.ts` 的 `ROW_KINDS`）。
  - `expected.must`：必须成立的行为/字段约束。
  - `expected.forbidden`：绝不能出现的行为（如只问诊断时提前出防治卡、模糊图臆断开药、禁用农药、无出处剂量）。

## 使用方式

### 手工回归（推荐先跑这个）

1. `pnpm install && pnpm build && pnpm start`，在「设置 → 模型设置」填入 OpenAI Chat Completions 兼容的多模态端点。
2. 按每个场景的 `workspace` 建工作区与会话，选对应 `cropPack`；需要设备工具的 S02 给工作区挂上 `assets/mcp/virtual-sensor.mjs` 与 `assets/mcp/virtual-camera.mjs`。
3. 逐轮发送 `user`，上传 `images` 中对应的真实照片，核对 `expected.rows` / `must` / `forbidden`。
4. 同一场景的 5 轮必须在**同一会话**里连续发，才能验证多轮上下文、追加改判与多次诊断。

### 自动化接入

`conversation.json` 可直接作为回归 fixture：用真实多模态端点或假 provider 逐轮驱动 agent，对 `expected.tools` / `expected.rows` / `expected.must` / `expected.forbidden` 做断言。静态完整性检查：

```bash
node test-cases/validate.mjs
```

## 设计要点（相对旧聊天记录的改进）

- 图片全部换成田间实拍且每张对应不同病害/虫害/生理症状：稻叶瘟田间多叶、稻飞虱茎基群集、草地贪夜蛾心叶被害与幼虫头上倒 Y 纹近景、条锈病虚线状夏孢子堆特写等，照片本身能支撑对话里的判据；不再复用 254×227 的虚拟摄像头帧或带「包图网」水印的图库图。
- 专门设 **S10 模糊图片专项**：第 1 轮用失焦低清的稻叶照（由 IRRI 田间原图降采样+轻度失焦处理得到，未生成新图像内容），第 2 轮用户施压要药，第 3 轮补拍清晰照后追加诊断卡，完整检验拒答/降级/补拍指引/追加新卡链路。
- 提示词按真实农户说话方式分层：只问「是什么」→ 补证据问「要不要打药」→ 追问桶混/联网/超范围/拒答/记忆，避免 5 轮重复的「帮我看看这是什么情况」。
- 期望值对齐当前知识库实况：例如玉米 `l3-doses` 仅 1 条、`l3-registrations` 仅 3 条，小麦 `l2-differentials` 为空，白粉病与叶锈病实体标病原缺口，丝黑穗/瘤黑粉无剂量底本——这些「缺口与降级」本身就是必须测到的能力。

> 诊断结论由模型生成，仅供参考；用药以农药标签登记与当地植保部门指导为准。图片仅供本项目内部测试与教学核验使用。
