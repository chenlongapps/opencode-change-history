export interface LineCounts {
  additions?: number
  deletions?: number
}

export type ChangeKind = "added" | "modified" | "deleted" | "moved" | "write" | "unknown"

/** How complete the visible Diff is. `full` is a complete submitted write, not a comparison with the old file. */
export type DiffQuality = "recorded" | "reconstructed" | "full" | "partial" | "missing"

/**
 * How trustworthy the line counts are, independently of `DiffQuality`.
 *
 * - `recorded`: OpenCode recorded the counts or a Diff that validates them.
 * - `derived`: computed from complete structured tool input (edit strings or patch chunks).
 * - `reconstructed`: computed from a verified before/after file state.
 * - `estimated`: the best available value, explicitly approximate and shown with `~`.
 * - `inferred`: a Shell operation measured from session evidence, kept outside exact totals.
 * - `unknown`: no trustworthy value.
 */
export type CountQuality = "recorded" | "derived" | "reconstructed" | "estimated" | "inferred" | "unknown"

/**
 * Why a record has no exact counts. Codes are stable and safe to log; details never
 * contain file contents.
 */
export type ReasonCode =
  | "no_baseline"
  | "baseline_conflict"
  | "concurrent_file_activity"
  | "truncated_input"
  | "truncated_output"
  | "truncated_read"
  | "partial_read"
  | "missing_input"
  | "ambiguous_replace"
  | "edit_not_found"
  | "patch_apply_failed"
  | "delete_without_content"
  | "diff_budget_exceeded"
  | "trailing_newline_unknown"
  | "formatting_uncertain"
  | "native_diff_invalid"
  | "unsupported_tool"
  | "path_unknown"
  | "invalid_read"
  | "partial_diff"
  | "missing_diff"

/** Exact replacement arguments recorded for an edit tool call. */
export interface EditInput {
  oldText: string
  newText: string
  replaceAll: boolean
  /** Replacement count reported by a successful OpenCode edit result. */
  replacements?: number
}

/** One hunk from a patch/apply_patch tool input. */
export interface PatchChunk {
  /** Raw `+`, `-` and ` ` prefixed lines. */
  lines: string[]
  /** The hunk was explicitly marked `*** End of File`. */
  endOfFile?: boolean
}

/** One file operation from a patch/apply_patch tool input. */
export interface PatchOperation {
  path: string
  previousPath?: string
  kind: ChangeKind
  chunks: PatchChunk[]
  /** Exact submitted content for an `Add File` operation. */
  addedContent?: string
}

/** Bounds on when the tool could have observed or changed the file. */
export interface ToolInterval {
  start: number
  end?: number
}

export interface Change extends LineCounts {
  id: string
  sessionID: string
  messageID: string
  toolCallID: string
  tool: string
  time: number
  timeSource: "completion" | "start"
  interval?: ToolInterval
  path: string
  previousPath?: string
  kind: ChangeKind
  /** Additions that are only approximate; shown with `~` and never mixed into `additions`. */
  estimatedAdditions?: number
  /** Deletions that are only approximate; shown with `~` and never mixed into `deletions`. */
  estimatedDeletions?: number
  diff?: string
  fragments?: string[]
  diffQuality: DiffQuality
  countsQuality?: CountQuality
  source: "metadata" | "input" | "result" | "reconstructed" | "inferred"
  /** Machine-readable reason for an estimated or unknown count. */
  reason?: ReasonCode
  /** Short, content-free explanation safe for diagnostics and the UI. */
  reasonDetail?: string
  note?: string
  /** Complete text submitted to a successful write, including an empty string. */
  writtenText?: string
  /** True when the submitted content is complete and can be counted as written lines. */
  submittedComplete?: boolean
  /** False when a write's recorded text is missing, truncated or may have been reformatted. */
  writtenComplete?: boolean
  /** Replacement arguments available when an edit result has no native Diff. */
  editInput?: EditInput
  /** A structured patch operation available when a patch result has no native Diff. */
  patchOperation?: PatchOperation
  /** The operation is confirmed to have left the text unchanged. */
  noChanges?: boolean
  /** The recorded Diff may describe a later state and must not update the in-memory baseline. */
  stateUncertain?: boolean
  /** Native metadata reported a format pass, so submitted text is not the final file. */
  formatted?: boolean
}

export interface RecordedChange extends Change {
  turn?: number
  /** Counts are unknown, not merely accompanied by a partial Diff. */
  incomplete: boolean
}

/**
 * A Read tool result that can serve as a content baseline.
 *
 * - `complete`: the whole file is known (the trailing newline may still be unknown).
 * - `prefix`: lines 1..endLine are known.
 * - `segment`: a middle or trailing range is known.
 */
export interface FileRead {
  id: string
  sessionID: string
  messageID: string
  toolCallID: string
  tool: string
  time: number
  interval?: ToolInterval
  path: string
  state: "complete" | "prefix" | "segment"
  /** Known lines joined with `\n`; a trailing newline is never included. */
  text: string
  startLine: number
  endLine: number
  totalLines?: number
  eol: "\n" | "\r\n"
  /** Complete reads from legacy display metadata may know this; Read strips it upstream. */
  finalNewline?: boolean
  source: "read"
  reason?: ReasonCode
  reasonDetail?: string
}

export interface HistoryDiagnostics {
  /** Incomplete/estimated records with content-free details. */
  records: Array<{
    id: string
    path: string
    tool: string
    messageID: string
    kind: ChangeKind
    reason: ReasonCode
    detail?: string
    countsQuality: CountQuality
    diffQuality: DiffQuality
    baseline: string
    source: string
  }>
  reasons: Partial<Record<ReasonCode, number>>
  reads: number
  conflicts: number
}

export interface Statistics {
  operations: number
  /** Shell operations, including those without usable counts. */
  inferred: number
  inferredAdditions: number
  inferredDeletions: number
  /** Non-routine gaps or conflicts, counted once per operation. */
  issues: number
  /** Exact additions from recorded or derived data. */
  additions: number
  /** Exact deletions from recorded or derived data. */
  deletions: number
  /** Approximate additions; kept out of `additions`. */
  estimatedAdditions: number
  /** Approximate deletions; kept out of `deletions`. */
  estimatedDeletions: number
  /** Exact additions verified by reconstruction, separate from additions. */
  reconstructedAdditions: number
  /** Exact deletions verified by reconstruction, separate from deletions. */
  reconstructedDeletions: number
  reconstructed: number
  unknownAdditions: number
  unknownDeletions: number
  /** Records whose line counts are unknown. */
  incomplete: number
  /** Records whose visible Diff is partial or missing while counts may still be exact. */
  partialDiffs: number
  reasons: Partial<Record<ReasonCode, number>>
}

export interface FileHistory extends Statistics {
  path: string
  lastModified: number
  changes: RecordedChange[]
}

export interface History extends Statistics {
  files: FileHistory[]
  staged: boolean
  diagnostics?: HistoryDiagnostics
}
