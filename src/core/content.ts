import type { Change, EditInput, PatchOperation } from "./types"

export interface KnownContent {
  text: string
}

export interface Reconstruction {
  /** Fields to merge into the recorded change. Empty for native or unrecoverable results. */
  change: Partial<Change>
  /** The file's content after the operation, or undefined when it can no longer be trusted. */
  state?: KnownContent
}

interface TextModel {
  lines: string[]
  trailingNewline: boolean
}

type Edit = { type: "equal" | "insert" | "delete"; line: string }

const context = 3
// A whole-file rewrite can produce a huge edit script. Stop rather than invent a
// precise-looking Diff from an approximation.
const maxEditDistance = 2000

function modelOf(text: string): TextModel {
  const normalized = text.replaceAll("\r\n", "\n")
  if (normalized === "") return { lines: [], trailingNewline: false }
  const trailingNewline = normalized.endsWith("\n")
  const body = trailingNewline ? normalized.slice(0, -1) : normalized
  return { lines: body.split("\n"), trailingNewline }
}

function textOf(model: TextModel): string {
  if (!model.lines.length) return ""
  return model.lines.join("\n") + (model.trailingNewline ? "\n" : "")
}

function newlineOf(text: string) {
  return text.includes("\r\n") ? "\r\n" : "\n"
}

function restoreNewlines(text: string, newline: string) {
  return newline === "\n" ? text : text.replaceAll("\n", "\r\n")
}

function myers(before: readonly string[], after: readonly string[]): Edit[] | undefined {
  const n = before.length
  const m = after.length
  if (!n && !m) return []
  const limit = Math.min(n + m, maxEditDistance)
  const furthest = new Map<number, number>([[1, 0]])
  const trace: Map<number, number>[] = []
  let distance = -1
  for (let d = 0; d <= limit; d++) {
    trace.push(new Map(furthest))
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (furthest.get(k - 1) ?? -1) < (furthest.get(k + 1) ?? -1))
      let x = down ? (furthest.get(k + 1) ?? 0) : (furthest.get(k - 1) ?? 0) + 1
      let y = x - k
      while (x < n && y < m && before[x] === after[y]) {
        x++
        y++
      }
      furthest.set(k, x)
      if (x >= n && y >= m) {
        distance = d
        break
      }
    }
    if (distance >= 0) break
  }
  if (distance < 0) return undefined

  const edits: Edit[] = []
  let x = n
  let y = m
  for (let d = distance; d > 0; d--) {
    const previous = trace[d]
    const k = x - y
    const down = k === -d || (k !== d && (previous.get(k - 1) ?? -1) < (previous.get(k + 1) ?? -1))
    const previousK = down ? k + 1 : k - 1
    const previousX = previous.get(previousK) ?? 0
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) {
      edits.push({ type: "equal", line: before[x - 1] })
      x--
      y--
    }
    if (down) {
      edits.push({ type: "insert", line: after[y - 1] })
      y--
    } else {
      edits.push({ type: "delete", line: before[x - 1] })
      x--
    }
  }
  while (x > 0 && y > 0) {
    edits.push({ type: "equal", line: before[x - 1] })
    x--
    y--
  }
  while (x > 0) {
    edits.push({ type: "delete", line: before[x - 1] })
    x--
  }
  while (y > 0) {
    edits.push({ type: "insert", line: after[y - 1] })
    y--
  }
  return edits.reverse()
}

export interface GeneratedDiff {
  patch: string
  additions: number
  deletions: number
}

/** Build a native-looking unified Diff from two full texts, or give up for an excessive edit script. */
export function generateDiff(path: string, before: string, after: string): GeneratedDiff | undefined {
  const old = modelOf(before)
  const next = modelOf(after)
  const edits = myers(old.lines, next.lines)
  if (!edits) return undefined
  const additions = edits.filter((edit) => edit.type === "insert").length
  const deletions = edits.filter((edit) => edit.type === "delete").length
  const changed = edits.flatMap((edit, index) => edit.type === "equal" ? [] : [index])
  if (!changed.length) {
    if (before === after || old.trailingNewline === next.trailingNewline) return undefined
  }

  const groups: { start: number; end: number }[] = []
  for (const index of changed) {
    const start = Math.max(0, index - context)
    const end = Math.min(edits.length, index + context + 1)
    const last = groups.at(-1)
    if (last && start <= last.end) last.end = Math.max(last.end, end)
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
    for (const edit of body) {
      lines.push(`${edit.type === "equal" ? " " : edit.type === "insert" ? "+" : "-"}${edit.line}`)
    }
  }
  return { patch: `${lines.join("\n")}\n`, additions, deletions }
}

interface HunkLine {
  prefix: " " | "+" | "-"
  text: string
}

interface Hunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: HunkLine[]
  noNewline: boolean
}

function parseHunks(patch: string): Hunk[] | undefined {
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
      noNewline: false,
    }
    index++
    while (index < source.length && !source[index].startsWith("@@ ")) {
      const line = source[index]
      if (line.startsWith("\\")) {
        hunk.noNewline = true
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
      index++
    }
    hunks.push(hunk)
  }
  return hunks
}

/** Apply a recorded unified Diff, validating every context and removed line. */
export function applyPatch(text: string, patch: string): string | undefined {
  const model = modelOf(text)
  const hunks = parseHunks(patch)
  if (!hunks) return undefined
  if (!hunks.length) return text
  const result = [...model.lines]
  let offset = 0
  let touchesEnd = false
  for (const hunk of hunks) {
    const start = (hunk.oldStart === 0 ? 0 : hunk.oldStart - 1) + offset
    if (start < 0 || start > result.length) return undefined
    let cursor = start
    let oldCount = 0
    let newCount = 0
    const output: string[] = []
    for (const line of hunk.lines) {
      if (line.prefix === " ") {
        if (result[cursor] !== line.text) return undefined
        output.push(line.text)
        cursor++
        oldCount++
        newCount++
      } else if (line.prefix === "-") {
        if (result[cursor] !== line.text) return undefined
        cursor++
        oldCount++
      } else {
        output.push(line.text)
        newCount++
      }
    }
    if (oldCount !== hunk.oldCount || newCount !== hunk.newCount) return undefined
    const originalStart = hunk.oldStart === 0 ? 0 : hunk.oldStart - 1
    if (originalStart + oldCount >= model.lines.length) touchesEnd = true
    result.splice(start, oldCount, ...output)
    offset += newCount - oldCount
  }
  const trailingNewline = touchesEnd ? !hunks.at(-1)?.noNewline : model.trailingNewline
  return restoreNewlines(textOf({ lines: result, trailingNewline }), newlineOf(text))
}

/** Apply an edit's recorded replacement when no native Diff is available. */
export function applyEdit(text: string, edit: EditInput): string | undefined {
  const { oldText, newText, replaceAll } = edit
  if (oldText === "") return undefined
  const occurrences = text.split(oldText).length - 1
  if (!occurrences) return undefined
  // Without replaceAll, an ambiguous occurrence count is not safe to resolve.
  if (!replaceAll && occurrences !== 1) return undefined
  return replaceAll ? text.replaceAll(oldText, newText) : text.replace(oldText, newText)
}

function findSequence(haystack: readonly string[], needle: readonly string[]): number[] {
  if (!needle.length) return []
  const found: number[] = []
  for (let index = 0; index + needle.length <= haystack.length; index++) {
    let match = true
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[index + offset] !== needle[offset]) {
        match = false
        break
      }
    }
    if (match) found.push(index)
  }
  return found
}

/** Apply a patch tool's structured input when its native Diff is unavailable. */
export function applyPatchOperation(text: string | undefined, operation: PatchOperation): string | undefined {
  if (operation.kind === "deleted") return undefined
  if (operation.kind === "added") {
    const lines = operation.chunks.flat()
    return lines.length ? `${lines.map((line) => line.slice(1)).join("\n")}\n` : ""
  }
  if (text === undefined) return undefined
  const model = modelOf(text)
  for (const chunk of operation.chunks) {
    const oldLines = chunk.filter((line) => line[0] === " " || line[0] === "-").map((line) => line.slice(1))
    const newLines = chunk.filter((line) => line[0] === " " || line[0] === "+").map((line) => line.slice(1))
    const matches = findSequence(model.lines, oldLines)
    if (matches.length !== 1) return undefined
    const at = matches[0]
    model.lines.splice(at, oldLines.length, ...newLines)
  }
  return restoreNewlines(textOf(model), newlineOf(text))
}

/**
 * Update the in-memory file contents from one successful operation and, for a
 * write overwrite without a native Diff, reconstruct the visible change.
 */
export function reconstruct(change: Change, before: KnownContent | undefined): Reconstruction {
  const native = change.diffQuality === "recorded" && typeof change.diff === "string"
  let state: KnownContent | undefined

  if (change.writtenComplete === true) {
    state = { text: change.writtenText ?? "" }
  } else if (change.kind === "deleted") {
    state = undefined
  } else if (change.stateUncertain === true) {
    // A patch result for an earlier operation on the same path may contain a later
    // state. Prefer the exact structured input; otherwise abandon the baseline.
    const applied = change.patchOperation ? applyPatchOperation(before?.text, change.patchOperation) : undefined
    state = applied === undefined ? undefined : { text: applied }
  } else if (native) {
    const applied = applyPatch(before?.text ?? "", change.diff!)
    state = applied === undefined ? undefined : { text: applied }
  } else if (change.editInput) {
    const applied = before === undefined ? undefined : applyEdit(before.text, change.editInput)
    state = applied === undefined ? undefined : { text: applied }
  } else if (change.patchOperation) {
    const applied = applyPatchOperation(before?.text, change.patchOperation)
    state = applied === undefined ? undefined : { text: applied }
  } else {
    // Unknown modification: never carry a stale baseline into a later reconstruction.
    state = undefined
  }

  if (change.tool !== "write" || native || change.kind === "added" || change.writtenComplete !== true || before === undefined) {
    return { change: {}, state }
  }
  const after = change.writtenText ?? ""
  const base: Partial<Change> = {
    fragments: undefined,
    estimatedAdditions: undefined,
    source: "reconstructed",
    diffQuality: "reconstructed",
  }
  if (before.text === after) {
    return {
      change: { ...base, diff: undefined, additions: 0, deletions: 0, noChanges: true },
      state,
    }
  }
  const generated = generateDiff(change.path, before.text, after)
  if (!generated) return { change: {}, state }
  return {
    change: { ...base, diff: generated.patch, additions: generated.additions, deletions: generated.deletions, noChanges: false },
    state,
  }
}
