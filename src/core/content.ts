import { modelOf, newlineOf, restoreNewlines, textOf } from "./diff"
import type { EditInput, PatchOperation } from "./types"

export function occurrences(text: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let at = 0
  while ((at = text.indexOf(needle, at)) !== -1) {
    count++
    at += needle.length
  }
  return count
}

/** Apply an edit's recorded replacement when no native Diff is available. */
export function applyEdit(text: string, edit: EditInput): string | undefined {
  const { oldText, newText, replaceAll } = edit
  if (oldText === newText) return text
  if (oldText === "") return undefined
  const count = occurrences(text, oldText)
  if (!count) return undefined
  if (!replaceAll && count !== 1) return undefined
  if (replaceAll) return text.replaceAll(oldText, newText)
  const at = text.indexOf(oldText)
  return text.slice(0, at) + newText + text.slice(at + oldText.length)
}

/** Reverse-apply an edit to a known later state. */
export function reverseEdit(text: string, edit: EditInput): string | undefined {
  if (edit.oldText === edit.newText) return text
  if (edit.newText === "") return undefined
  const count = occurrences(text, edit.newText)
  if (!count) return undefined
  const expected = edit.replacements ?? (edit.replaceAll ? undefined : 1)
  if (expected !== undefined && count !== expected) return undefined
  if (!edit.replaceAll && count !== 1) return undefined
  if (edit.replaceAll) return text.replaceAll(edit.newText, edit.oldText)
  const at = text.indexOf(edit.newText)
  return text.slice(0, at) + edit.oldText + text.slice(at + edit.newText.length)
}

function findSequence(haystack: readonly string[], needle: readonly string[], from: number): number[] {
  if (!needle.length) return [Math.max(0, from)]
  const found: number[] = []
  for (let index = Math.max(0, from); index + needle.length <= haystack.length; index++) {
    let match = true
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[index + offset] !== needle[offset]) {
        match = false
        break
      }
    }
    if (match) {
      found.push(index)
      if (found.length >= 64) break
    }
  }
  return found
}

interface ChunkShape {
  oldLines: string[]
  newLines: string[]
  endOfFile: boolean
}

function shapeOf(lines: readonly string[]): ChunkShape {
  return {
    oldLines: lines.filter((line) => line[0] === " " || line[0] === "-").map((line) => line.slice(1)),
    newLines: lines.filter((line) => line[0] === " " || line[0] === "+").map((line) => line.slice(1)),
    endOfFile: false,
  }
}

interface Attempt {
  budget: number
}

function placeChunks(
  lines: string[],
  chunks: readonly ChunkShape[],
  cursor: number,
  attempt: Attempt,
): string[] | undefined {
  if (!chunks.length) return lines
  if (attempt.budget-- <= 0) return undefined
  const [chunk, ...rest] = chunks
  const matches = findSequence(lines, chunk.oldLines, cursor)
  for (const at of matches) {
    const next = [...lines]
    next.splice(at, chunk.oldLines.length, ...chunk.newLines)
    const placed = placeChunks(next, rest, at + Math.max(1, chunk.newLines.length), attempt)
    if (placed) return placed
  }
  if (chunk.endOfFile && matches.length) {
    const at = matches.at(-1)!
    const next = [...lines]
    next.splice(at, chunk.oldLines.length, ...chunk.newLines)
    return placeChunks(next, rest, at + Math.max(1, chunk.newLines.length), attempt)
  }
  return undefined
}

/** Apply a patch tool's structured input when its native Diff is unavailable. */
export function applyPatchOperation(text: string | undefined, operation: PatchOperation): string | undefined {
  if (operation.kind === "deleted") return undefined
  if (operation.kind === "added") return operation.addedContent ?? ""
  if (text === undefined) return undefined
  const model = modelOf(text)
  const chunks = operation.chunks.map((chunk) => shapeOf(chunk.lines))
  const lines = placeChunks(model.lines, chunks, 0, { budget: 512 })
  if (!lines) return undefined
  const eol = newlineOf(text)
  return restoreNewlines(textOf({ lines, trailingNewline: model.trailingNewline, eol }), eol)
}

/** Reverse-apply a structured patch to a known later state. */
export function reversePatchOperation(after: string, operation: PatchOperation): string | undefined {
  if (operation.kind !== "modified" && operation.kind !== "moved") return undefined
  const reversed: PatchOperation = {
    ...operation,
    chunks: operation.chunks.toReversed().map((chunk) => ({
      ...chunk,
      lines: chunk.lines.map((line) => line[0] === "+" ? `-${line.slice(1)}` : line[0] === "-" ? `+${line.slice(1)}` : line),
    })),
  }
  return applyPatchOperation(after, reversed)
}

/** The replacement count an edit claims, when it is independent of a baseline. */
export function editReplacements(edit: EditInput): number | undefined {
  if (edit.oldText === edit.newText) return 0
  if (edit.replacements !== undefined) return edit.replacements
  return edit.replaceAll ? undefined : 1
}