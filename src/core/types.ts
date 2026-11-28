export interface LineCounts {
  additions?: number
  deletions?: number
}

export type ChangeKind = "added" | "modified" | "deleted" | "moved" | "write" | "unknown"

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
  diff?: string
  fragments?: string[]
  diffQuality: "recorded" | "partial" | "missing"
  source: "metadata" | "input" | "result"
  note?: string
}

export interface RecordedChange extends Change {
  turn?: number
  incomplete: boolean
}

export interface Statistics {
  operations: number
  additions: number
  deletions: number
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
