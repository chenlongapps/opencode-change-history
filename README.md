# OpenCode Change History

English · [简体中文](./README.zh-CN.md)

View the file changes recorded for the current [OpenCode](https://opencode.ai/) terminal session, with per-file totals, edit history, and diffs.

**No Git. No Snapshots. No Extra Storage.** Change history is derived in memory from OpenCode's existing session records, even in projects without Git.

## Features

- A **Changes** sidebar with cumulative line counts, an additions/deletions bar, and a collapsible file tree.
- A **Change history** dialog with a per-file timeline, native unified diffs, reconstructed diffs for whole-file writes, and clearly labeled partial previews.
- Updates as OpenCode records tool results, with manual refresh and support for staged undo, redo, and committed undo.
- Support for native OpenCode V2 tool results and recognized V1 tool records migrated into V2.

## UI overview

| Where | What you see |
| --- | --- |
| Session sidebar → **Changes** | Session totals and the files with recorded changes. Files outside the session directory are grouped under **Other files**. |
| **Change history** in a wide terminal | Files on the left; the selected file's numbered edit history and diff on the right. Drag the divider to resize the file list. |
| **Change history** in a narrow terminal | One pane at a time. Open a file to see its history and diff, then use **‹ Files** to return. |

## Install from npm

Use **OpenCode CLI v2.4.2**, the compatibility target for this release. Install the plugin with:

```sh
opencode plugin add opencode-change-history@latest
```

Or add the same entry to `~/.config/opencode/cli.json` (or `$XDG_CONFIG_HOME/opencode/cli.json`), preserving your other settings:

```json
{
  "plugins": ["opencode-change-history@latest"]
}
```

OpenCode installs the package and loads its `./tui` TSX entry. This is a TUI-only plugin, so configure it in `cli.json`. A global npm installation, separate service, and build step are unnecessary. OpenCode watches `cli.json`; use `/reload` if you need to force a reload.

## Usage

1. Open or create a session and show the session sidebar to see **Changes**.
2. Select **View details ›**, enter `/changes`, or choose **Session change history** in the command palette. The shortcut is `<leader>` then `h` (`Ctrl+X` then `h` with the default Leader). Clicking a file in the sidebar opens its latest recorded edit directly.
3. Use `Tab` / `Shift+Tab` to change focus. In the file list, use the arrow keys to navigate, `Enter` to open a file, `v` to toggle the tree/list view, and `s` to change sorting. In the timeline, click a numbered edit or use `←` / `→` and `Home` / `End`. In the diff, use the arrow keys to pan. `Page Up` / `Page Down` scroll the file list when it has focus, and the diff otherwise. Press `r` to refresh or `Esc` to close the dialog.

## Update

The installation example uses `@latest` so OpenCode can manage updates. If you pin a version in `cli.json`, update it by replacing it with a newer compatible version. See [OpenCode's plugin documentation](https://opencode.ai/docs/plugins#manage).

## Disable or uninstall

- **Disable temporarily:** add `"-opencode-change-history"` after the installation entry in `cli.json`. Remove the disable entry to enable it again.
- **Uninstall:** remove the installation and any disable entries from `cli.json`, or run `opencode plugin remove opencode-change-history@latest` (substitute the exact specifier you installed if different) and remove any disable entry. OpenCode may retain its own package cache and UI preferences. Your session history stays in OpenCode.

## How it works

The plugin pages through the current session's messages using the public OpenCode V2 client. It extracts file operations from successful tool results and aggregates them in memory. Tool-completion events trigger incremental updates. Switching sessions drops the previous session's in-memory history; reconnecting or refreshing reloads it from OpenCode.

While aggregating, the plugin maintains an in-memory text baseline for each path. Successful `write` calls supply the submitted text, and recorded `edit`, `patch`, and `apply_patch` diffs update that baseline after strict context validation. When a `write` overwrites a file without a native Diff, the plugin compares the saved baseline with the new text and labels the resulting Diff **Reconstructed**. Native Diffs always take priority and are never also counted as reconstructed. Failed patch validation, truncated content, unknown modifications, and detected formatting discard the baseline instead of producing a precise-looking result.

The plugin doesn't use Git, snapshots, the working tree, or the OpenCode database to reconstruct changes. OpenCode manages the installation cache and saves the dialog's splitter width when you resize it. The plugin stores no separate change history.

## Counting rules

- Totals measure work recorded over time. Adding 10 lines and later removing those same lines counts as **+10 / −10**.
- Successful `edit`, `patch`, `write`, migrated `apply_patch`, and tools such as Code Mode `execute` with explicit file-change metadata can contribute. Failed or unfinished calls and shell commands without structured file-change results do not count.
- Known native line counts contribute to confirmed totals. `?` means counts are incomplete; a wholly unknown direction may be omitted. The bar uses known counts only.
- `~` marks a display total that includes estimated added lines from a confirmed `write` creation or line counts from a reconstructed whole-file write. These values stay out of confirmed totals, and summaries report how many operations were reconstructed.
- **Reconstructed** means the plugin compared the new write text with a trusted in-memory baseline from earlier session records. The Diff and counts are derived, not native. **No Changes** means a successful operation was confirmed to leave the text unchanged. **Partial** marks records lacking a full diff or complete line counts, and **Counts unknown** means no reliable comparison was possible. Previews synthesized from tool input are labeled and cannot confirm changes.
- Staged undo hides the affected history until redo. Committed undo removes the history whose messages OpenCode deleted. Forks show the history OpenCode copied; subagent changes appear in their own sessions.

## Known limitations

- Edits made outside the session's recorded tools are invisible. Shell changes without metadata, and file changes a tool made before failing, cannot be reconstructed.
- Reconstruction needs a trusted baseline: a successful `write` with complete submitted text, or a recorded edit/patch diff that applies cleanly. A session that begins with an overwrite has no baseline for that first overwrite; later complete writes establish one again.
- Reconstructed counts reflect the submitted write text and recorded diffs. If OpenCode formatted the file after the write without recording that fact, the reconstructed result can differ from the formatted file.
- Very large whole-file rewrites that exceed the in-memory Diff edit limit remain `Counts unknown` instead of receiving an approximate line count.
- Code Mode limits how many changes it records and how large patches can be. `write` records without content (for example, truncated input) are not used as baselines.
- Paths are normalized lexically. Unrecorded working directories, symlinks, and aliases across environments cannot be resolved retroactively. Moves with both paths recorded appear under the destination.

## Compatibility

This release targets **OpenCode CLI v2.4.2** (OpenCode V2, OpenTUI 0.9.9, Solid 1.9.17). Other OpenCode versions and platforms are not covered by the release verification. OpenCode V1 is not supported as a host. This package has no Desktop or web UI.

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

To load the source for one launch, run this from the project you want to open. Substitute the absolute path to the plugin repository:

```sh
OPENCODE_CLI_CONFIG_CONTENT='{"plugins":["/absolute/path/to/opencode-change-history"]}' opencode
```

The parser in `src/core/` processes session messages and tool results without importing the SDK or the TUI runtime. `src/session-history.ts` connects it to the SDK, and `src/tui.tsx` registers the sidebar and dialog command. See the [OpenCode TUI plugin guide](https://opencode.ai/docs/build/plugins/cli) and the [changelog](./CHANGELOG.md).

## License

[MIT](./LICENSE)
