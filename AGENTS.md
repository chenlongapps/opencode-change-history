# OpenCode Change History

- Run `bun test` and `bun run check` after changing parsing, history synchronization or the TUI.
- Use public OpenCode V2 SDK types and verify tool metadata and event payloads against the targeted release before adding a parser or event subscription.
- Session messages and their tool results are the only input. Keep derived data in memory. Do not read the working tree, Git, snapshots or the OpenCode database to reconstruct changes.
- Only count confirmed successful file operations. Keep missing line counts out of recorded totals; a confirmed creation may carry an explicitly approximate `~` estimate derived from submitted content, and label any preview synthesized from tool input.
- Keep the parser independent of OpenCode SDK and TUI runtime imports.
