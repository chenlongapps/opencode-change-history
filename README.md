<h1 align="center">OpenCode Change History</h1>

<p align="center">Browse recorded file changes, edit history and diffs from your OpenCode terminal session.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/opencode-change-history"><img alt="npm version" src="https://img.shields.io/npm/v/opencode-change-history?style=flat-square&logo=npm" /></a>
  <a href="https://www.npmjs.com/package/opencode-change-history"><img alt="npm downloads" src="https://img.shields.io/npm/dm/opencode-change-history?style=flat-square" /></a>
  <a href="https://opencode.ai/"><img alt="OpenCode 2" src="https://img.shields.io/badge/OpenCode-2-5A67D8?style=flat-square" /></a>
  <a href="https://github.com/chenlongapps/opencode-change-history/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/chenlongapps/opencode-change-history/ci.yml?style=flat-square&branch=main&label=ci" /></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-yellow?style=flat-square" /></a>
</p>

<p align="center">
  <strong>English</strong> |
  <a href="./README.zh-CN.md">简体中文</a>
</p>

[![OpenCode Change History preview](https://raw.githubusercontent.com/chenlongapps/opencode-change-history/main/docs/assets/opencode-change-history-preview.webp)](https://www.npmjs.com/package/opencode-change-history)

### Installation

Requires **OpenCode 2**. Install the plugin with:

```sh
opencode plugin add opencode-change-history@latest
```

### Overview

**OpenCode Change History** shows the file operations recorded for the current OpenCode terminal session, with per-file totals, an edit timeline and diffs.

**No Git. No snapshots. No extra storage.** History is derived in memory from OpenCode's existing session records, so it also works in projects without Git.

### Features

- **Changes sidebar:** See cumulative written and removed lines, a change bar and a collapsible file tree. Totals update as changes arrive, with a brief highlight on recently changed files.
- **Per-file history:** Browse a numbered edit timeline, native unified diffs, full-write volume, reconstructed edit/patch diffs, subagent changes and clearly labeled partial previews.
- **Session-aware updates:** History updates as OpenCode records tool results, and supports manual refresh, staged undo, redo and committed undo.
- **OpenCode V2:** Reads native V2 tool results and recognized V1 tool records migrated into V2.

---

### Quick start

1. **View changes:** Open or create a session and show the session sidebar. The **Changes** panel lists session totals and files with recorded changes.
2. **Open history:** Click the **Changes** header, enter `/changes`, choose **Session change history** in the command palette, or click a file in the sidebar to open its latest recorded edit. The shortcut is `<leader>` then `h` (`Ctrl+X` then `h` with the default Leader).
3. **Explore edits:** Use `Tab` / `Shift+Tab` to change focus. In the file list, use the arrow keys, `Enter`, `v` (tree/list view) and `s` (sorting). In the timeline, click an edit or use `←` / `→` and `Home` / `End`. Use the arrow keys to pan the diff; `Page Up` / `Page Down` scroll the file list when it has focus, and the diff otherwise. Press `r` to refresh or `Esc` to close.

For precise counting semantics and edge cases, see [Counting rules](#counting-rules), [Subagent history](#subagent-history) and [Known limitations](#known-limitations).

### Other installation options

Alternatively, configure the TUI-only plugin directly in `~/.config/opencode/cli.json` (or `$XDG_CONFIG_HOME/opencode/cli.json`), preserving your other settings:

```json
{
  "plugins": ["opencode-change-history@latest"]
}
```

OpenCode installs the package and loads its `./tui` TSX entry. A global npm installation, separate service and build step are unnecessary. OpenCode watches `cli.json`; use `/reload` to force a reload if needed.

### UI overview

| Where | What you see |
| --- | --- |
| Session sidebar → **Changes** | Session totals and files with recorded changes. Files outside the session directory are grouped under **Other files**. |
| **Change history** in a wide terminal | Files on the left; the selected file's numbered edit history and diff on the right. Drag the divider to resize the file list. |
| **Change history** in a narrow terminal | One pane at a time. Open a file to see its history and diff, then use **‹ Files** to return. |

The last column of each file row in **Changes** and in both **Change history** file views shows the latest recorded operation for that path. Folders have no marker. Each timeline entry shows its own operation. These markers describe the recorded history; they do not report the file's current state or the net change across the session.

| Marker | Recorded operation |
| --- | --- |
| `A` | Added |
| `M` | Modified |
| `D` | Deleted |
| `R` | Renamed / Moved |
| `W` | Write, when the record doesn't establish whether it created or overwrote the file |
| `?` | Unknown operation type (operation column only) |

### Update

The installation example uses `@latest` so OpenCode can manage updates. If you pin a version in `cli.json`, update it by replacing it with a newer compatible version. See [OpenCode's plugin documentation](https://opencode.ai/docs/plugins#manage).

### Disable or uninstall

- **Disable temporarily:** add `"-opencode-change-history"` after the installation entry in `cli.json`. Remove the disable entry to enable it again.
- **Uninstall:** remove the installation and any disable entries from `cli.json`, or run `opencode plugin remove opencode-change-history@latest` (substitute the exact specifier you installed if different) and remove any disable entry. OpenCode may retain its own package cache and UI preferences. Your session history stays in OpenCode.

## How it works

The plugin pages through the current session's messages using the public OpenCode V2 client. It extracts file operations and verified file reads from successful tool results and aggregates them in memory. Tool-completion events trigger incremental updates. Switching sessions drops the previous session's in-memory history; reconnecting or refreshing reloads it from OpenCode.

The project measures **operation volume**, not the net difference between the first and last version of a file:

- A successful `write` counts the complete submitted content as written lines. A creation and an overwrite both contribute their full content, because that is what the operation wrote.
- An `edit` contributes the lines added or removed by its replacement.
- A `patch` / `apply_patch` contributes its `+` and `-` lines, including repeated updates to one path, moves, and empty-file creation.
- A deletion contributes the lines removed when a native Diff or a verified earlier state provides them.

Complete `write` input is the primary evidence for write volume. Complete `Read` results still supply baselines for `edit` and `patch` replay, and for an optional comparison with the old file when one is available. Both OpenCode Read formats are recognized: migrated `display` metadata with `lineStart`/`lineEnd`/`totalLines`, and the V2 numbered format verified against the requested `offset`/`limit`. Reads that end exactly at the limit are treated as partial, never as a complete file.

When a later complete `Read` verifies a file, the engine can reverse earlier invertible edits and patches to verify the state they produced. A `Read` that contradicts an otherwise unverifiable chain is reported as `baseline_conflict`; write volume is not rewritten by that comparison.

Diffs are produced by a linear-space Myers implementation with a work budget. Disjoint whole-file rewrites take an exact fast path. If the budget is exhausted, the result is a valid coarse Diff and its counts are marked approximate (`~`) with reason `diff_budget_exceeded`; degraded results are never presented as exact. CRLF, empty files, missing final newlines, repeated lines, and large files are handled explicitly.

A `write` is displayed as **Full write** (or **New file** for a creation): the complete submitted content as an all-add block. It is not a comparison with the previous file. When a verified earlier state exists, the old-file comparison remains available in the reconstruction engine but does not change the operation-volume counts.

See [`docs/reconstruction-audit.md`](./docs/reconstruction-audit.md) for the source audit, state model, reason codes and the remaining upstream limitations.

The plugin doesn't use Git, snapshots, the working tree, or the OpenCode database to reconstruct changes. OpenCode manages the installation cache and saves the dialog's splitter width when you resize it. The plugin stores no separate change history.

### Development diagnostics

Set `OPENCODE_CHANGE_HISTORY_DEBUG=1` to log reconstruction summaries and incomplete records, including reason codes such as `baseline_conflict`, `concurrent_file_activity`, and `diff_budget_exceeded`. Synchronization logs include the root and affected session IDs, discovery or load failures and retry attempts, possible event sequence gaps, reconnects, and incomplete history due to resource limits. A sequence gap can also contain events that OpenCode does not publish. Logs omit prompts, tool output, and file contents.

## Counting rules

- **`+` is written lines**, not the net addition from the first version to the last. A `write` counts its complete submitted content; an `edit` or `patch` counts its added lines. Repeating the same full write counts its content again, because it is another write operation.
- **`-` is removed lines**, contributed by `edit`, `patch`, and deletion operations. A full `write` contributes `-0` because this view does not claim to know the old file's delta.
- Totals measure work recorded over time. Adding 10 lines and later removing those same lines counts as **+10 / −10**.
- Successful `edit`, `patch`, `write`, migrated `apply_patch`, and tools such as Code Mode `execute` with explicit file-change metadata can contribute. Failed or unfinished calls do not count. [Inferred Shell operations](#shell-file-operations) also contribute line counts when enough session evidence exists.
- Exact counts come from complete structured tool input, recorded native data, or a verified before/after state where that state is the metric. **Reconstructed** counts for edits/patches are exact and are not shown with `~`.
- `~` marks a genuinely approximate value, such as truncated write content or a coarse Diff produced after the resource budget was exhausted.
- Unknown counts stay blank. A missing count never adds zero to a record or hides a known value. The file list, totals and change bar combine exact (including reconstructed), inferred and estimated lines. Only estimates carry `~`. The **Change history** header identifies inferred operations and flags gaps, for example **11 inferred · 1 uncounted**; the **Changes** sidebar only keeps its status line and never repeats these diagnostics.
- **No Changes** means an operation was confirmed to write no text; an empty `write` is shown as **Empty file write**. A same-content overwrite is still a full write under operation-volume semantics.
- A partial preview can accompany complete counts. Preview limits appear in the detail view. Missing native data and baseline conflicts still appear in the **Change history** header.
- Staged undo hides the affected history until redo, and the **Change history** header says so. Committed undo removes the history whose messages OpenCode deleted. Forks show the history OpenCode copied.

## Shell file operations

**Changes** and **Change history** can include AI calls to V2 `shell` and migrated `bash`. The detail view labels them **Shell · Inferred** and omits the command. Counts from these operations are kept separate from exact counts.

- **Delete** counts all lines of a complete, valid earlier file. A 10-line write followed by deletion displays `+10 -10 D`. The preview shows at most 100 lines, independently of the count.
- **Move** adds no lines for the path transfer. When the target was a known file, the plugin compares both complete files to measure the overwrite.
- **Copy** counts the source lines for a confirmed new destination. Overwriting a known file uses a comparison of both complete files. If prior destination existence is unknown, the copy appears as `W` with blank counts. Missing content or an inconclusive comparison also leaves counts blank.

Inherited content from a copy or move can inform later Shell counts, including after a replayable edit. It cannot establish a verified baseline or supply exact counts for a native edit. The copy source keeps its existing baseline.

| Command | Accepted options | Evidence required |
| --- | --- | --- |
| `rm` | `-f`, `-v` | One or more literal files. With `-f`, each path needs prior file evidence or matching verbose removal output. |
| `git rm` | `-f`, `-q` | Prior file evidence or matching removal output for each path. |
| `mv`, `git mv` | `-f`, `-v`, also `-T` for plain `mv` | One source and one unambiguous target, with evidence of a file at either end. Moves appear under the destination (`R`). |
| `cp` | `-f`, `-p`, `-v`, `-T` | One source and one unambiguous target. Prior evidence distinguishes creation (`A`) from overwrite (`M`). Unknown prior existence shows `W`. |

Options precede operands. Short flags can be combined. Supported equivalents include `--force`, `--verbose`, `--quiet` and `--no-target-directory` where applicable. Use `--` before leading dashes. Single and double quotes and literal escapes are supported. Relative POSIX paths use the call's `workdir` or the session working directory at that step.

A successful `mv old.ts new.ts` or `cp a.ts b.ts` alone leaves open whether the target is a directory. The plugin looks for prior file or absence evidence, a subsequent file read or edit as the next access, `-T`, or matching verbose output. A later recorded `ls -la` or `ls -al` in the same session can confirm a regular file at the exact destination. Only recognized long listings are used, and missing entries never prove deletion. A filename extension alone proves nothing. Verbose output matching covers common English formats.

OpenCode 2.6.7 can report `(no output, exit code 0)` for silent success. The plugin still requires a numeric zero in `metadata.exit`. With `OPENCODE_CHANGE_HISTORY_DEBUG=1`, `shell_skipped` reports call IDs, the processing stage and a reason such as `unexpected_output`, `ambiguous_target` or `missing_file_evidence`. It omits arguments, paths and tool output.

The [V2 tool](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/tool/plugin/shell.ts) must finish with [recorded exit status](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/shell/result.ts) zero. Native changes take precedence for the entire call. Background, interrupted, truncated and interactive results, recursive operations, dry runs, `git rm --cached`, expansion, pipelines, redirects and compound commands are skipped. User shell messages and non-POSIX syntax are outside this scope. No command is executed or replayed. Unrecorded changes can make prior evidence stale.

## Subagent history

- **Changes** and **Change history** include the selected session and its descendants once each. Discovery follows all pages of `session.list({ parentID })`; `session.created` makes new children visible before their tool returns. Native `subagent` and older `task` records help attribute changes to the originating turn and find children on older records.
- Each session has its own message cursor, working directory history, and undo boundary. Live events refresh the affected session; reconnect and manual refresh reconcile the tree. A failed child load retries without clearing the other sessions. Cancelled or failed runs still contribute successful file operations recorded before they stopped.
- Same-file changes preserve each session's transcript order. Across sessions, non-overlapping tool execution intervals establish when a baseline can be shared. Where operations overlap or ordering cannot be verified, native Diffs and independently exact counts remain available; history omits any Diff or counts that would require guessing the file state.

## Known limitations

- OpenCode does not record a native Diff for `write`. The operation volume is still exact for complete submitted content, but a comparison with the old file is unavailable unless an earlier complete `Read` or `write` established the old state.
- Truncated or missing write content cannot provide an exact full volume. It is shown with `~` (estimated from the recorded fragment) or left blank when no content exists.
- Formatting is not recorded as a separate tool result. Write volume reflects the submitted content, not necessarily the formatted file on disk. A later complete `Read` can prove the formatted result, but it does not rewrite the operation volume.
- Edits made outside the session's recorded tools are invisible. Unsupported Shell commands and changes made before a tool failed can leave gaps in the history. A later `Read` that contradicts the replayed chain is reported as `baseline_conflict`.
- Very large rewrites are usually exact through the disjoint fast path. If the Diff work budget is exhausted for a partially overlapping rewrite, counts are marked `~` with reason `diff_budget_exceeded`; they are never presented as exact.
- Reads with a requested limit that is fully consumed are treated as partial because the file may continue. They are not used as complete baselines.
- Code Mode limits how many changes it records and how large patches can be. Subagent discovery has no fixed nesting depth; a view is bounded to 512 sessions, 100,000 cached messages, and 512 pages per scan. Deleted children are removed. Inaccessible sessions and any scan limits are reported in diagnostics.
- OpenCode can keep child sessions after a parent commits an undo and removes its launch messages. When the plugin observes the undo or still has the removed messages cached, it can exclude the affected child work. On a fresh load, a child whose association was already erased can still appear through `parentID`, because the remaining transcript cannot establish that it was undone.
- Paths are normalized lexically. Unrecorded working directories, symlinks, and aliases across environments cannot be resolved retroactively. Moves with both paths recorded appear under the destination.

## Compatibility

This plugin targets the **OpenCode 2 CLI**. The original release targeted v2.4.2 (OpenTUI 0.9.9); Linux x86-64 PTY compatibility was also verified on v2.5.1 (OpenTUI 0.9.13) and v2.6.0 (OpenTUI 0.9.18), with Solid 1.9.17. The checks cover live file history, the diff dialog, resize and reopening a saved session. Other versions and platforms were not verified. OpenCode V1 is not supported as a host. This package has no Desktop or web UI.

Subagent synchronization follows the v2.4.2 [session list and cursor implementation](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/session.ts), [native subagent tool](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/tool/plugin/subagent.ts), and [event schemas](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/schema/src/session-event.ts), as exposed by `@opencode/client` 2.4.2.

## Local development and testing

From the repository root, use Bun 1.4.2, Node.js/npm, and `tar`:

```sh
bun install --frozen-lockfile
bun test
bun run check
npm pack --dry-run
archive=$(npm pack)
node scripts/check-package.mjs "$archive"
```

To verify the public API integration on real records, point the test at a settled parent session on a running v2.4.2 or v2.6.7 service. This test reads session records and listens for native events without modifying them:

```sh
OPENCODE_HISTORY_INTEGRATION_SESSION=ses_... OPENCODE_HISTORY_INTEGRATION_MIN_CHILDREN=10 \
  bun test tests/session-history.integration.test.ts
```

To load the source for one launch, run this from the project you want to open. Substitute the absolute path to the plugin repository:

```sh
OPENCODE_CLI_CONFIG_CONTENT='{"plugins":["/absolute/path/to/opencode-change-history"]}' opencode
```

The parser in `src/core/` processes session messages and tool results without importing the SDK or the TUI runtime. `src/session-history.ts` connects it to the SDK, and `src/tui.tsx` registers the sidebar and dialog command. See the [OpenCode TUI plugin guide](https://opencode.ai/docs/build/plugins/cli) and the [changelog](./CHANGELOG.md).

## Releasing

Run `bun run release [major|minor|patch|<version>]` to update `package.json` and both changelogs. Use `--dry-run` to preview the change. When the version change reaches `main`, CI installs dependencies, runs the tests and type check, and checks the contents of the npm archive. Release runs after CI succeeds, tags that exact commit as `v<version>`, publishes the archived bytes with npm Trusted Publishing, and creates a GitHub Release. Stable releases use `latest`; prereleases use `next`.

CI also checks pull requests. Only successful `main` push runs store a publishable archive. A successful `main` push that leaves the version unchanged only makes its archive available for a manual release.

To release by tag, choose a commit with a successful `main` push CI run and an available artifact. Push `v<version>` pointing at that commit, where `<version>` is the version in its `package.json`.

### Recover a failed release

If the Release run is still available, you can use **Re-run failed jobs**. To start a fresh Release run without changing the version:

1. Find the successful **CI** run for the original `main` commit. Copy the run ID from the end of its run URL.
2. Under **Actions → Release → Run workflow**, select **main** and enter that ID. With the GitHub CLI, use `gh workflow run release.yml --ref main -f ci_run_id=<run-id>`.
3. Release reuses the original CI artifact. It keeps an existing tag only if it points to the same commit, skips npm publication only if the registry has the same archive bytes, and creates the GitHub Release if it is missing.

If CI failed, resolve that failure before retrying the release. If the CI artifact expired or was deleted, Release stops; it cannot substitute a rebuilt archive. Recovery requires an archive produced by the current CI workflow and is available within the repository's artifact retention window. A conflicting tag, an existing GitHub draft, or an unpublished version that would move `latest` or `next` backwards also stops the release.

## License

[MIT](./LICENSE)
