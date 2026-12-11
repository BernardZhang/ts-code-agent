# RAG 评测产物归档

本目录存放基于 `tests/fixtures/rag` 回归 fixture 跑出来的评测报告与指标汇总。

## 目录约定

- `vX.Y/`：一轮基线版本，对应一次固定的评测结果
  - `report.md`：Markdown 评测报告（与飞书文档同源）
  - `report.html`：离线单文件网页报告（11 张图，原生 SVG，无外部依赖）
  - `summary.csv`：精简指标汇总，用于跨版本趋势对比

## 版本记录规范

每个版本目录归档时补充：

- 对应 commit hash
- 执行命令与脚本版本
- 使用的 fixture（issue-18-v1 / v2 / v3）
- 备注：是否人工复核、主要优化点、已知退化风险

## 提交规则

提交到 git：

- `report.md`、`report.html`、`summary.csv`

不提交（已在 .gitignore 排除）：

- `*.xlsx`、`*.full.csv`、`raw-*.json`、embedding 缓存、临时日志

原始明细放内部对象存储，在 `summary.csv` 的 `artifact_url` 列记录地址。

## 查看方式

- Markdown：IDE 或飞书文档直接打开
- HTML：本地双击打开，单文件自包含，可直接放进测试报告
- CSV：供后续脚本读取、绘图、对比
