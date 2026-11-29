# 变更日志

[English](./CHANGELOG.md) · 简体中文

本项目的所有重要变更都会记录在此文件中。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.3] - 2026-11-30

## [0.1.2] - 2026-11-29

### 新增

- 统一的逐路径重建引擎，明确区分不存在、空文件、部分已知、完整已知和未知状态。
- **完整写入量**：成功的 `write`（新建或覆盖）按提交内容的完整行数计入写入，不依赖此前基线。
- **Full write** / **New file** 视图：把提交的完整内容显示为全 `+` 块，不再声称它是与旧文件的对比。
- 支持两种 OpenCode 记录格式的 Read 基线：迁移记录中的 `display` 行范围，以及用请求的 `offset`/`limit` 校验完整性的 V2 带行号输出。
- 从完整 `edit` 输入（`oldString`、`newString`、`replaceAll` 和报告的替换次数）与结构化 `patch` chunk 得到精确行数，包括同一路径的重复修改。
- 从后续已验证 Read 进行反向重建；对格式化改动的纯插入编辑，使用经过校验的逐行反向。
- 当 `write` 后紧跟完整 Read 时，可以验证格式化后的文件（但不改写提交的写入量）；当中间编辑仍可逆时，可反向重建更早的操作。
- 独立的 `countsQuality`、`diffQuality` 与 `source` 元数据，以及每条不完整记录的稳定原因码。
- 通过 `OPENCODE_CHANGE_HISTORY_DEBUG=1` 启用开发诊断。日志只包含原因码和元数据，不输出文件内容。
- 使用真实 OpenCode 2.4.2 会话构建的 fixtures 与回归测试，覆盖 Read 基线、反向重建、空文件、CRLF、末尾换行、重复 patch 路径、移动、删除、超大重写、粗略 Diff 估算和基线冲突。
- 当任务结果暴露子会话 ID 时，子代理的文件变更会归入父会话对应的 task 消息下，并遵循子会话目录和撤销边界。
- 侧边栏动画：行数、编辑数和文件总数会滚动到新值，刚变更的文件短暂高亮后淡出。动画共享同一个渲染时钟，稳定后不再请求新帧。

### 变更

- 统计口径改为**操作写入量**：`+` 是 `write` 写入的行数加上 `edit`/`patch` 新增行；`-` 是 `edit`/`patch`/删除操作移除的行。整文件 `write` 计入 `-0`。
- 完整 `write` 不再依赖写入前基线，覆盖操作本身不再显示 `?`。
- edit/patch 的重建行数是精确值，不再显示 `~`。
- 同时存在估算或重建值时，未知行数不再被掩盖；总计可能显示 `+~12?`。
- Diff 完整度不再等同于行数准确性：部分或缺失 Diff 仍可能有精确行数，反之亦然。
- Diff 引擎改为带工作预算的线性空间 Myers 算法，并为完全不同的整文件重写提供精确快速路径，不再使用固定编辑距离上限。降级结果会标记为估算并附原因 `diff_budget_exceeded`。
- 原生 Diff 和行数始终优先；结构化输入与重建数据分别记账，避免重复统计。

### 修复

- 整文件 `write` 覆盖不再显示 `No Diff · Counts unknown`：完整提交内容按完整写入量统计。
- 同一个 patch 中对同一路径的多次操作按顺序重放，不再把它们当作不确定而丢弃行数。
- 明确处理空文件创建、删除、移动、CRLF、缺少末尾换行和重复文本。
- Read 与无法验证的重放链冲突时，受影响记录降级为 `baseline_conflict`，不再保留虚假精确值。
- 超大且完全不同的重写不再因旧的固定编辑距离上限而失败。
- 发布工作流将已校验的归档作为本地文件交给 npm。

### 已知限制

- OpenCode 不会为 `write` 记录原生 Diff。完整提交内容的写入量仍然精确，但若此前没有完整 Read 或 Write 建立旧状态，就无法提供与旧文件的对比。
- 截断或缺失的写入内容显示为 `~` 或 `?`；格式化影响磁盘文件，但不改写提交的写入量。
- 同内容覆盖会再次计入完整内容，因为操作写入量衡量的是工作量，不是文件净变化。
- 超过四层嵌套的子代理会话，或已删除/无法访问的子会话，会被跳过。
- 会话未记录的路径别名、符号链接和工作目录无法事后解析。

## [0.1.0]

<!-- 发布时补充实际日期（YYYY-MM-DD）。 -->

面向 OpenCode CLI v2.4.2 的首次公开版本。

### 新增

- **Changes** 侧边栏：累计统计与可折叠文件树。
- **Change history** 弹窗：逐文件时间线、原生统一格式 Diff、有明确标记的局部预览。
- 基于成功的 V2 与已识别的迁移 V1 工具记录构建内存历史，支持实时更新、手动刷新和撤销感知可见性。
- 以 npm 分发、带原生 TSX 入口的 TUI 插件。

### 已知限制

- 历史依赖已记录的元数据。未记录的编辑、没有结构化结果的 Shell 变更、失败或未完成的工具调用不会计入。
- 部分写入没有记录 Diff，创建估算与确认行数分开显示。
- OpenCode V1 无法加载本插件，本包不提供桌面端或网页端界面。

[Unreleased]: https://github.com/chenlongapps/opencode-change-history/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.3
[0.1.2]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.2
[0.1.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.0
