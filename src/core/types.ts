export interface LineCounts {
  additions?: number
  deletions?: number
}

export type ChangeKind = "added" | "modified" | "deleted" | "moved" | "write" | "unknown"

export type DiffQuality = "recorded" | "reconstructed" | "partial" | "missing"

/** Exact replacement arguments recorded for an edit tool call. */
export interface EditInput {
  oldText: string
  newText: string
  replaceAll: boolean
}

/** One file operation from a patch/apply_patch tool input. */
export interface PatchOperation {
  path: string
  previousPath?: string
  kind: ChangeKind
  chunks: string[][]
}

export interface Change extends LineCounts {
  id: string
  sessionID: string
  messageID: string
  toolCallID: string
  tool: string
  time: number
  timeSource: "completion" | "start"
  path: string
  previousPath?: string
  kind: ChangeKind
  /** Additions inferred from a confirmed write's submitted content, never a recorded count. */
  estimatedAdditions?: number
  diff?: string
  fragments?: string[]
  diffQuality: DiffQuality
  source: "metadata" | "input" | "result" | "reconstructed"
  note?: string
  /** Complete text submitted to a successful write, including an empty string. */
  writtenText?: string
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
}

export interface RecordedChange extends Change {
  turn?: number
  incomplete: boolean
}

export interface Statistics {
  operations: number
  additions: number
  deletions: number
  estimatedAdditions: number
  reconstructedAdditions: number
  reconstructedDeletions: number
  reconstructed: number
  unknownAdditions: number
  unknownDeletions: number
  incomplete: number
}

export interface FileHistory extends Statistics {
  path: string
  lastModified: number
  changes: RecordedChange[]
}

export interface History extends Statistics {
  files: FileHistory[]
  staged: boolean
}