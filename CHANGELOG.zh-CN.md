# 变更日志

[English](./CHANGELOG.md) · 简体中文

本项目的所有重要变更都会记录在此文件中。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.3.1] - 2026-12-23

### 变更

- **Changes** 侧边栏只保留状态行（`Loading changes…`、错误消息、`No recorded file changes.`）。推断操作、基线冲突、重建行数和暂存撤销的说明只在 **Change history** 头部显示，侧边栏不再重复。

## [0.3.0] - 2026-12-23

### 新增

- 从 AI 成功执行的 `rm`、`mv`、`cp`、`git rm` 和 `git mv` 推断文件操作。跳过目标不明确的命令，强制删除须逐个路径核实。详情标注 Shell 推断来源及可用的删除预览。
- 兼容 OpenCode 2.6.7 的 Shell 无输出占位文本，支持用会话中已有的长格式目录清单核实目标，调试日志提供脱敏的跳过原因。

### 变更

- 显示行数和进度条纳入可推断的删除、复制新建和覆盖行数。纯移动不增加行数，继承的内容和已验证基线分开维护。
- 未知行数留空，合并 Shell 来源与统计范围提示，仅在详情说明预览截断。

## [0.2.1] - 2026-12-17

### 修复

- 修复 npm 与 OpenCode 2.5.1、2.6.0 所用 OpenTUI 版本的可选对等依赖冲突，保留 2.4.2 支持。
- 补充 OpenCode 2.5.1、2.6.0 在 Linux 终端中的实测兼容性说明。

## [0.2.0] - 2026-12-11

### 新增

- **Changes** 侧边栏和 **Change history** 的树形／平铺列表在最右侧用带颜色的 `A`、`M`、`D`、`R`、`W` 或 `?` 显示文件最近一次已记录的操作。时间线的每条记录显示各自的操作类型，窄屏下也保留标识。

## [0.1.6] - 2026-11-30

### 修复

- 新建会话时，首次历史查询可能早于会话记录落库，导致 **Changes** 侧边栏误显示 “This session has been deleted.”。现在会先重试，只有确认会话确实不存在后才报告删除，瞬时查询失败不会再让侧边栏卡在错误状态。

## [0.1.5] - 2026-11-30

### 变更

- 会话没有变更记录时，**Changes** 侧边栏不再完全消失，而是显示 `0 files`；加载中和出错状态仍会显示，避免误以为插件没有启用。

## [0.1.4] - 2026-11-30

### 新增

- 中英文 README 增加插件预览和快速上手指南，介绍如何在 OpenCode 2 中安装插件和浏览历史。
- 支持通过成功的 `main` CI 运行手动发布或恢复发布。推送 `v<version>` 标签也可触发发布，前提是该标签指向的提交有经过 CI 校验的压缩包，且包版本与标签一致。

### 变更

- 点击侧边栏的 **Changes** 标题即可打开完整历史。移除了单独的 **View details ›** 入口；点击文件仍会打开它的最新修改记录。
- CI 在 Pull Request 和推送到 `main` 时运行。`main` 上的版本变更会在 CI 成功后触发发布：Release 为同一个提交打标签，并发布 CI 校验过的原始 npm 压缩包。
- 发布前校验压缩包的校验和。重试时，只有 npm 上已发布的同版本压缩包与校验过的压缩包完全一致，才会跳过 npm 发布；发布旧版本也不会让 `latest` 或 `next` 回退。

## [0.1.3] - 2026-11-30

### 新增

- **子代理变更历史**：**Changes** 与 **Change history** 会汇总所选会话及其所有后代，每个会话只计一次。插件逐页调用 `session.list({ parentID })` 发现子会话，并在工具返回前通过 `session.created` 立即纳入新子会话。
- 原生 `subagent` 记录（以及旧版 `task` 记录）用于把变更归入发起的轮次，也可帮助发现旧记录中的子会话。
- 每个会话独立维护消息游标、工作目录历史和撤销边界。实时事件只刷新受影响的会话；重连或手动刷新会重新核对整棵树。
- 通过工具执行区间判断跨会话顺序：同一文件的操作区间不重叠时，可以跨会话共享基线。区间重叠或顺序无法验证时，只保留原生 Diff 和可独立确认的精确行数，并附原因码 `concurrent_file_activity`。
- 可选的集成测试，用于在运行中的 OpenCode 服务上通过公开分页 API 验证子代理树的加载。
- `bun run release` 脚本（`scripts/bump-version.ts`）：升级包版本并同步两份变更日志，支持 `--dry-run`。
- CI 新增 `workflow_call` 的 `release_tag` 输入，便于发布工作流校验它即将创建的标签。

### 变更

- 子会话发现不再止于四层嵌套 `task`。单个视图最多 512 个会话、100,000 条缓存消息，每次扫描最多 512 页；触及上限时会在诊断中体现。
- 发布工作流额外在 `main` 的 `package.json` 变更时触发：检测到新版本后，先针对计算出的标签运行 CI，再在通过校验的提交上创建标签并发布。发布串行在一个并发组内。
- 同步诊断会标明根会话和受影响的会话 ID、发现或加载失败及重试次数、可能的事件序号跳跃、重连，以及因资源上限而不完整的历史。日志仍不包含提示词、工具输出或文件内容。

### 修复

- 消息加载或子会话发现出现临时错误时，会退避重试（250 ms、1 s、4 s），不再让视图永久停留在不完整状态；单个子会话失败也不会阻塞其余会话同步。
- 运行被取消或失败时，此前已确认成功的文件操作仍会计入。
- 提交撤销时，会排除由被删除消息发起的子会话操作，同时各会话仍保持独立的撤销边界。

### 已知限制

- 父会话提交撤销并删除发起消息后，OpenCode 可能仍保留子会话。插件观察到撤销事件或仍缓存这些消息时可以排除子会话的操作；但重新加载时，如果关联已被删除，该子会话仍可能通过 `parentID` 出现。
- 无法访问的会话和因资源上限而停止的扫描只记录在诊断中，视图不会声称自己是完整的。
- 跨会话基线依赖已记录且不重叠的工具执行区间。无法确认时，需要猜测文件状态的 Diff 和行数不会生成。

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

[Unreleased]: https://github.com/chenlongapps/opencode-change-history/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.3.1
[0.3.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.3.0
[0.2.1]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.2.1
[0.2.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.2.0
[0.1.6]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.6
[0.1.5]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.5
[0.1.4]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.4
[0.1.3]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.3
[0.1.2]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.2
[0.1.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.0
