import type { LineCounts } from "./types"

export function unifiedCounts(patch: string): Required<LineCounts> | undefined {
  let oldLines = 0
  let newLines = 0
  let additions = 0
  let deletions = 0
  let hunks = 0
  for (const line of patch.replaceAll("\r\n", "\n").split("\n")) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?:.*)$/.exec(line)
    if (header) {
      if (oldLines || newLines) return
      oldLines = Number(header[1] ?? 1)
      newLines = Number(header[2] ?? 1)
      hunks++
      continue
    }
    if (line === "\\ No newline at end of file") continue
    if (!hunks) continue
    if (!oldLines && !newLines && line === "") continue
    switch (line[0]) {
      case "+":
        additions++
        newLines--
        break
      case "-":
        deletions++
        oldLines--
        break
      case " ":
        oldLines--
        newLines--
        break
      default:
        return
    }
    if (oldLines < 0 || newLines < 0) return
  }
  if (hunks && !oldLines && !newLines) return { additions, deletions }
}

/** A snippet for display. Its ranges are local to the snippet, not positions in the file. */
export function snippet(path: string, lines: readonly string[]): string | undefined {
  if (!lines.some((line) => line.startsWith("+") || line.startsWith("-"))) return
  const oldLines = lines.filter((line) => !line.startsWith("+")).length
  const newLines = lines.filter((line) => !line.startsWith("-")).length
  const label = path.replaceAll(/[\r\n\t]/g, " ")
  return `--- ${label}\n+++ ${label}\n@@ -${oldLines ? 1 : 0},${oldLines} +${newLines ? 1 : 0},${newLines} @@\n${lines.join("\n")}\n`
}

export function prefixedLines(text: string, prefix: string): string[] {
  if (!text) return []
  return text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n").map((line) => prefix + line)
}
