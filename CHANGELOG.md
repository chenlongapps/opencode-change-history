# Changelog

English · [简体中文](./CHANGELOG.zh-CN.md)

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.3] - 2026-11-30

## [0.1.2] - 2026-11-29

### Added

- A unified per-path reconstruction engine that distinguishes absent, empty, partially known, completely known and unknown file states.
- **Full-write volume**: a successful `write` (creation or overwrite) counts its complete submitted content as written lines, independent of any earlier baseline.
- A **Full write** / **New file** viewer that renders complete submitted content as an all-add block instead of claiming it is a comparison with the old file.
- Verified Read baselines from both OpenCode record formats: migrated `display` line ranges and V2 numbered output validated against the requested `offset`/`limit`.
- Exact counts from complete `edit` input (`oldString`, `newString`, `replaceAll` and reported replacements) and structured `patch` chunks, including repeated updates to one path.
- Backward reconstruction from later verified Reads, with a verified line-level inverse for insert-only edits that a formatter changed.
- Verification of a write's formatted file when a complete Read follows it (without changing the submitted write volume), and backward reconstruction of earlier operations when the intervening edits remain invertible.
- Independent `countsQuality`, `diffQuality` and `source` metadata, plus stable reason codes for every incomplete record.
- Development diagnostics behind `OPENCODE_CHANGE_HISTORY_DEBUG=1`. Logs contain reason codes and metadata only, never file contents.
- Real OpenCode 2.4.2 session fixtures and regression tests covering Read baselines, backward reconstruction, empty and CRLF files, trailing newlines, repeated patch paths, moves, deletes, large rewrites, coarse-Diff estimates and baseline conflicts.
- Subagent file changes are included under the parent task message when the task result exposes the child session ID; the child directory and revert boundary are respected.
- Sidebar animation: line counts, edits and the file total roll to their new values, and a file that just changed flashes before fading back. Animations share one renderer clock and stop requesting frames once they settle.

### Changed

- Counting now uses **operation volume**: `+` is lines written by `write` plus added lines from `edit`/`patch`; `-` is lines removed by `edit`/`patch`/delete. A full `write` contributes `-0`.
- Complete `write` operations no longer depend on a pre-write baseline and no longer show `?` for the overwrite itself.
- Reconstructed line counts for edit/patch operations are exact and no longer displayed with `~`.
- Unknown counts are no longer hidden when an estimated or reconstructed value is also present; a total can show `+~12?`.
- Diff completeness no longer implies count accuracy: a partial or missing Diff can still have exact counts, and vice versa.
- The Diff engine uses a linear-space Myers implementation with a work budget and an exact disjoint-rewrite fast path instead of a fixed edit-distance limit. Degraded results are marked estimated with reason `diff_budget_exceeded`.
- Native Diffs and counts remain authoritative; structured-input and reconstructed data are kept in separate buckets so nothing is counted twice.

### Fixed

- Whole-file `write` overwrites no longer show `No Diff · Counts unknown`: complete submitted content is counted as full write volume.
- Multiple operations on one path in a single patch are replayed in order instead of discarding their counts as uncertain.
- Empty-file creation, deletion, moves, CRLF, missing final newlines and repeated text are handled explicitly.
- A Read that contradicts an unverifiable chain downgrades affected records with `baseline_conflict` instead of keeping false precision.
- Very large disjoint rewrites no longer fail because of the former fixed edit-distance limit.
- The release workflow passes the verified archive to npm as a local file.

### Known limitations

- OpenCode records no native Diff for `write`. Full write volume is exact for complete submitted content, but a comparison with the old file is unavailable unless an earlier complete Read or Write established the old state.
- Truncated or missing write content is shown with `~` or `?`; formatting affects the file on disk but not the submitted write volume.
- A same-content overwrite counts its full content again, because operation volume measures work, not the net file difference.
- Subagent sessions deeper than four nested task levels, or deleted/inaccessible child sessions, are skipped.
- Path aliases, symlinks and working directories not recorded in the session cannot be resolved retroactively.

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

[Unreleased]: https://github.com/chenlongapps/opencode-change-history/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.3
[0.1.2]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.2
[0.1.0]: https://github.com/chenlongapps/opencode-change-history/releases/tag/v0.1.0
