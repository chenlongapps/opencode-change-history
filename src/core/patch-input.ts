import type { ChangeKind } from "./types"

interface Operation {
  path: string
  previousPath?: string
  kind: ChangeKind
  chunks: string[][]
}

/** Read only the recorded patch grammar. No attempt to locate hunks in a file. */
export function patchOperations(input: unknown): Operation[] {
  if (typeof input !== "string") return []
  const lines = input.replaceAll("\r\n", "\n").trimEnd().split("\n")
  if (lines[0] !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") return []
  const operations: Operation[] = []
  let current: Operation | undefined
  for (const line of lines.slice(1, -1)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      current = {
        path: header[2],
        kind: header[1] === "Add" ? "added" : header[1] === "Delete" ? "deleted" : "modified",
        chunks: [[]],
      }
      operations.push(current)
      continue
    }
    if (!current || current.kind === "deleted") return []
    const move = /^\*\*\* Move to: (.+)$/.exec(line)
    if (move && current.kind === "modified" && !current.chunks[0].length) {
      current.previousPath = current.path
      current.path = move[1]
      current.kind = "moved"
    } else if (current.kind !== "added" && (line === "@@" || line.startsWith("@@ "))) {
      if (current.chunks.at(-1)?.length) current.chunks.push([])
    } else if (line === "*** End of File" && current.kind !== "added") {
      continue
    } else if (current.kind === "added" ? line.startsWith("+") : /^[ +\-]/.test(line)) {
      current.chunks.at(-1)?.push(line)
    } else {
      return []
    }
  }
  return operations.filter((entry) => entry.kind !== "added" || entry.chunks[0].length > 0)
}
