# Reconstruction and counting audit

This document records the source audit, the recovery model, and the evidence used to
remove avoidable `~` / `?` / **Partial** states from OpenCode Change History.

The project measures **operation volume**, not the net difference between a file's
first and last version. A complete `write` counts its full submitted content; an
`edit`/`patch` counts the lines it added or removed.

## Scope

Audited files:

- `src/core/parser.ts` — tool result extraction, Read observations, native metadata
- `src/core/content.ts` — edit and structured-patch replay
- `src/core/history.ts` — message ordering, deduplication, statistics
- `src/core/diff.ts` — line model, unified Diff generation, patch application, counts
- `src/core/patch-input.ts` — `*** Begin Patch` grammar
- `src/core/read.ts` — verified Read baselines (new)
- `src/core/reconstruct.ts` — state engine and backward reconstruction (new)
- `src/core/presentation` consumers in `src/ui/presentation.tsx`, `history-nav.tsx`,
  `changes-sidebar.tsx`, `changes.tsx`
- `src/core/types.ts` — public data model

Validation was performed against the local OpenCode 2.4.2 database (read-only):

- 2,760+ sessions with assistant messages at audit time
- 12,695 file-changing operations: 7,618 `patch`, 2,733 `edit`, 921 `write`, 1,423 migrated `apply_patch`
- Over 18,000 parsed file-Read results used as potential checkpoints
- 0 parser or aggregation errors

## Upstream data shapes verified

| Source | Verified shape | Use |
| --- | --- | --- |
| Migrated Read | `metadata.display = { type: "file", path, text, lineStart, lineEnd, totalLines, truncated }` | Complete baseline when the range covers all lines and neither truncation flag is set |
| V2 Read | `input.path`, optional `offset`/`limit`; result header `Read file PATH, lines A-B` plus `N: line` rows; `metadata.truncated` | Complete baseline when `A = 1` and the returned count is smaller than `limit`, or when no limit was requested and output was not truncated |
| `write` | `input.path` or `input.filePath`, complete `input.content`; result `Created` / `Wrote`; metadata `truncated`, optional `exists` | Exact full-write volume from submitted content; after-state for later edit/patch replay |
| `edit` | `input.oldString`, `input.newString`, optional `replaceAll`; result `(N replacements)`; native `files[].patch` / V1 `diff` | Exact counts and state replay; reverse replay |
| `patch` / `apply_patch` | `input.patchText` with `*** Begin Patch` grammar; native `metadata.files[]` patches and counts | Exact counts from chunks; state replay; reverse replay |
| Native Diff | Unified hunks, `\ No newline at end of file`, optional `Index:` header | Authoritative recorded counts and Diff when valid |
| `execute` / third-party tools | `metadata.files[]` with optional patch/counts | Recorded counts; state replay when a Diff is present |
| Session ancestry | `session.list({ parentID })` returns `SessionInfo.parentID` and opaque cursors; `session.created.data.parentID` is available before tool completion | Recursive discovery and live updates; each child has its own transcript and revert boundary |
| `subagent` / legacy `task` | Native `metadata.sessionID` and follow-up `input.sessionID`; legacy `metadata.sessionId`, `input.task_id`, and `<task id="...">` | Turn attribution and compatibility discovery |

Important upstream gaps confirmed:

- `write` never records a native Diff or the previous file content.
- Formatting passes are not recorded as a separate tool result or metadata key in the
  verified 2.4.2 records.
- V2 Read strips the trailing newline; a Read cannot prove whether the file ended with
  one.
- A Read that exactly consumes its `limit` may or may not be complete.

## Code paths that produced estimates or unknown values before the refactor

| Path | Symptom | Root cause | Resolution |
| --- | --- | --- | --- |
| `write` with no native Diff | `No Diff · Counts unknown` for every overwrite | The old model tried to reconstruct a delta and required a before-state | Counts now use the complete submitted content as full write volume; no before-state is required |
| First `write` in a session | `?` even for later writes | Single mutable baseline with no checkpoint/backward pass | Full write volume is baseline-independent; the state engine still tracks content for later edits/patches |
| `write` creation | `~estimatedAdditions` | Submitted text treated as approximate even when it is the only exact content evidence | Creation and overwrite both count complete submitted content as exact `derived` volume |
| `edit` fallback from input | `partial`, counts unknown | Preview prefixes were counted as file lines, not a Diff | Exact local line Diff of `oldString` → `newString`, multiplied by the recorded replacement count |
| `patch` fallback from input | `partial`, counts unknown | Chunks were rendered as a snippet without counting `+`/`-` lines | Exact chunk counts; chunks replay sequentially, including repeated paths |
| Repeated path in one patch | Counts nulled as `stateUncertain` | Assumption that every entry could contain later formatted text | Per-entry native counts retained; structured input replayed in order for state |
| Read tool results | Ignored entirely | Parser only handled file-changing tools | New `read.ts` parser and state checkpoints |
| `write` overwrite | Reconstructed delta shown with `~` | Count bucket conflated with estimate bucket and tried to infer the old file | Full write volume is exact `derived` and displayed as an all-add Full write, without `~` |
| Unknown + estimate | Unknown marker hidden | Label logic suppressed `?` whenever an estimate existed | Labels show both, e.g. `+~12?` |
| Fixed Myers cap | Huge rewrites stayed unknown | `maxEditDistance = 2000` | Linear-space Myers with work budget; exact disjoint fast path; coarse results marked estimated |
| Failed patch/edit context | Baseline silently stale or lost | Single state map with no conflict handling | Strict replay; failed replay invalidates only dependent records; later Read conflicts downgrade with `baseline_conflict` |
| Trailing newline | Incorrect counts for newline-only changes | Model dropped trailing-newline state | Tri-state final newline; newline-only changes count 1/1 when both sides are known; unknown stays `?` with reason |
| CRLF | State restore risk | Normalization without restoring line endings | State retains `\n`/`\r\n`; generated patches round-trip CRLF |
| Empty file | Missing creation/deletion evidence | Empty `Add File` filtered out; empty content ambiguous | Empty file is a distinct complete state with 0/0 counts |
| Moves | Baseline dropped | Move only carried counts, not content when no Diff existed | Moves carry state; pure rename is 0/0 exact |
| Deletes | Counts depended only on native Diff | No pre-image recovery | Counts from verified before-state; native deletion Diff can recover content for backward replay |
| Diagnostics | No reasons | No reason model | Stable `ReasonCode`s, `HistoryDiagnostics`, opt-in logging |

## State model

`ContentState` has five forms:

- `absent` — the file does not exist.
- `complete` — all lines are known; `finalNewline` is `true`, `false`, or `undefined`
  when only a Read supplied the content.
- `partial` — a known prefix or segment, never used as a complete write baseline.
- `unknown` — the content can no longer be trusted.
- Empty file is `complete` with zero lines.

Forward processing:

1. A complete Write supplies exact full-write volume and sets the after-state for later edit/patch replay.
2. A complete Read sets a checkpoint. If it contradicts the current state, only
   baseline-dependent records since the previous checkpoint are downgraded.
3. Edits replay `oldString` → `newString` with occurrence checks; `replaceAll` uses the
   recorded replacement count or a verified baseline occurrence count.
4. Patches replay chunks in order with backtracking for ambiguous context.
5. Native Diffs and counts always win for edits, patches and third-party tools. Writes
   always use complete submitted content as full operation volume.

Backward processing:

1. Start from every later complete Read.
2. Reverse invertible edits and patches.
3. If a formatter changed insert-only edit text, use a line-level inverse only when the
   recovered state matches the write's submitted content exactly.
4. Recompute earlier edit/patch records from their stored before-state and the recovered
   after-state. Write volume is not rewritten by a later Read.
5. If a contradiction cannot be reversed, mark `baseline_conflict`; never guess.

## Counting model

Each record carries three independent qualities:

- `countsQuality`: `recorded`, `derived`, `reconstructed`, `estimated`, `unknown`
- `diffQuality`: `recorded`, `reconstructed`, `full`, `partial`, `missing`
- `source`: `metadata`, `input`, `result`, `reconstructed`

Rules:

- `recorded`, `derived`, and `reconstructed` counts are exact and contribute to the
  exact totals (`additions` / `deletions` plus the informational
  `reconstructedAdditions` / `reconstructedDeletions` subset).
- `estimated` counts contribute only to `estimatedAdditions` / `estimatedDeletions` and
  display with `~`. They are not counted as incomplete because the magnitude is known.
- `unknown` contributes only to `unknownAdditions` / `unknownDeletions` and displays `?`.
- A `write` contributes its complete submitted content to `additions` and `0` to
  `deletions`. Its Diff is a **full-write** all-add block, not a comparison with the old
  file.
- Native and reconstructed data are never both added for the same record.
- A partial or missing Diff does not make exact counts unknown. The dialog lists partial
  Diffs separately from unknown counts, and a file row shows **Partial** when either
  condition applies.
- An estimate never hides an unknown record; labels can combine both markers.

## Diff algorithm

- Line model handles empty files, CRLF, trailing newlines, repeated lines and files
  without a final newline.
- Linear-space Myers divide-and-conquer, with:
  - common prefix/suffix trimming
  - an exact fast path when the two sides share no line (delete-all + insert-all is
    already minimal)
  - a work budget; budget exhaustion returns a valid coarse Diff with `minimal: false`
- Generated patches use standard unified hunks, context 3, CRLF restoration and
  `\ No newline at end of file` markers.
- `applyPatch` validates every context/removed line and header count; `invertPatch`
  supports reverse replay.
- Fuzzing against a dynamic-programming LCS oracle (5,000 random cases) found zero
  incorrect or non-minimal edit scripts.
- A 5,000-line fully disjoint rewrite is exact in roughly 26 ms; it no longer hits a
  fixed edit-distance limit.

## Complex scenarios

| Scenario | Behavior |
| --- | --- |
| First overwrite of a pre-existing file | Full submitted write volume is exact; a comparison with the old file needs a complete Read or earlier Write |
| Empty edit | 0/0, `No Changes` |
| Empty write | 0/0, **Empty file write** |
| Empty file creation/deletion | 0/0 exact, distinct from absent |
| Repeated edits to one file | State chained; exact per-operation counts |
| Same-content overwrite | Full content counted again as operation volume |
| Repeated path in one patch | Chunks replayed in order; per-operation counts retained |
| Delete / move / rename | State carried or cleared; pure rename 0/0; deletion counts from before-state or native Diff |
| Automatic formatting | Write volume reflects submitted content; a later complete Read proves the formatted file but does not rewrite the volume. Edit/patch state can be verified backwards |
| Truncated tool output | Write volume is estimated from the recorded fragment (`~`) or unknown (`?`); Read output is never a complete baseline |
| Code Mode | Structured `execute` file metadata retained, including when the program later failed |
| Subagents | Discovered through API pagination and live creation events; independent transcript, directory, and revert boundary; visited IDs and scan budgets bound the traversal |
| Session recovery / fork | Ordered by server sequence; duplicate change IDs skipped |
| Undo / redo | Boundary re-evaluated from remaining messages; history rebuilt in memory |
| Concurrent tools / duplicate events | Within-session order preserved; non-overlapping tool intervals can share baselines across sessions. Overlapping or unordered access breaks replay on shared paths; IDs deduplicate repeated deliveries |
| `replaceAll` without a count | Exact when a verified baseline supplies the occurrence count; otherwise `ambiguous_replace` |
| Unknown trailing newline | Write volume is unaffected; newline-only edit/diff comparisons can stay `?` with `trailing_newline_unknown` instead of guessing |

## Diagnostics

`OPENCODE_CHANGE_HISTORY_DEBUG=1` logs:

- session totals, exact/estimated/unknown counts, Read count, conflict count
- reason-code histogram
- one record per incomplete/partial change: path, tool, message ID, kind, reason,
  detail, count quality, Diff quality, baseline kind, source

No file contents are logged. `HistoryDiagnostics` is attached only when there is
something to report.

## Test coverage

- `tests/parser.test.ts` — native metadata, Read extraction, V1/V2 shapes, summaries,
  repeated paths, moves, truncation
- `tests/reconstruction.test.ts` — the real eight-step transcript, full-write volume,
  staged undo, failed context, truncated writes, patch replay, moves/deletes
- `tests/session-history.test.ts` — child-session discovery, parent undo hiding child changes, live child updates
- `tests/recovery.test.ts` — Read baselines (both formats), partial/truncated reads,
  full write volume, backward reconstruction, verified reformatting, conflicts,
  empty/CRLF/newline cases, large rewrites, coarse-Diff estimates, repeated patch
  paths, diagnostics redaction, real session fixtures
- `tests/fixtures/real-sessions.ts` — generated by
  `scripts/capture-test-fixtures.ts` from real OpenCode 2.4.2 sessions
- `scripts/audit-sessions.ts` — read-only full-database verification of Diff/count
  consistency, statistics sums and remaining reasons
- UI tests — full writes show exact written volume without `~`; unknown is not hidden by estimates

## Remaining upstream limitations

Audited across all 2,760+ local sessions at audit time:

- 12,695 operations
- 451,155 exact lines counted
- 0 incomplete records
- 0 estimated records in this database; the budget path is covered by a direct test
- 0 Diff/count mismatches among Diffs presented as complete (`unifiedCounts` revalidated every recorded, reconstructed and full-write Diff)
- 43 partial Diffs whose visible hunks do not fully account for the recorded totals are explicitly marked **Partial**, mostly legacy delete patches that omit a trailing empty line
- 0 statistics/sum mismatches (every file and session total re-summed from its changes)
- 0 errors

Complete `write` operations no longer depend on a pre-write baseline, so the previous
82 `no_baseline` and 31 `trailing_newline_unknown` write records are now exact
full-write volumes.

Other limits that cannot be solved from session messages alone:

- A comparison with the old file for an overwrite requires an earlier complete Read or Write. The operation volume itself is always available for complete submitted content.
- Truncated or missing write content cannot provide an exact full volume.
- Formatting that happens without a later complete Read is unobservable, and it does not change submitted write volume.
- External/Shell changes not represented by a recorded tool are unobservable.
- Deleted children are excluded, and diagnostic logs report inaccessible sessions and scan limits. A fresh transcript cannot identify an undone child launch if OpenCode has already deleted its parent message and retained the child.
- Path aliases, symlinks and unrecorded working directories cannot be resolved
  retroactively.
