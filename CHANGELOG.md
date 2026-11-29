# Changelog

English · [简体中文](./CHANGELOG.zh-CN.md)

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- In-memory content baselines from successful `write` input and recorded `edit`, `patch`, and `apply_patch` diffs.
- Reconstructed unified diffs and line counts for `write` overwrites that OpenCode records without a native Diff, clearly labeled **Reconstructed**.
- Separate confirmed, estimated and reconstructed totals in summaries; **No Changes** for confirmed no-op writes.

### Fixed

- Whole-file `write` overwrites no longer show `No Diff · Counts unknown` when a trusted baseline exists.
- Failed patch contexts, truncated write content, unknown modifications and detected formatting invalidate the baseline instead of producing false precision.

### Known limitations

- A session that starts with an overwrite has no baseline for that first overwrite.
- Very large whole-file rewrites that exceed the in-memory Diff edit limit remain unknown.
- Formatting performed after a write is only detected when the session record exposes it.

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
