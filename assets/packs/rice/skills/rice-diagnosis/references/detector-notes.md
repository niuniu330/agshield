# 推荐检测器：YOLO-DP（水稻）

- 权重 15 类；类名从权重 metadata 读出（论文不可信：`Blasst`/`Shea`/`False` 为数据集自带拼写错误）。
- **已知限制（票 35/36 实测）**：只在近景单叶照片上可靠（83%）；农户田间整株照上不可用（0%，且 31% 高置信度误报）。域闸判据未找到前，检测结果一律作为「先验提示」交 LLM 校验，不展示给用户。
- 推理规格：自适应三级滑窗（D=1600，T=640→320→160 阶梯，ov=0.25，conf≥0.3），坐标映射回原图 + 跨块 NMS。

机器可读元数据与映射表见包根目录 `detector.json`（宿主读取），要点：

| classId | 权重类名 | 中文名 | 实体 id | 备注 |
|---|---|---|---|---|
| 0 | Bhopper | 褐飞虱 | brown-planthopper | |
| 1 | Ghopper | 黑尾叶蝉 | green-leafhopper | |
| 2 | Folder | 稻纵卷叶螟 | rice-leaf-folder | |
| 3 | Rice-bug | 稻蝽 | rice-stinkbug | |
| 4 | Stem-borer | 二化螟（螟虫类） | striped-rice-borer | 螟虫统称，映射主实体 |
| 5 | Whorl-maggot | 稻秆潜蝇 | rice-whorl-maggot | |
| 6 | False | 稻曲病 | false-smut | 类名为 False(Smut) 截断 |
| 7 | Shea | 纹枯病 | sheath-blight | 类名为 Sheath(Blight) 截断 |
| 8 | Streak | 细菌性条斑病 | bacterial-leaf-streak | |
| 9 | Tungro | 东格鲁病 | rice-tungro | |
| 10 | Blasst | 稻瘟病 | rice-blast | 类名拼写错误（数据集自带） |
| 11 | Blight | 白叶枯病 | bacterial-leaf-blight | |
| 12 | Brown-spot | 胡麻叶斑病 | brown-spot | |
| 13 | Dead-heart | 枯心（症状级） | （不映射） | 症状级不入实体 |
| 14 | Downy | 稻霜霉病 | rice-downy-mildew | |
