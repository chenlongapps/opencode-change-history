import type { ChangeKind, PatchChunk, PatchOperation } from "./types"

/**
 * Read the recorded patch grammar. No attempt is made to locate hunks in a file.
 * Empty `Add File` operations are preserved: they represent confirmed empty files.
 */
export function patchOperations(input: unknown): PatchOperation[] {
  if (typeof input !== "string") return []
  const lines = input.replaceAll("\r\n", "\n").trimEnd().split("\n")
  if (lines[0] !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") return []
  const operations: PatchOperation[] = []
  let current: PatchOperation | undefined

  const startChunk = (operation: PatchOperation) => {
    if (!operation.chunks.length) operation.chunks.push({ lines: [] })
  }

  for (const line of lines.slice(1, -1)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      const kind: ChangeKind = header[1] === "Add" ? "added" : header[1] === "Delete" ? "deleted" : "modified"
      current = { path: header[2], kind, chunks: [{ lines: [] }] }
      operations.push(current)
      continue
    }
    if (!current) return []
    const move = /^\*\*\* Move to: (.+)$/.exec(line)
    if (move) {
      if (current.kind !== "modified") return []
      current.previousPath = current.path
      current.path = move[1]
      current.kind = "moved"
      continue
    }
    if (line === "*** End of File") {
      const chunk = current.chunks.at(-1)
      if (chunk) chunk.endOfFile = true
      continue
    }
    if (current.kind !== "added" && (line === "@@" || line.startsWith("@@ "))) {
      startChunk(current)
      const chunk = current.chunks.at(-1)!
      if (chunk.lines.length) current.chunks.push({ lines: [] })
      continue
    }
    if (current.kind === "added") {
      if (!line.startsWith("+")) return []
      startChunk(current)
      current.chunks.at(-1)!.lines.push(line)
      continue
    }
    if (current.kind === "deleted") {
      // Delete File carries no content in this grammar; a stray line is invalid.
      return []
    }
    if (!/^[ +\-]/.test(line)) return []
    startChunk(current)
    current.chunks.at(-1)!.lines.push(line)
  }

  for (const operation of operations) {
    if (operation.kind === "added") {
      const chunks = operation.chunks.filter((chunk) => chunk.lines.length)
      operation.addedContent = addedContent(chunks)
    }
    operation.chunks = operation.chunks.filter((chunk) => chunk.lines.length)
    if (!operation.chunks.length) operation.chunks = []
  }
  return operations
}

function addedContent(chunks: PatchChunk[]): string {
  const lines = chunks.flatMap((chunk) => chunk.lines.map((line) => line.slice(1)))
  if (!lines.length) return ""
  const endOfFile = chunks.at(-1)?.endOfFile === true
  return lines.join("\n") + (endOfFile ? "" : "\n")
}

/** Exact counts from structured chunks, independent of any file baseline. */
export function patchCounts(operation: PatchOperation): { additions: number; deletions: number } | undefined {
  if (operation.kind === "added") {
    const content = operation.addedContent ?? ""
    const lines = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length
    return { additions: lines, deletions: 0 }
  }
  if (operation.kind === "deleted") return undefined
  let additions = 0
  let deletions = 0
  for (const chunk of operation.chunks) {
    for (const line of chunk.lines) {
      if (line.startsWith("+")) additions++
      else if (line.startsWith("-")) deletions++
    }
  }
  return { additions, deletions }
}