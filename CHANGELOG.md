# Changelog

English · [简体中文](./CHANGELOG.zh-CN.md)

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0]

<!-- Add the actual release date (YYYY-MM-DD) when publishing. -->

Initial public release for OpenCode CLI v2.4.2.

### Added

- **Changes** sidebar with cumulative statistics and a collapsible file tree.
- **Change history** dialog with per-file timelines, native unified diffs, and labeled partial previews.
- In-memory history from successful V2 and recognized migrated V1 tool records, with live updates, manual refresh, and undo-aware visibility.
- npm distribution as a TUI-only plugin with a native TSX entrypoint.

### Known limitations

- History depends on the recorded metadata. Unrecorded edits, shell changes without structured results, and failed or unfinished tool calls are excluded.
- Some writes have no recorded diff. Creation estimates are shown separately from confirmed counts.
- OpenCode V1 cannot load the plugin, and the package provides no Desktop or web UI.

[Unreleased]: https://github.com/chenlongapps/opencode-change-history/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.0
