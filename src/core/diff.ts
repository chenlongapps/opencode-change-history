import type { LineCounts } from "./types"

export interface TextModel {
  lines: string[]
  trailingNewline: boolean
  eol: "\n" | "\r\n"
}

export type Edit = { type: "equal" | "insert" | "delete"; line: string }

export interface DiffResult {
  edits: Edit[]
  additions: number
  deletions: number
  /** False when a resource limit forced a coarse (still valid) edit script. */
  minimal: boolean
}

/** Default work budget for the exact Diff. Large disjoint rewrites take a fast path. */
const defaultBudget = 40_000_000

export function modelOf(text: string): TextModel {
  const eol: "\n" | "\r\n" = text.includes("\r\n") ? "\r\n" : "\n"
  const normalized = eol === "\n" ? text : text.replaceAll("\r\n", "\n")
  if (normalized === "") return { lines: [], trailingNewline: false, eol }
  const trailingNewline = normalized.endsWith("\n")
  const body = trailingNewline ? normalized.slice(0, -1) : normalized
  return { lines: body.split("\n"), trailingNewline, eol }
}

export function textOf(model: TextModel): string {
  if (!model.lines.length) return ""
  return model.lines.join("\n") + (model.trailingNewline ? "\n" : "")
}

export function newlineOf(text: string): "\n" | "\r\n" {
  return text.includes("\r\n") ? "\r\n" : "\n"
}

export function restoreNewlines(text: string, newline: "\n" | "\r\n") {
  return newline === "\n" ? text : text.replaceAll("\n", "\r\n")
}

/** Number of logical lines, matching the line counts of a unified Diff. */
export function lineCount(text: string): number {
  return modelOf(text).lines.length
}

function sameModel(a: TextModel, b: TextModel) {
  return a.trailingNewline === b.trailingNewline &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => line === b.lines[index])
}

interface Work {
  left: number
  minimal: boolean
}

function interned(...groups: readonly (readonly string[])[]) {
  const ids = new Map<string, number>()
  const intern = (line: string) => {
    const found = ids.get(line)
    if (found !== undefined) return found
    const id = ids.size
    ids.set(line, id)
    return id
  }
  return groups.map((lines) => lines.map(intern))
}

function commonPrefix(a: readonly number[], a0: number, a1: number, b: readonly number[], b0: number, b1: number) {
  let count = 0
  while (a0 + count < a1 && b0 + count < b1 && a[a0 + count] === b[b0 + count]) count++
  return count
}

function commonSuffix(a: readonly number[], a0: number, a1: number, b: readonly number[], b0: number, b1: number) {
  let count = 0
  while (a1 - count > a0 && b1 - count > b0 && a[a1 - count - 1] === b[b1 - count - 1]) count++
  return count
}

function disjoint(a: readonly number[], a0: number, a1: number, b: readonly number[], b0: number, b1: number) {
  const [small, s0, s1, large, l0, l1] = a1 - a0 <= b1 - b0 ? [a, a0, a1, b, b0, b1] : [b, b0, b1, a, a0, a1]
  if (s1 - s0 > 10_000) return false
  const seen = new Set<number>()
  for (let index = s0; index < s1; index++) seen.add(small[index])
  for (let index = l0; index < l1; index++) if (seen.has(large[index])) return false
  return true
}

/**
 * Diff-match-patch style middle snake. Returns the split point in absolute indices
 * or undefined when the work budget is exhausted.
 */
function bisect(
  a: readonly number[], a0: number, a1: number,
  b: readonly number[], b0: number, b1: number,
  work: Work,
): [number, number] | undefined {
  const n = a1 - a0
  const m = b1 - b0
  const maxD = Math.ceil((n + m) / 2)
  const offset = maxD
  const length = 2 * maxD + 2
  const forward = new Int32Array(length).fill(-1)
  const reverse = new Int32Array(length).fill(-1)
  forward[offset + 1] = 0
  reverse[offset + 1] = 0
  const delta = n - m
  const odd = (delta & 1) !== 0
  let forwardStart = 0
  let forwardEnd = 0
  let reverseStart = 0
  let reverseEnd = 0

  for (let d = 0; d < maxD; d++) {
    for (let k = -d + forwardStart; k <= d - forwardEnd; k += 2) {
      const at = offset + k
      let x = k === -d || (k !== d && forward[at - 1] < forward[at + 1])
        ? forward[at + 1]
        : forward[at - 1] + 1
      let y = x - k
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++
        y++
        if (--work.left <= 0) return undefined
      }
      forward[at] = x
      if (x > n) forwardEnd += 2
      else if (y > m) forwardStart += 2
      else if (odd) {
        const opposite = offset + delta - k
        if (opposite >= 0 && opposite < length && reverse[opposite] !== -1) {
          const reverseX = n - reverse[opposite]
          if (x >= reverseX) return [a0 + x, b0 + y]
        }
      }
    }

    for (let k = -d + reverseStart; k <= d - reverseEnd; k += 2) {
      const at = offset + k
      let x = k === -d || (k !== d && reverse[at - 1] < reverse[at + 1])
        ? reverse[at + 1]
        : reverse[at - 1] + 1
      let y = x - k
      while (x < n && y < m && a[a1 - x - 1] === b[b1 - y - 1]) {
        x++
        y++
        if (--work.left <= 0) return undefined
      }
      reverse[at] = x
      if (x > n) reverseEnd += 2
      else if (y > m) reverseStart += 2
      else if (!odd) {
        const opposite = offset + delta - k
        if (opposite >= 0 && opposite < length && forward[opposite] !== -1) {
          const forwardX = forward[opposite]
          const forwardY = offset + forwardX - opposite
          const reverseX = n - x
          if (forwardX >= reverseX) return [a0 + forwardX, b0 + forwardY]
        }
      }
    }
    if (work.left <= 0) return undefined
  }
  return undefined
}

function coarse(
  a: readonly string[], a0: number, a1: number,
  b: readonly string[], b0: number, b1: number,
  out: Edit[],
) {
  for (let index = a0; index < a1; index++) out.push({ type: "delete", line: a[index] })
  for (let index = b0; index < b1; index++) out.push({ type: "insert", line: b[index] })
}

function walk(
  a: readonly string[], aIds: readonly number[], a0: number, a1: number,
  b: readonly string[], bIds: readonly number[], b0: number, b1: number,
  out: Edit[], work: Work,
) {
  const prefix = commonPrefix(aIds, a0, a1, bIds, b0, b1)
  for (let index = 0; index < prefix; index++) out.push({ type: "equal", line: a[a0 + index] })
  a0 += prefix
  b0 += prefix

  const suffix = commonSuffix(aIds, a0, a1, bIds, b0, b1)
  const aEnd = a1 - suffix
  const bEnd = b1 - suffix

  if (a0 === aEnd) {
    for (let index = b0; index < bEnd; index++) out.push({ type: "insert", line: b[index] })
  } else if (b0 === bEnd) {
    for (let index = a0; index < aEnd; index++) out.push({ type: "delete", line: a[index] })
  } else if (disjoint(aIds, a0, aEnd, bIds, b0, bEnd)) {
    // No line can be matched, so deleting all and inserting all is already minimal.
    coarse(a, a0, aEnd, b, b0, bEnd, out)
  } else {
    const split = bisect(aIds, a0, aEnd, bIds, b0, bEnd, work)
    if (!split) {
      work.minimal = false
      coarse(a, a0, aEnd, b, b0, bEnd, out)
    } else {
      const [x, y] = split
      if ((x === a0 && y === b0) || (x === aEnd && y === bEnd)) {
        work.minimal = false
        coarse(a, a0, aEnd, b, b0, bEnd, out)
      } else {
        walk(a, aIds, a0, x, b, bIds, b0, y, out, work)
        walk(a, aIds, x, aEnd, b, bIds, y, bEnd, out, work)
      }
    }
  }

  for (let index = aEnd; index < a1; index++) out.push({ type: "equal", line: a[index] })
}

/**
 * Build a line Diff. Uses a linear-space Myers pass with a work budget. When the
 * budget is exhausted a coarse but valid edit script is returned with
 * `minimal: false`, so callers never present a degraded result as exact.
 */
export function diffLines(before: readonly string[], after: readonly string[], budget = defaultBudget): DiffResult {
  if (!before.length && !after.length) return { edits: [], additions: 0, deletions: 0, minimal: true }
  const work: Work = { left: budget, minimal: true }
  const out: Edit[] = []
  const [aIds, bIds] = interned(before, after)
  walk(before, aIds, 0, before.length, after, bIds, 0, after.length, out, work)
  let additions = 0
  let deletions = 0
  for (const edit of out) {
    if (edit.type === "insert") additions++
    else if (edit.type === "delete") deletions++
  }
  return { edits: out, additions, deletions, minimal: work.minimal }
}

export interface GeneratedDiff {
  patch: string
  additions: number
  deletions: number
  minimal: boolean
}

const context = 3

/**
 * Build a native-looking unified Diff from two full texts. Returns undefined only
 * when the texts are identical (including their trailing newline).
 */
export function generateDiff(path: string, before: string, after: string, budget = defaultBudget, markers = true): GeneratedDiff | undefined {
  const old = modelOf(before)
  const next = modelOf(after)
  if (sameModel(old, next)) return undefined

  let result = diffLines(old.lines, next.lines, budget)
  let edits: Edit[] = result.edits
  const changed = edits.some((edit) => edit.type !== "equal")
  if (!changed && old.trailingNewline === next.trailingNewline) return undefined
  if (markers && old.trailingNewline !== next.trailingNewline) {
    // A context line cannot carry different newline status on the two sides. Split the
    // final line of each side into a replacement so the markers can differ.
    let oldIndex = 0
    let newIndex = 0
    const splits = new Set<number>()
    for (let index = 0; index < edits.length; index++) {
      const edit = edits[index]
      if (edit.type === "equal") {
        if (oldIndex === old.lines.length - 1) splits.add(index)
        if (newIndex === next.lines.length - 1) splits.add(index)
      }
      if (edit.type !== "insert") oldIndex++
      if (edit.type !== "delete") newIndex++
    }
    for (const index of [...splits].sort((left, right) => right - left)) {
      const line = edits[index].line
      edits.splice(index, 1, { type: "delete", line }, { type: "insert", line })
    }
  }
  if (!edits.some((edit) => edit.type !== "equal")) return undefined

  const additions = edits.filter((edit) => edit.type === "insert").length
  const deletions = edits.filter((edit) => edit.type === "delete").length
  const changedIndexes = edits.flatMap((edit, index) => edit.type === "equal" ? [] : [index])
  const groups: { start: number; end: number }[] = []
  for (const index of changedIndexes) {
    const start = Math.max(0, index - context)
    const end = Math.min(edits.length, index + context + 1)
    const tail = groups.at(-1)
    if (tail && start <= tail.end) tail.end = Math.max(tail.end, end)
    else groups.push({ start, end })
  }

  const label = path.replaceAll(/[\r\n\t]/g, " ")
  const lines = [`--- ${label}`, `+++ ${label}`]
  for (const group of groups) {
    let oldPosition = 0
    let newPosition = 0
    for (let index = 0; index < group.start; index++) {
      if (edits[index].type !== "insert") oldPosition++
      if (edits[index].type !== "delete") newPosition++
    }
    const body = edits.slice(group.start, group.end)
    const oldCount = body.filter((edit) => edit.type !== "insert").length
    const newCount = body.filter((edit) => edit.type !== "delete").length
    const oldStart = oldCount ? oldPosition + 1 : oldPosition
    const newStart = newCount ? newPosition + 1 : newPosition
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    let oldIndex = oldPosition
    let newIndex = newPosition
    for (const edit of body) {
      const isOldLast = edit.type !== "insert" && oldIndex === old.lines.length - 1
      const isNewLast = edit.type !== "delete" && newIndex === next.lines.length - 1
      lines.push(`${edit.type === "equal" ? " " : edit.type === "insert" ? "+" : "-"}${edit.line}`)
      if (edit.type === "equal") {
        if (markers && ((isOldLast && !old.trailingNewline) || (isNewLast && !next.trailingNewline))) {
          lines.push("\\ No newline at end of file")
        }
      } else if (edit.type === "delete") {
        if (markers && isOldLast && !old.trailingNewline) lines.push("\\ No newline at end of file")
      } else if (markers && isNewLast && !next.trailingNewline) {
        lines.push("\\ No newline at end of file")
      }
      if (edit.type !== "insert") oldIndex++
      if (edit.type !== "delete") newIndex++
    }
  }
  return { patch: `${lines.join("\n")}\n`, additions, deletions, minimal: result.minimal }
}

interface HunkLine {
  prefix: " " | "+" | "-"
  text: string
}

export interface Hunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: HunkLine[]
  oldNoNewline: boolean
  newNoNewline: boolean
}

/** Parse a unified Diff without trying to locate it in a file. */
export function parseHunks(patch: string): Hunk[] | undefined {
  const source = patch.replaceAll("\r\n", "\n").split("\n")
  const hunks: Hunk[] = []
  for (let index = 0; index < source.length;) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(source[index])
    if (!header) {
      index++
      continue
    }
    const hunk: Hunk = {
      oldStart: Number(header[1]),
      oldCount: Number(header[2] ?? 1),
      newStart: Number(header[3]),
      newCount: Number(header[4] ?? 1),
      lines: [],
      oldNoNewline: false,
      newNoNewline: false,
    }
    index++
    let lastPrefix: " " | "+" | "-" = " "
    while (index < source.length && !source[index].startsWith("@@ ")) {
      const line = source[index]
      if (line.startsWith("\\")) {
        if (lastPrefix === "+") hunk.newNoNewline = true
        else if (lastPrefix === "-") hunk.oldNoNewline = true
        else {
          hunk.oldNoNewline = true
          hunk.newNoNewline = true
        }
        index++
        continue
      }
      // split() leaves one final empty item after the terminating newline.
      if (line === "" && index === source.length - 1) {
        index++
        continue
      }
      const prefix = line[0]
      if (prefix !== " " && prefix !== "+" && prefix !== "-") return undefined
      hunk.lines.push({ prefix, text: line.slice(1) })
      lastPrefix = prefix
      index++
    }
    hunks.push(hunk)
  }
  return hunks
}

/** Apply a recorded unified Diff, validating every context and removed line. */
export function applyPatch(text: string, patch: string): string | undefined {
  return applyPatchModel(modelOf(text), patch)
}

export function applyPatchModel(model: TextModel, patch: string): string | undefined {
  const hunks = parseHunks(patch)
  if (!hunks) return undefined
  if (!hunks.length) return textOf(model)
  const result = [...model.lines]
  let offset = 0
  let finalNewline = model.trailingNewline
  for (const hunk of hunks) {
    const start = (hunk.oldStart === 0 ? 0 : hunk.oldStart - 1) + offset
    if (start < 0 || start > result.length) return undefined
    let cursor = start
    let oldCount = 0
    let newCount = 0
    const output: string[] = []
    for (const line of hunk.lines) {
      if (line.prefix === " " || line.prefix === "-") {
        if (result[cursor] !== line.text) return undefined
        cursor++
        oldCount++
      }
      if (line.prefix === " " || line.prefix === "+") {
        output.push(line.text)
        newCount++
      }
    }
    if (oldCount !== hunk.oldCount || newCount !== hunk.newCount) return undefined
    const touchesEnd = start + oldCount >= result.length
    result.splice(start, oldCount, ...output)
    offset += newCount - oldCount
    if (touchesEnd) {
      if (!result.length) finalNewline = false
      else if (hunk.newNoNewline) finalNewline = false
      else if (newCount > 0) finalNewline = true
    }
  }
  return restoreNewlines(textOf({ lines: result, trailingNewline: finalNewline, eol: model.eol }), model.eol)
}

/** Build the inverse of a unified Diff so it can be applied to the later state. */
export function invertPatch(patch: string): string | undefined {
  const hunks = parseHunks(patch)
  if (!hunks) return undefined
  const lines: string[] = []
  for (const hunk of hunks.toReversed()) {
    lines.push(`@@ -${hunk.newStart},${hunk.newCount} +${hunk.oldStart},${hunk.oldCount} @@`)
    for (const line of hunk.lines) {
      lines.push(`${line.prefix === "+" ? "-" : line.prefix === "-" ? "+" : " "}${line.text}`)
    }
  }
  return lines.length ? `${lines.join("\n")}\n` : undefined
}

/** Count additions/deletions from validated hunks. Header-only patches have no counts. */
export function unifiedCounts(patch: string): Required<LineCounts> | undefined {
  const hunks = parseHunks(patch)
  if (!hunks || !hunks.length) return undefined
  let additions = 0
  let deletions = 0
  for (const hunk of hunks) {
    let oldCount = 0
    let newCount = 0
    for (const line of hunk.lines) {
      if (line.prefix === "+") {
        additions++
        newCount++
      } else if (line.prefix === "-") {
        deletions++
        oldCount++
      } else {
        oldCount++
        newCount++
      }
    }
    if (oldCount !== hunk.oldCount || newCount !== hunk.newCount) return undefined
  }
  return { additions, deletions }
}

/** A snippet for display. Its ranges are local to the snippet, not positions in the file. */
export function snippet(path: string, lines: readonly string[]): string | undefined {
  if (!lines.some((line) => line.startsWith("+") || line.startsWith("-"))) return
  const oldLines = lines.filter((line) => !line.startsWith("+")).length
  const newLines = lines.filter((line) => !line.startsWith("-")).length
  const label = path.replaceAll(/[\r\n\t]/g, " ")
  return `--- ${label}\n+++ ${label}\n@@ -${oldLines ? 1 : 0},${oldLines} +${newLines ? 1 : 0},${newLines} @@\n${lines.join("\n")}\n`
}

/** A complete submitted write rendered as an all-add block, not a comparison with the old file. */
export function fullWritePatch(path: string, content: string): string | undefined {
  if (content === "") return undefined
  const lines = prefixedLines(content, "+")
  if (!lines.length) return undefined
  const label = path.replaceAll(/[\r\n\t]/g, " ")
  const marker = content.endsWith("\n") ? [] : ["\\ No newline at end of file"]
  return `--- ${label}\n+++ ${label}\n@@ -0,0 +1,${lines.length} @@\n${[...lines, ...marker].join("\n")}\n`
}

export function prefixedLines(text: string, prefix: string): string[] {
  if (!text) return []
  const normalized = text.replaceAll("\r\n", "\n")
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized
  return body.split("\n").map((line) => prefix + line)
}

export function reverseEditInput(oldText: string, newText: string) {
  return { oldText: newText, newText: oldText }
}