# Changelog

English · [简体中文](./CHANGELOG.zh-CN.md)

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.1] - 2026-12-23

### Changed

- The **Changes** sidebar keeps only its status line (`Loading changes…`, errors, `No recorded file changes.`). Inferred operations, baseline conflicts, reconstructed counts and staged-undo notes now appear only in the **Change history** header, so the sidebar no longer repeats them.

## [0.3.0] - 2026-12-23

### Added

- Show inferred file operations from successful AI `rm`, `mv`, `cp`, `git rm` and `git mv` calls. Skip ambiguous targets and require per-path evidence for forced deletions. Details label Shell inference and optional deletion previews.
- Recognize OpenCode 2.6.7 silent Shell results, verify ambiguous destinations from recorded long listings, and report skipped calls with redacted debug reasons.

### Changed

- Include inferred deletion, new-copy and overwrite lines in displayed counts and the change bar. Pure moves add no lines. Inherited contents remain separate from verified baselines.
- Leave unknown counts blank, consolidate Shell and coverage notes, and show preview limits only in details.

## [0.2.1] - 2026-12-17

### Fixed

- Fix npm optional peer resolution with the OpenTUI versions used by OpenCode 2.5.1 and 2.6.0, while preserving support for 2.4.2.
- Document verified Linux TUI compatibility on OpenCode 2.5.1 and 2.6.0.

## [0.2.0] - 2026-12-11

### Added

- The **Changes** sidebar and both **Change history** file views show the latest recorded operation for each file as a colored `A`, `M`, `D`, `R`, `W`, or `?` in a fixed rightmost column. Each timeline entry shows its own operation type, and the markers remain visible in narrow layouts.

## [0.1.6] - 2026-11-30

### Fixed

- A newly created session is no longer reported as deleted when its first history lookup races the session record being committed. Not-found results are retried before deletion is reported, so a transient lookup failure cannot leave the **Changes** sidebar stuck on an error.

## [0.1.5] - 2026-11-30

### Changed

- The **Changes** sidebar now stays visible when a session has no recorded changes, showing `0 files` instead of disappearing. Loading and error states are still shown there, so the plugin never looks disabled.

## [0.1.4] - 2026-11-30

### Added

- A plugin preview and quick-start guide in both READMEs, with installation and navigation instructions for OpenCode 2.
- Manual release and recovery from a successful `main` CI run. A `v<version>` tag push can also publish if the tagged commit has a verified CI archive and its package version matches the tag.

### Changed

- Open the full history by clicking the **Changes** sidebar header. The separate **View details ›** row has been removed; clicking a file still opens its latest recorded edit.
- CI runs on pull requests and pushes to `main`. A version bump on `main` triggers release after CI succeeds: Release tags the exact commit and publishes the same npm archive that CI verified.
- Release checks the archive checksum before publishing. A retry skips npm publication only if the published bytes match the verified archive, and publishing an older version cannot move `latest` or `next` backward.

## [0.1.3] - 2026-11-30

### Added

- **Subagent history**: **Changes** and **Change history** now include the selected session and all of its descendants, each counted once. Children are discovered through every page of `session.list({ parentID })`, and `session.created` makes a new child visible before its tool returns.
- Native `subagent` records (and legacy `task` records) attribute changes to the originating turn and help discover children in older transcripts.
- Per-session message cursors, working-directory history and undo boundaries. Live events refresh only the affected session; a reconnect or manual refresh reconciles the whole tree.
- Cross-session ordering via tool execution intervals: when intervals for a shared file do not overlap, a baseline may be carried across sessions. Overlapping or unverifiable order keeps native Diffs and independently exact counts, with reason code `concurrent_file_activity`.
- An opt-in integration test that verifies loading of subagent trees through the public paginated API on a running OpenCode service.
- `bun run release` script (`scripts/bump-version.ts`) that bumps the package version and keeps both changelogs in sync, with `--dry-run` support.
- CI accepts a `release_tag` input for `workflow_call`, so the release workflow can verify a tag it is about to create.

### Changed

- Subagent discovery no longer stops after four nested `task` levels. A single view is bounded to 512 sessions, 100,000 cached messages and 512 pages per scan; reached limits are reported in diagnostics.
- The release workflow now also triggers on `package.json` changes to `main`: it detects a new version, runs CI against the computed tag, creates the tag at the verified commit and then publishes. Publication is serialized in one concurrency group.
- Sync diagnostics report the root and affected session IDs, discovery or load failures and retry attempts, possible event sequence gaps, reconnects, and history truncated by resource limits. Logs still omit prompts, tool output and file contents.

### Fixed

- A transient message or child-discovery failure is retried with backoff (250 ms, 1 s, 4 s) instead of leaving the view permanently incomplete, and a failing child no longer blocks the rest of the tree from syncing.
- Cancelled or failed runs still contribute file operations that were confirmed successful before they stopped.
- Committing an undo now excludes child work launched by the removed messages, while each session keeps its own independent undo boundary.

### Known limitations

- OpenCode can keep a child session after a parent commits an undo and removes its launch messages. If the plugin observed the undo or still caches those messages, the child work is excluded; on a fresh load a child whose association was already erased can still appear through `parentID`.
- Inaccessible sessions and scans stopped by a resource limit appear in diagnostics only; the view does not claim to be complete.
- Cross-session baselines require non-overlapping recorded tool intervals. Where that cannot be established, counts and Diffs that would need a guessed file state are omitted.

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
