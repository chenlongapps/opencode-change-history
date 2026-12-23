import { reportShell } from "./diagnostics"
import {
  applyEdit, applyPatchOperation, editReplacements, occurrences, reverseEdit, reversePatchOperation,
} from "./content"
import {
  applyPatch, diffLines, fullWritePatch, generateDiff, invertPatch, lineCount, modelOf, parseHunks, snippet, unifiedCounts,
} from "./diff"
import { inferShell, type Evidence, type ShellCandidate } from "./shell"
import { patchCounts } from "./patch-input"
import type {
  Change, CountQuality, EditInput, FileRead, HistoryDiagnostics, ReasonCode,
} from "./types"

export interface ReconstructEvent {
  order: number
  type: "change" | "read" | "listing"
  listing?: { sessionID: string; start: number; paths: string[] }
  change?: Change
  shell?: ShellCandidate
  copySource?: string
  copyUnordered?: boolean
  read?: FileRead
  /** A concurrent cross-session access prevents carrying a baseline through this event. */
  isolated?: boolean
}

export function eventPaths(event: ReconstructEvent): string[] {
  if (event.listing) return [] // Type evidence only. No shared text baseline.
  if (event.read) return [event.read.path]
  const { path, previousPath } = event.change!
  return previousPath && previousPath !== path ? [path, previousPath] : [path]
}

type CompleteState = {
  kind: "complete"
  lines: string[]
  /** Undefined when a Read result could not tell whether the file ended with a newline. */
  finalNewline: boolean | undefined
  eol: "\n" | "\r\n"
}

type PartialState = {
  kind: "partial"
  lines: string[]
  startLine: number
  endLine: number
  totalLines?: number
  eol: "\n" | "\r\n"
}

export type ContentState =
  | CompleteState
  | PartialState
  | { kind: "absent" }
  | { kind: "unknown" }

export interface ReconstructOutput {
  changes: Change[]
  diagnostics: HistoryDiagnostics
}

interface Counts {
  additions: number
  deletions: number
  quality: CountQuality
  reason?: ReasonCode
  detail?: string
}

interface ActiveRecord {
  change: Change
  before: ContentState
  baselineCounts: boolean
  baselineDiff: boolean
}

const unknown: ContentState = { kind: "unknown" }
const absent: ContentState = { kind: "absent" }

function modelState(text: string, finalNewline: boolean | undefined): CompleteState {
  const model = modelOf(text)
  return {
    kind: "complete", lines: model.lines,
    finalNewline: model.lines.length ? finalNewline : false,
    eol: model.eol,
  }
}

function stateFromWrite(text: string): CompleteState {
  const model = modelOf(text)
  return { kind: "complete", lines: model.lines, finalNewline: model.trailingNewline, eol: model.eol }
}

function stateFromRead(read: FileRead): ContentState {
  if (read.reason === "invalid_read") return unknown
  const lines = read.totalLines === 0
    ? []
    : read.text === "" ? (read.endLine >= read.startLine ? [""] : []) : read.text.split("\n")
  if (read.state === "complete") {
    return { kind: "complete", lines, finalNewline: read.finalNewline, eol: read.eol }
  }
  return {
    kind: "partial", lines, startLine: read.startLine, endLine: read.endLine,
    ...(read.totalLines === undefined ? {} : { totalLines: read.totalLines }), eol: read.eol,
  }
}

function stateText(state: CompleteState, final = state.finalNewline ?? false) {
  return state.lines.length ? state.lines.join("\n") + (final ? "\n" : "") : ""
}

function sameLines(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((line, index) => line === b[index])
}

function sameFinal(a: CompleteState, b: CompleteState) {
  if (a.finalNewline === undefined || b.finalNewline === undefined) return undefined
  return a.finalNewline === b.finalNewline
}

function matches(a: ContentState, b: ContentState): boolean | undefined {
  if (a.kind === "complete" && b.kind === "complete") {
    if (!sameLines(a.lines, b.lines)) return false
    const final = sameFinal(a, b)
    // A Read cannot observe the trailing newline; matching lines are not a conflict.
    return final === undefined ? true : final
  }
  if (a.kind === "complete" && b.kind === "partial") {
    if (b.totalLines !== undefined && b.totalLines !== a.lines.length) return false
    const start = b.startLine - 1
    return sameLines(b.lines, a.lines.slice(start, start + b.lines.length))
  }
  if (a.kind === "partial" && b.kind === "complete") {
    if (a.startLine !== 1) return undefined
    return sameLines(a.lines, b.lines.slice(0, a.lines.length))
  }
  if (a.kind === "partial" && b.kind === "partial") {
    if (a.startLine !== b.startLine) return undefined
    const length = Math.min(a.lines.length, b.lines.length)
    return sameLines(a.lines.slice(0, length), b.lines.slice(0, length))
  }
  if (a.kind === "absent" || b.kind === "absent" || a.kind === "unknown" || b.kind === "unknown") {
    return undefined
  }
  return undefined
}

function editState(state: ContentState, change: Change): ContentState {
  if (!change.editInput || (state.kind !== "complete" && !(state.kind === "partial" && state.startLine === 1))) {
    return unknown
  }
  const edit = change.editInput
  const finals = state.kind === "complete"
    ? state.finalNewline === undefined ? [false, true] : [state.finalNewline]
    : [false]
  if (edit.replaceAll && edit.replacements !== undefined) {
    const found = finals
      .map((final) => occurrences(state.lines.join("\n") + (state.kind === "complete" && final ? "\n" : ""), edit.oldText))
    if (!found.includes(edit.replacements)) return unknown
  }
  const lines = state.lines
  const candidates = finals
  const results: { lines: string[]; final?: boolean }[] = []
  for (const final of candidates) {
    const text = lines.join("\n") + (state.kind === "complete" && final ? "\n" : "")
    const edited = applyEdit(text, change.editInput)
    if (edited === undefined) continue
    const model = modelOf(edited)
    const item = { lines: model.lines, ...(state.kind === "complete" ? { final: model.trailingNewline } : {}) }
    if (!results.some((entry) => sameLines(entry.lines, item.lines) && entry.final === item.final)) results.push(item)
  }
  if (!results.length) return unknown
  if (results.length > 1) {
    // The replacement matched both a trailing-newline and a no-newline variant. If the
    // resulting lines agree, only the final newline is unknown; otherwise it is ambiguous.
    if (!results.every((entry) => sameLines(entry.lines, results[0].lines))) return unknown
    if (state.kind !== "complete") return unknown
    return { kind: "complete", lines: results[0].lines, finalNewline: undefined, eol: state.eol }
  }
  const result = results[0]
  if (state.kind === "complete") {
    return { kind: "complete", lines: result.lines, finalNewline: result.final, eol: state.eol }
  }
  const delta = result.lines.length - state.lines.length
  return {
    kind: "partial", lines: result.lines, startLine: state.startLine, endLine: state.endLine + delta,
    ...(state.totalLines === undefined ? {} : { totalLines: Math.max(state.endLine + delta, state.totalLines + delta) }),
    eol: state.eol,
  }
}

function patchState(state: ContentState, change: Change): ContentState {
  const operation = change.patchOperation
  if (operation?.kind === "added") return modelState(operation.addedContent ?? "", true)
  if (operation?.kind === "deleted") return absent
  if (state.kind !== "complete" && !(state.kind === "partial" && state.startLine === 1)) return unknown
  const candidates = state.kind === "complete"
    ? state.finalNewline === undefined ? [false, true] : [state.finalNewline]
    : [false]
  const results: { lines: string[]; final?: boolean }[] = []
  for (const final of candidates) {
    const text = state.lines.join("\n") + (state.kind === "complete" && final ? "\n" : "")
    const applied = operation
      ? applyPatchOperation(text, operation)
      : change.diff === undefined ? undefined : applyPatch(text, change.diff)
    if (applied === undefined) continue
    const model = modelOf(applied)
    const item = { lines: model.lines, ...(state.kind === "complete" ? { final: model.trailingNewline } : {}) }
    if (!results.some((entry) => sameLines(entry.lines, item.lines) && entry.final === item.final)) results.push(item)
  }
  if (!results.length) return unknown
  if (results.length > 1) {
    if (!results.every((entry) => sameLines(entry.lines, results[0].lines))) return unknown
    if (state.kind !== "complete") return unknown
    return { kind: "complete", lines: results[0].lines, finalNewline: undefined, eol: state.eol }
  }
  const result = results[0]
  if (state.kind === "complete") {
    return { kind: "complete", lines: result.lines, finalNewline: result.final, eol: state.eol }
  }
  const delta = result.lines.length - state.lines.length
  return {
    kind: "partial", lines: result.lines, startLine: state.startLine, endLine: state.endLine + delta,
    ...(state.totalLines === undefined ? {} : { totalLines: Math.max(state.endLine + delta, state.totalLines + delta) }),
    eol: state.eol,
  }
}

function applyChange(change: Change, before: ContentState): ContentState {
  if (change.kind === "deleted") return absent
  if (change.tool === "write" || change.kind === "write") {
    if (change.writtenComplete !== true) return unknown
    const after = stateFromWrite(change.writtenText ?? "")
    if (change.formatted) return unknown
    return after
  }
  if (change.kind === "added" && change.patchOperation?.kind === "added") {
    return modelState(change.patchOperation.addedContent ?? "", true)
  }
  if (change.kind === "added" && change.diff !== undefined) {
    const created = applyPatch("", change.diff)
    if (created !== undefined) return stateFromWrite(created)
  }
  if (change.kind === "added" && change.patchOperation === undefined && change.tool !== "write") {
    // A third-party tool reported a creation; the content is not recorded.
    return unknown
  }
  if (change.kind === "moved" && !change.editInput && !change.patchOperation && change.diff === undefined) {
    // A pure rename carries the recorded content unchanged.
    return before
  }
  if (change.editInput) return editState(before, change)
  if (change.patchOperation) return patchState(before, change)
  if (change.diff !== undefined && (before.kind === "complete" || before.kind === "partial")) return patchState(before, change)
  return unknown
}

function combinedFinal(before: CompleteState, after: CompleteState): boolean | undefined {
  if (before.finalNewline !== undefined) return before.finalNewline
  if (after.finalNewline !== undefined) return after.finalNewline
  return false
}

function diffBetween(change: Change, before: ContentState, after: ContentState, budget?: number) {
  if (before.kind === "absent" && after.kind === "complete") {
    return generateDiff(change.path, "", stateText(after, after.finalNewline ?? false), budget)
  }
  if (before.kind === "complete" && after.kind === "absent") {
    return generateDiff(change.path, stateText(before, before.finalNewline ?? false), "", budget)
  }
  if (before.kind === "complete" && after.kind === "complete") {
    const final = combinedFinal(before, after)
    const markers = before.finalNewline !== undefined && after.finalNewline !== undefined
    return generateDiff(change.path, stateText(before, final), stateText(after, final), budget, markers)
  }
  return undefined
}

function countsFromStates(change: Change, before: ContentState, after: ContentState, budget?: number): Counts | undefined {
  if (before.kind === "absent" && after.kind === "absent") return { additions: 0, deletions: 0, quality: "reconstructed" }
  if (before.kind === "absent" && after.kind === "complete") {
    return { additions: after.lines.length, deletions: 0, quality: "reconstructed" }
  }
  if (before.kind === "complete" && after.kind === "absent") {
    return { additions: 0, deletions: before.lines.length, quality: "reconstructed" }
  }
  if (before.kind !== "complete" || after.kind !== "complete") return undefined
  if (sameLines(before.lines, after.lines)) {
    const final = sameFinal(before, after)
    if (final === true) return { additions: 0, deletions: 0, quality: "reconstructed" }
    if (final === false) {
      if (!before.lines.length) return { additions: 0, deletions: 0, quality: "reconstructed" }
      return { additions: 1, deletions: 1, quality: "reconstructed" }
    }
    return {
      additions: 0, deletions: 0, quality: "unknown", reason: "trailing_newline_unknown",
      detail: "The file lines match, but a Read result could not confirm the trailing newline.",
    }
  }
  if (before.lines.length && after.lines.length &&
      before.lines.at(-1) === after.lines.at(-1) &&
      (before.finalNewline === undefined || after.finalNewline === undefined)) {
    // The last line is context and one side came from a Read, so a newline-only change
    // on that line cannot be ruled out.
    return {
      additions: 0, deletions: 0, quality: "unknown", reason: "trailing_newline_unknown",
      detail: "The final line is unchanged, but a Read result could not confirm its trailing newline.",
    }
  }
  const generated = diffBetween(change, before, after, budget)
  if (!generated) return undefined
  if (!generated.minimal) {
    return {
      additions: generated.additions, deletions: generated.deletions, quality: "estimated",
      reason: "diff_budget_exceeded",
      detail: "The file was too large for an exact minimal Diff; the counts come from a valid coarse Diff.",
    }
  }
  return { additions: generated.additions, deletions: generated.deletions, quality: "reconstructed" }
}

function derivedEditCounts(change: Change, before: ContentState, budget?: number): Counts | undefined {
  const edit = change.editInput
  if (!edit) return undefined
  if (edit.oldText === edit.newText) return { additions: 0, deletions: 0, quality: "derived" }
  if (edit.oldText === "") return undefined
  let replacements = editReplacements(edit)
  if (replacements === undefined && before.kind === "complete") {
    replacements = occurrences(stateText(before, before.finalNewline ?? false), edit.oldText)
    if (replacements === 0) {
      return {
        additions: 0, deletions: 0, quality: "unknown", reason: "edit_not_found",
        detail: "The recorded baseline does not contain the edit's old text.",
      }
    }
  }
  if (replacements === undefined) {
    return {
      additions: 0, deletions: 0, quality: "unknown", reason: "ambiguous_replace",
      detail: "A replace-all edit did not record how many occurrences were replaced.",
    }
  }
  const oldModel = modelOf(edit.oldText)
  const newModel = modelOf(edit.newText)
  const local = diffLines(oldModel.lines, newModel.lines, budget)
  if (!local.minimal) {
    return {
      additions: local.additions * replacements, deletions: local.deletions * replacements,
      quality: "estimated", reason: "diff_budget_exceeded",
      detail: "The edit text was too large for an exact minimal Diff.",
    }
  }
  return {
    additions: local.additions * replacements,
    deletions: local.deletions * replacements,
    quality: "derived",
  }
}

function derivedPatchCounts(change: Change): Counts | undefined {
  const operation = change.patchOperation
  if (!operation) return undefined
  const counts = patchCounts(operation)
  if (!counts) return undefined
  return { additions: counts.additions, deletions: counts.deletions, quality: "derived" }
}

function writeVolumeCounts(change: Change): Counts | undefined {
  if (change.writtenText === undefined) return undefined
  const additions = lineCount(change.writtenText)
  if (change.submittedComplete === true || change.writtenComplete === true) {
    return { additions, deletions: 0, quality: "derived" }
  }
  if (change.writtenText === "") return undefined
  return {
    additions, deletions: 0, quality: "estimated",
    reason: change.reason ?? "truncated_input",
    detail: "The submitted write content may be incomplete; the count is an estimate of written lines.",
  }
}

function chooseCounts(change: Change, before: ContentState, after: ContentState, budget?: number): Counts | undefined {
  // A write is measured by what it wrote, not by its difference from the previous file.
  if (change.tool === "write") return writeVolumeCounts(change)
  if (change.additions !== undefined && change.deletions !== undefined) {
    return { additions: change.additions, deletions: change.deletions, quality: "recorded" }
  }
  // A creation's submitted content is the exact file content when the tool confirms the
  // file did not exist and no formatter changed it.
  if (change.kind === "added" && after.kind === "complete" && change.writtenComplete !== false && change.formatted !== true) {
    return { additions: after.lines.length, deletions: 0, quality: "derived" }
  }
  const derived = change.editInput ? derivedEditCounts(change, before, budget) : derivedPatchCounts(change)
  if (derived && derived.quality !== "unknown") return derived
  const reconstructed = countsFromStates(change, before, after, budget)
  if (reconstructed) return reconstructed
  return derived
}

const mismatchNote = "The reconstructed Diff did not match the recorded line counts."

/** Use a generated Diff only when it agrees with exact recorded/derived counts. */
function useGeneratedDiff(change: Change, generated: { patch: string; additions: number; deletions: number }): boolean {
  if ((change.countsQuality === "recorded" || change.countsQuality === "derived") &&
      (change.additions !== generated.additions || change.deletions !== generated.deletions)) {
    change.diff = undefined
    change.diffQuality = change.fragments?.length ? "partial" : "missing"
    change.note = mismatchNote
    return false
  }
  change.diff = generated.patch
  change.diffQuality = "reconstructed"
  change.fragments = undefined
  if (change.note === mismatchNote) delete change.note
  return true
}

function localFragments(change: Change, budget?: number): string[] | undefined {
  if (change.editInput && change.editInput.oldText !== change.editInput.newText) {
    const generated = generateDiff(change.path, change.editInput.oldText, change.editInput.newText, budget)
    if (generated) return [generated.patch]
  }
  if (change.patchOperation) {
    const lines = change.patchOperation.chunks.flatMap((chunk) => chunk.lines)
    if (lines.some((line) => line.startsWith("+") || line.startsWith("-"))) {
      const label = change.path.replaceAll(/[\r\n\t]/g, " ")
      return [`--- ${label}\n+++ ${label}\n@@ -1,${lines.length} +1,${lines.length} @@\n${lines.join("\n")}\n`]
    }
  }
  return undefined
}

function applyCounts(change: Change, counts: Counts) {
  delete change.estimatedAdditions
  delete change.estimatedDeletions
  if (counts.quality === "estimated") {
    change.estimatedAdditions = counts.additions
    change.estimatedDeletions = counts.deletions
    delete change.additions
    delete change.deletions
  } else if (counts.quality === "unknown") {
    delete change.additions
    delete change.deletions
  } else {
    change.additions = counts.additions
    change.deletions = counts.deletions
  }
  change.countsQuality = counts.quality
  if (counts.quality === "reconstructed") change.source = "reconstructed"
  if (counts.reason) {
    change.reason = counts.reason
    change.reasonDetail = counts.detail
    if (counts.detail) change.note = counts.detail
  } else {
    delete change.reason
    delete change.reasonDetail
    delete change.note
  }
}

function enrich(
  change: Change,
  before: ContentState,
  after: ContentState,
  active: Map<string, ActiveRecord[]>,
  counters: { baselineCounts: boolean; baselineDiff: boolean },
  budget?: number,
): void {
  const counts = chooseCounts(change, before, after, budget)
  if (counts) applyCounts(change, counts)
  else {
    change.countsQuality = "unknown"
    if (!change.reason) {
      change.reason = "no_baseline"
      change.reasonDetail = "No complete before/after content was available for this operation."
    }
  }

  // A write is displayed as its submitted content, not as a comparison with the old file.
  if (change.tool === "write") {
    if (change.writtenText !== undefined) {
      const patch = fullWritePatch(change.path, change.writtenText)
      if (change.submittedComplete === true || change.writtenComplete === true) {
        change.diff = patch
        change.diffQuality = "full"
        change.fragments = undefined
        change.noChanges = change.writtenText === ""
        if (change.formatted) change.note = "The tool reported formatting; counts reflect the submitted content."
      } else {
        change.diff = undefined
        change.fragments = patch ? [patch] : undefined
        change.diffQuality = "partial"
        change.noChanges = false
      }
    } else {
      change.diff = undefined
      change.diffQuality = change.fragments?.length ? "partial" : "missing"
      change.noChanges = false
    }
  } else {
    // Decide what Diff can be shown, independently from count accuracy.
    const nativeDiff = typeof change.diff === "string" && change.diffQuality === "recorded"
    const generated = !nativeDiff && before.kind !== "unknown" && after.kind !== "unknown"
      ? diffBetween(change, before, after, budget)
      : undefined
    if (nativeDiff) {
      // A recorded Diff whose hunk counts disagree with the recorded totals is kept for
      // inspection but marked partial, so the visible hunks never contradict the totals.
      const seen = unifiedCounts(change.diff!)
      if (!seen && !change.noChanges) {
        change.diffQuality = "partial"
        change.note = "The recorded Diff has incomplete or inconsistent hunks."
      } else if (seen && change.additions !== undefined && change.deletions !== undefined &&
          (seen.additions !== change.additions || seen.deletions !== change.deletions)) {
        change.diffQuality = "partial"
        change.note = "The recorded Diff's hunks do not match the recorded line counts."
      }
    } else if (generated) {
      if (useGeneratedDiff(change, generated)) {
        if (!counts || counts.quality === "estimated" || counts.quality === "unknown" || counts.quality === "reconstructed") {
          counters.baselineCounts = true
        }
        counters.baselineDiff = true
      }
    } else if (change.fragments?.length) {
      change.diff = undefined
      change.diffQuality = "partial"
    } else if (change.diffQuality !== "recorded") {
      change.diff = undefined
      change.diffQuality = "missing"
    }

    if (change.additions === 0 && change.deletions === 0 && before.kind !== "unknown" && after.kind !== "unknown") {
      if (!nativeDiff) {
        change.diff = undefined
        change.fragments = undefined
        change.diffQuality = "reconstructed"
      }
      change.noChanges = true
    }

    if (!change.fragments?.length && change.diffQuality !== "recorded" && change.diffQuality !== "reconstructed") {
      const fragments = localFragments(change, budget)
      if (fragments) {
        change.fragments = fragments
        change.diffQuality = "partial"
      }
    } else if (change.diffQuality === "recorded" || change.diffQuality === "reconstructed") {
      change.fragments = undefined
    }
  }

  if (change.additions === 0 && change.deletions === 0) change.noChanges = true
  if (change.kind === "deleted") change.noChanges = false
  if (before.kind === "absent" && after.kind === "complete" && change.kind === "modified" &&
      (change.tool === "write" || change.patchOperation)) {
    change.kind = "added"
  }

  const entry: ActiveRecord = { change, before, ...counters }
  const list = active.get(change.path) ?? []
  list.push(entry)
  active.set(change.path, list)
}

/**
 * A complete Read immediately after one or more recorded operations is the strongest
 * available evidence of the resulting file (OpenCode may format submitted text). Reverse
 * the invertible operations after the last write/delete, then verify that write and the
 * suffix from their recorded before states.
 */
function reconcileWithRead(pending: readonly ActiveRecord[], read: CompleteState, budget?: number): boolean {
  if (!pending.length) return false
  let reset = -1
  for (let index = pending.length - 1; index >= 0; index--) {
    const change = pending[index].change
    if (change.tool === "write" || change.kind === "write") {
      reset = index
      break
    }
  }
  // With no write, every recorded operation is invertible; verify from the first one.
  if (reset < 0) reset = 0
  if (pending[reset].change.kind === "deleted") return false
  // A suffix containing another write/add/delete cannot be reversed from the Read.
  for (let index = reset + 1; index < pending.length; index++) {
    const change = pending[index].change
    if (change.kind === "added" || change.kind === "deleted" || change.tool === "write") return false
  }

  const afterStates: ContentState[] = new Array(pending.length)
  const fuzzy = pending[reset].change.tool === "write" ? { fuzzy: false } : undefined
  let state: ContentState = read
  for (let index = pending.length - 1; index > reset; index--) {
    afterStates[index] = state
    state = reverseChange(pending[index].change, state, fuzzy)
    if (state.kind === "unknown") return false
  }
  afterStates[reset] = state
  if (fuzzy?.fuzzy) {
    const writer = pending[reset].change
    const derived = afterStates[reset]
    if (writer.writtenComplete !== true || derived.kind !== "complete" ||
        !sameLines(derived.lines, modelOf(writer.writtenText ?? "").lines)) {
      return false
    }
  }

  let verified = false
  for (let index = reset; index < pending.length; index++) {
    const record = pending[index]
    const change = record.change
    const after = afterStates[index]
    // A write is already measured by its submitted content; a later Read does not
    // change that operation volume.
    if (change.tool === "write") {
      verified = true
      continue
    }
    if (change.countsQuality === "recorded" || change.countsQuality === "derived") {
      // Counts are already exact from native metadata or complete structured input.
      if (index > reset) {
        const generated = diffBetween(change, record.before, after, budget)
        if (generated) useGeneratedDiff(change, generated)
      }
      verified = true
      continue
    }
    const counts = countsFromStates(change, record.before, after, budget)
    if (!counts || counts.quality === "unknown") continue
    applyCounts(change, counts)
    if (counts.quality === "reconstructed") change.source = "reconstructed"
    const generated = diffBetween(change, record.before, after, budget)
    if (generated) useGeneratedDiff(change, generated)
    if (change.additions === 0 && change.deletions === 0) {
      change.noChanges = true
      change.diff = undefined
      change.diffQuality = "reconstructed"
    } else {
      change.noChanges = false
    }
    verified = true
  }
  return verified
}

function downgradeConflict(active: Map<string, ActiveRecord[]>, path: string) {
  const list = active.get(path)
  if (!list) return
  for (const { change, baselineCounts, baselineDiff } of list) {
    if (baselineCounts && change.countsQuality !== "recorded" && change.countsQuality !== "derived") {
      delete change.additions
      delete change.deletions
      delete change.estimatedAdditions
      delete change.estimatedDeletions
      change.countsQuality = "unknown"
      change.reason = "baseline_conflict"
      change.reasonDetail = "A later Read returned different content, so the reconstructed counts are not verified."
      change.note = change.reasonDetail
      change.diffQuality = "missing"
      change.diff = undefined
      change.noChanges = false
    } else if (baselineDiff && change.diffQuality === "reconstructed") {
      change.diffQuality = "missing"
      change.diff = undefined
      change.reason = "baseline_conflict"
      change.reasonDetail = "A later Read returned different content, so the reconstructed Diff is not verified."
      change.note = change.reasonDetail
    }
  }
  active.delete(path)
}

function deletedContentFromDiff(patch: string | undefined): CompleteState | undefined {
  if (!patch) return undefined
  const hunks = parseHunks(patch)
  if (!hunks || hunks.length !== 1) return undefined
  const hunk = hunks[0]
  if (!hunk.lines.every((line) => line.prefix !== "+")) return undefined
  if (hunk.newCount !== 0) return undefined
  const lines = hunk.lines.map((line) => line.text)
  return { kind: "complete", lines, finalNewline: !hunk.oldNoNewline, eol: "\n" }
}

/** Best-effort line-level inverse for insert-only edits whose exact text was reformatted. */
function reverseEditLines(lines: readonly string[], edit: EditInput): string[] | undefined {
  if (edit.replaceAll) return undefined
  const local = diffLines(modelOf(edit.oldText).lines, modelOf(edit.newText).lines)
  if (!local.minimal) return undefined
  const inserted = local.edits.flatMap((entry) => entry.type === "insert" ? [entry.line] : [])
  const deleted = local.edits.some((entry) => entry.type === "delete")
  if (!inserted.length || deleted) return undefined
  const result = [...lines]
  const positions: number[] = []
  for (const line of inserted) {
    const matches: number[] = []
    for (let index = 0; index < result.length; index++) if (result[index] === line) matches.push(index)
    if (matches.length !== 1) return undefined
    positions.push(matches[0])
  }
  for (const index of positions.toSorted((a, b) => b - a)) result.splice(index, 1)
  return result
}

function reverseChange(change: Change, after: ContentState, status?: { fuzzy: boolean }): ContentState {
  if (after.kind === "absent") {
    if (change.kind === "deleted") return deletedContentFromDiff(change.diff) ?? unknown
    return unknown
  }
  if (after.kind !== "complete") return unknown
  if (change.kind === "deleted") return deletedContentFromDiff(change.diff) ?? unknown
  if (change.kind === "added") return absent
  const finals = after.finalNewline === undefined ? [false, true] : [after.finalNewline]
  const results: CompleteState[] = []
  for (const final of finals) {
    const text = stateText(after, final)
    let previous: string | undefined
    let usedDiff = false
    if (change.editInput) previous = reverseEdit(text, change.editInput)
    if (previous === undefined && change.patchOperation) previous = reversePatchOperation(text, change.patchOperation)
    if (previous === undefined && change.diff) {
      const inverted = invertPatch(change.diff)
      previous = inverted ? applyPatch(text, inverted) : undefined
      usedDiff = previous !== undefined
    }
    if (previous === undefined && change.editInput) {
      const reversed = reverseEditLines(after.lines, change.editInput)
      if (reversed) {
        previous = reversed.join("\n") + (final ? "\n" : "")
        if (status) status.fuzzy = true
      }
    }
    if (previous === undefined) continue
    const model = modelOf(previous)
    const state: CompleteState = {
      kind: "complete", lines: model.lines,
      finalNewline: usedDiff ? undefined : model.trailingNewline,
      eol: after.eol,
    }
    if (!results.some((entry) => sameLines(entry.lines, state.lines) && entry.finalNewline === state.finalNewline)) results.push(state)
  }
  if (!results.length) return unknown
  if (results.length > 1) {
    if (!results.every((entry) => sameLines(entry.lines, results[0].lines))) return unknown
    return { kind: "complete", lines: results[0].lines, finalNewline: undefined, eol: after.eol }
  }
  return results[0]
}

function needsCounts(change: Change) {
  return change.countsQuality === "unknown" || change.additions === undefined || change.deletions === undefined
}

function fillFromBackward(change: Change, before: ContentState, after: ContentState, budget?: number) {
  if (change.tool === "write") return
  if (before.kind === "unknown" || after.kind === "unknown") return
  if (needsCounts(change)) {
    const counts = countsFromStates(change, before, after, budget)
    if (counts && counts.quality !== "unknown") applyCounts(change, counts)
  }
  if (change.diffQuality === "missing" || change.diff === undefined) {
    const generated = diffBetween(change, before, after, budget)
    if (generated) useGeneratedDiff(change, generated)
  }
}

/**
 * Rebuild file states from native metadata, structured tool input, verified Read
 * baselines and verified reverse reconstruction. Counts accuracy and Diff
 * completeness are tracked independently.
 */
export interface ReconstructOptions {
  /** Override the Diff work budget (tests and advanced callers). */
  diffBudget?: number
}

// The next access can establish that a destination was a file, e.g. mv a b
// followed by an edit of b. Never carry its text back across the shell call.
function verifiedTargets(events: readonly ReconstructEvent[]) {
  const verified = new Set<ReconstructEvent>()
  const pending = new Map<string, ReconstructEvent>()
  for (const event of events) {
    if (event.listing) {
      for (const path of event.listing.paths) {
        const prior = pending.get(path)
        const change = prior?.change
        if (prior && change?.sessionID === event.listing.sessionID &&
            change.interval?.end !== undefined && change.interval.end < event.listing.start) {
          verified.add(prior)
          pending.delete(path)
        }
      }
      continue
    }
    for (const path of eventPaths(event)) {
      const prior = pending.get(path)
      if (!prior) continue
      pending.delete(path)
      if (event.isolated) continue
      if ((event.read && event.read.reason !== "invalid_read") ||
          (event.change?.kind === "modified" && event.change.tool === "edit")) verified.add(prior)
    }
    if (event.shell && event.shell.operation !== "rm" && !event.isolated) pending.set(event.change!.path, event)
  }
  return verified
}

// Measure the whole baseline before building the bounded preview. A Shell
// result never enters applyCounts as recorded or reconstructed evidence.
function measureShell(
  change: Change, target: Evidence, before: ContentState, source: ContentState, budget?: number,
) {
  let counts: Counts | undefined
  if (change.kind === "deleted") {
    if (before.kind !== "complete") {
      change.reason = "delete_without_content"
      return
    }
    counts = countsFromStates(change, before, absent)
    const preview = snippet(change.path, before.lines.slice(0, 100).map((line) => "-" + line))
    if (preview) {
      change.fragments = [preview]
      change.diffQuality = "partial"
      change.note = before.lines.length > 100
        ? "Preview based on previously recorded content (first 100 lines)."
        : "Preview based on previously recorded content."
    }
  } else if (change.kind === "moved" && target !== "file") {
    // The move itself transfers a path. Only measure a replacement when
    // there is evidence that a file already occupied the destination.
    counts = { additions: 0, deletions: 0, quality: "inferred" }
  } else if (target !== "unknown" && source.kind === "complete") {
    counts = countsFromStates(change, before, source, budget)
  }
  if (!counts || counts.quality === "unknown" || counts.quality === "estimated") {
    change.reason = counts?.reason ?? "no_baseline"
    return
  }
  change.additions = counts.additions
  change.deletions = counts.deletions
  change.countsQuality = "inferred"
}

export function reconstructEvents(events: readonly ReconstructEvent[], options?: ReconstructOptions): ReconstructOutput {
  const budget = options?.diffBudget
  const ordered = events.toSorted((a, b) => a.order - b.order)
  const changes: Change[] = []
  const verified = ordered.some((event) => event.shell) ? verifiedTargets(ordered) : undefined
  // Existence can be known even when an edit did not establish complete contents.
  const files = new Set<string>()
  // Tentative contents may inform another Shell operation only. They never
  // establish existence, validate a native edit or participate in reverse replay.
  const tentative = new Map<string, CompleteState>()
  const states = new Map<string, ContentState>()
  const active = new Map<string, ActiveRecord[]>()
  const baselineKinds = new Map<string, string>()
  const counters = { conflicts: 0, reads: 0 }

  // Forward pass.
  for (const event of ordered) {
    if (event.listing) continue
    if (event.shell && event.change) {
      const change = event.change
      const evidence = (path?: string): Evidence => {
        if (!path || event.isolated) return "unknown"
        if (files.has(path)) return "file"
        return states.get(path)?.kind === "absent" ? "absent" : "unknown"
      }
      const target = evidence(change.path)
      const decision = inferShell(event.shell, target, evidence(change.previousPath), !!verified?.has(event))
      const content = (path?: string) => !path || event.isolated ? unknown :
        tentative.get(path) ?? states.get(path) ?? unknown
      const source = event.copyUnordered ? unknown : content(event.copySource ?? change.previousPath)
      if ("reason" in decision) {
        reportShell(change, "evidence", event.isolated ? "concurrent_file_activity" : decision.reason)
      } else {
        const measured = { ...change, kind: decision.kind }
        baselineKinds.set(change.id, target)
        if (target === "file" && decision.kind === "moved") measured.note = "Moved over an existing file."
        if (event.isolated || event.copyUnordered) measured.reason = "concurrent_file_activity"
        else measureShell(measured, target, content(change.path), source, budget)
        changes.push(measured)
      }
      for (const path of eventPaths(event)) {
        files.delete(path)
        states.delete(path)
        active.delete(path)
        tentative.delete(path)
      }
      if ("kind" in decision && source.kind === "complete") tentative.set(change.path, source)
      continue
    }
    if (event.change) changes.push(event.change)
    if (event.isolated) {
      for (const path of eventPaths(event)) {
        tentative.delete(path)
        files.delete(path)
        states.delete(path)
        active.delete(path)
      }
      if (event.read) {
        if (event.read.reason !== "invalid_read") counters.reads++
        continue
      }
      const change = event.change!
      enrich(change, unknown, applyChange(change, unknown), new Map(), { baselineCounts: false, baselineDiff: false }, budget)
      const orderNote = "Another session accessed this file without a verifiable order; no shared baseline was used."
      change.note ??= orderNote
      if (change.diffQuality === "missing" || change.diffQuality === "partial") {
        change.reason ??= "concurrent_file_activity"
        if (change.reason === "no_baseline") change.reason = "concurrent_file_activity"
        if (change.reason === "concurrent_file_activity") change.reasonDetail = orderNote
      }
      continue
    }
    if (event.type === "read") {
      const read = event.read!
      tentative.delete(read.path)
      if (read.reason === "invalid_read") continue
      counters.reads++
      const next = stateFromRead(read)
      if (next.kind === "unknown") continue
      const path = read.path
      files.add(path)
      const current = states.get(path)
      const resolved = next.kind === "complete" && current?.kind === "complete" &&
          sameLines(current.lines, next.lines) && current.finalNewline !== undefined
        ? { ...next, finalNewline: current.finalNewline }
        : next
      const pending = active.get(path)
      if (resolved.kind === "complete" && pending?.length) {
        if (reconcileWithRead(pending, resolved, budget)) {
          active.delete(path)
          states.set(path, resolved)
          continue
        }
      }
      if (current && current.kind !== "unknown") {
        const match = matches(current, resolved)
        if (match === false) {
          counters.conflicts++
          downgradeConflict(active, path)
          // A conflicting segment cannot leave the older whole file usable.
          states.set(path, resolved)
        } else if (match === true) {
          active.delete(path)
        }
      }
      if (resolved.kind === "complete") states.set(path, resolved)
      else if (!current || current.kind === "unknown") states.set(path, resolved)
      continue
    }
    const change = event.change!
    const moved = change.previousPath !== undefined && change.previousPath !== change.path
    const rawBefore = moved ? states.get(change.previousPath!) ?? unknown : states.get(change.path) ?? unknown
    const before = rawBefore.kind === "unknown" && change.kind === "added" ? absent : rawBefore
    const after = applyChange(change, before)
    const inherited = tentative.get(change.previousPath ?? change.path)
    for (const path of eventPaths(event)) tentative.delete(path)
    if (inherited && after.kind === "unknown" && !change.stateUncertain && !change.formatted &&
        (change.kind === "modified" || change.kind === "moved")) {
      const next = applyChange(change, inherited)
      if (next.kind === "complete") tentative.set(change.path, next)
    }
    if (moved) files.delete(change.previousPath!)
    if (change.kind === "deleted" || change.kind === "unknown") files.delete(change.path)
    else files.add(change.path)
    baselineKinds.set(change.id, before.kind)
    const flags = { baselineCounts: false, baselineDiff: false }
    enrich(change, before, after, active, flags, budget)
    if (moved) {
      states.delete(change.previousPath!)
      states.set(change.path, after)
    } else {
      states.set(change.path, after)
    }
  }

  // Backward pass: a verified later Read can reconstruct earlier invertible operations.
  const reverse = new Map<string, ContentState>()
  for (let index = ordered.length - 1; index >= 0; index--) {
    const event = ordered[index]
    if (event.listing) continue
    if (event.isolated || event.shell) {
      for (const path of eventPaths(event)) reverse.delete(path)
      continue
    }
    if (event.type === "read") {
      const read = event.read!
      if (read.reason === "invalid_read") continue
      const next = stateFromRead(read)
      if (next.kind !== "unknown") reverse.set(read.path, next)
      continue
    }
    const change = event.change!
    const moved = change.previousPath !== undefined && change.previousPath !== change.path
    const after = reverse.get(change.path) ?? unknown
    if (after.kind !== "unknown") {
      const before = reverseChange(change, after)
      if (before.kind !== "unknown") {
        fillFromBackward(change, before, after, budget)
      }
      if (moved) {
        reverse.delete(change.path)
        reverse.set(change.previousPath!, before)
      } else {
        reverse.set(change.path, before)
      }
    } else if (change.tool === "write" || change.kind === "write") {
      reverse.set(change.path, change.kind === "added" ? absent : unknown)
    } else if (change.kind === "deleted" && change.diff) {
      const recovered = deletedContentFromDiff(change.diff)
      reverse.set(change.path, recovered ?? unknown)
    }
  }

  // Diagnostics are content-free.
  const reasons: Partial<Record<ReasonCode, number>> = {}
  const records: HistoryDiagnostics["records"] = []
  for (const change of changes) {
    const countsIncomplete = change.countsQuality === "unknown" || change.countsQuality === "estimated" ||
      change.additions === undefined || change.deletions === undefined
    const diffIncomplete = change.diffQuality === "partial" || change.diffQuality === "missing"
    if (!countsIncomplete && !diffIncomplete) continue
    const reason = change.reason ?? (change.diffQuality === "partial" ? "partial_diff" as const
      : change.diffQuality === "missing" ? "missing_diff" as const : "no_baseline" as const)
    reasons[reason] = (reasons[reason] ?? 0) + 1
    records.push({
      id: change.id,
      path: change.path,
      tool: change.tool,
      messageID: change.messageID,
      kind: change.kind,
      reason,
      ...(change.reasonDetail === undefined ? {} : { detail: change.reasonDetail }),
      countsQuality: change.countsQuality ?? "unknown",
      diffQuality: change.diffQuality,
      baseline: baselineKinds.get(change.id) ?? "unknown",
      source: change.source,
    })
  }
  return {
    changes,
    diagnostics: { records, reasons, reads: counters.reads, conflicts: counters.conflicts },
  }
}
