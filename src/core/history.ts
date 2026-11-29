import type { ParsedEvent, ParsedMessage } from "./parser"
import { filePath } from "./paths"
import { reconstructEvents, type ReconstructEvent, type ReconstructOptions } from "./reconstruct"
import type { FileHistory, History, RecordedChange, Statistics } from "./types"

function emptyStatistics(): Statistics {
  return {
    operations: 0, additions: 0, deletions: 0, estimatedAdditions: 0, estimatedDeletions: 0,
    reconstructedAdditions: 0, reconstructedDeletions: 0, reconstructed: 0,
    unknownAdditions: 0, unknownDeletions: 0, incomplete: 0, partialDiffs: 0, reasons: {},
  }
}

export function sumStatistics(entries: Iterable<Statistics>): Statistics {
  const total = emptyStatistics()
  for (const entry of entries) {
    total.operations += entry.operations
    total.additions += entry.additions
    total.deletions += entry.deletions
    total.estimatedAdditions += entry.estimatedAdditions
    total.estimatedDeletions += entry.estimatedDeletions
    total.reconstructedAdditions += entry.reconstructedAdditions
    total.reconstructedDeletions += entry.reconstructedDeletions
    total.reconstructed += entry.reconstructed
    total.unknownAdditions += entry.unknownAdditions
    total.unknownDeletions += entry.unknownDeletions
    total.incomplete += entry.incomplete
    total.partialDiffs += entry.partialDiffs
    for (const [reason, count] of Object.entries(entry.reasons) as [keyof Statistics["reasons"], number][]) {
      total.reasons[reason] = (total.reasons[reason] ?? 0) + count
    }
  }
  return total
}

function count(stats: Statistics, change: RecordedChange) {
  stats.operations++
  const exact = (value: number | undefined, estimated: number | undefined) => {
    if (value !== undefined) return { exact: value, estimated: 0, unknown: false }
    if (estimated !== undefined) return { exact: 0, estimated, unknown: false }
    return { exact: 0, estimated: 0, unknown: true }
  }
  const added = exact(change.additions, change.estimatedAdditions)
  const removed = exact(change.deletions, change.estimatedDeletions)
  if (added.exact) {
    if (change.countsQuality === "reconstructed") stats.reconstructedAdditions += added.exact
    else stats.additions += added.exact
  }
  if (removed.exact) {
    if (change.countsQuality === "reconstructed") stats.reconstructedDeletions += removed.exact
    else stats.deletions += removed.exact
  }
  stats.estimatedAdditions += added.estimated
  stats.estimatedDeletions += removed.estimated
  if (added.unknown) stats.unknownAdditions++
  if (removed.unknown) stats.unknownDeletions++
  if (change.countsQuality === "unknown" || added.unknown || removed.unknown) stats.incomplete++
  if (change.countsQuality === "reconstructed") stats.reconstructed++
  if (change.diffQuality === "partial" || change.diffQuality === "missing") stats.partialDiffs++
  if (change.reason) stats.reasons[change.reason] = (stats.reasons[change.reason] ?? 0) + 1
}

/** Consume messages in server sequence order, which also orders copied fork messages. */
export function aggregate(messages: readonly ParsedMessage[], directory: string, boundary?: string, options?: ReconstructOptions): History {
  const stop = boundary === undefined ? -1 : messages.findIndex((message) => message.id === boundary)
  const active = stop >= 0 ? messages.slice(0, stop) : messages
  let location = messages.find((message) => message.type === "location-switched" && message.childDirectory === undefined)?.previousDirectory ?? directory
  let workingDirectory = location
  const hasIdle = messages.some((message) => message.type === "idle" && message.childDirectory === undefined)
  let turn = 0
  let inTurn = false
  const seen = new Set<string>()
  const seenReads = new Set<string>()
  const events: ReconstructEvent[] = []
  const turns = new Map<string, number | undefined>()
  let order = 0

  for (const message of active) {
    const child = message.childDirectory !== undefined
    const messageDirectory = child ? message.childDirectory! : workingDirectory
    if (!child && message.directory) {
      location = message.directory
      workingDirectory = location
    }
    if (!child && message.type === "idle") inTurn = false
    if (!child && message.type === "user" && (!hasIdle || !inTurn)) {
      turn++
      inTurn = true
    }
    const messageTurn = inTurn ? turn : undefined
    const pending = message.events ?? [
      ...message.changes.map((change) => ({ type: "change" as const, change })),
      ...message.reads.map((read) => ({ type: "read" as const, read })),
    ]
    for (const event of pending as readonly ParsedEvent[]) {
      if (event.type === "read") {
        if (seenReads.has(event.read.id)) continue
        seenReads.add(event.read.id)
        events.push({
          order: order++,
          type: "read",
          read: { ...event.read, path: filePath(event.read.path, messageDirectory) },
        })
        continue
      }
      const record = event.change
      if (seen.has(record.id)) continue
      seen.add(record.id)
      turns.set(record.id, messageTurn)
      events.push({
        order: order++,
        type: "change",
        change: {
          ...record,
          path: filePath(record.path, messageDirectory),
          previousPath: record.previousPath === undefined ? undefined : filePath(record.previousPath, messageDirectory),
        },
      })
    }
    if (!child && message.nextCwd !== undefined) workingDirectory = message.nextCwd ?? location
  }

  const reconstructed = reconstructEvents(events, options)
  const stats = emptyStatistics()
  const files = new Map<string, FileHistory>()

  for (const change of reconstructed.changes) {
    const {
      writtenText: _writtenText, writtenComplete: _writtenComplete, editInput: _editInput,
      patchOperation: _patchOperation, stateUncertain: _stateUncertain, formatted: _formatted,
      ...visible
    } = change
    const previousPath = visible.previousPath
    const record: RecordedChange = {
      ...visible,
      path: change.path,
      previousPath: previousPath === change.path ? undefined : previousPath,
      kind: change.kind === "moved" && previousPath === change.path ? "modified" : change.kind,
      turn: turns.get(change.id),
      incomplete: change.countsQuality === "unknown" ||
        (change.countsQuality === undefined && (change.additions === undefined || change.deletions === undefined)),
    }
    let file = files.get(record.path)
    if (file === undefined) {
      file = { path: record.path, lastModified: record.time, changes: [], ...emptyStatistics() }
      files.set(record.path, file)
    }
    file.changes.push(record)
    file.lastModified = Math.max(file.lastModified, record.time)
    count(file, record)
    count(stats, record)
  }

  const diagnostics = reconstructed.diagnostics
  return {
    ...stats,
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    staged: boundary !== undefined,
    ...(diagnostics.records.length || diagnostics.conflicts
      ? { diagnostics }
      : {}),
  }
}