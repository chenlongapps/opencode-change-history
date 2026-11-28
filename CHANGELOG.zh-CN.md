# 变更日志

[English](./CHANGELOG.md) · 简体中文

本文件记录项目的所有重要变更。

本文件的格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，项目遵循[语义化版本](https://semver.org/lang/zh-CN/spec/v2.0.0.html)规范。

## [未发布]

## [0.1.0]

<!-- 发布时填写实际发布日期（YYYY-MM-DD）。 -->

首个公开版本，面向 OpenCode CLI v2.4.2。

### 新增

- **Changes** 侧边栏展示累计统计和可折叠的文件树。
- **Change history** 弹窗展示逐文件时间线、原生统一格式 Diff，以及有明确标记的局部预览。
- 根据成功的 V2 工具记录和可识别的迁移后 V1 工具记录，在内存中生成变更历史。支持实时更新和手动刷新，并根据撤销状态调整历史记录的可见性。
- 通过 npm 分发纯 TUI 插件，提供原生 TSX 入口。

### 已知限制

- 变更历史依赖已记录的元数据。未被记录的编辑、没有结构化结果的 Shell 变更，以及失败或未完成的工具调用均不计入。
- 部分写入操作没有记录 Diff。新建文件的估算行数与确认行数分开显示。
- OpenCode V1 无法加载此插件，本包也不提供桌面端或网页端界面。

[未发布]: https://github.com/chenlongapps/opencode-change-history/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.0
