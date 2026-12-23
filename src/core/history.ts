import { reportShell } from "./diagnostics"
import type { ParsedEvent, ParsedMessage } from "./parser"
import { filePath } from "./paths"
import { eventPaths, reconstructEvents, type ReconstructEvent, type ReconstructOptions } from "./reconstruct"
import type { FileHistory, History, RecordedChange, Statistics } from "./types"

function emptyStatistics(): Statistics {
  return {
    inferred: 0, inferredAdditions: 0, inferredDeletions: 0, issues: 0,
    operations: 0, additions: 0, deletions: 0, estimatedAdditions: 0, estimatedDeletions: 0,
    reconstructedAdditions: 0, reconstructedDeletions: 0, reconstructed: 0,
    unknownAdditions: 0, unknownDeletions: 0, incomplete: 0, partialDiffs: 0, reasons: {},
  }
}

export function sumStatistics(entries: Iterable<Statistics>): Statistics {
  const total = emptyStatistics()
  for (const entry of entries) {
    total.operations += entry.operations
    total.inferred += entry.inferred
    total.inferredAdditions += entry.inferredAdditions
    total.inferredDeletions += entry.inferredDeletions
    total.issues += entry.issues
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
  const inferred = change.source === "inferred"
  const add = change.additions
  const del = change.deletions
  if (inferred) {
    stats.inferred++
    if (add !== undefined) stats.inferredAdditions += add
    if (del !== undefined) stats.inferredDeletions += del
  } else if (change.countsQuality === "reconstructed") {
    if (add !== undefined) stats.reconstructedAdditions += add
    if (del !== undefined) stats.reconstructedDeletions += del
  } else {
    if (add !== undefined) stats.additions += add
    if (del !== undefined) stats.deletions += del
  }
  if (add === undefined) {
    if (change.estimatedAdditions === undefined) stats.unknownAdditions++
    else stats.estimatedAdditions += change.estimatedAdditions
  }
  if (del === undefined) {
    if (change.estimatedDeletions === undefined) stats.unknownDeletions++
    else stats.estimatedDeletions += change.estimatedDeletions
  }
  if (change.incomplete) stats.incomplete++
  if ((!inferred && (change.incomplete || change.diffQuality === "missing")) ||
      change.reason === "baseline_conflict" || change.reason === "native_diff_invalid" ||
      change.reason === "concurrent_file_activity" || change.reason === "diff_budget_exceeded") stats.issues++
  if (change.countsQuality === "reconstructed") stats.reconstructed++
  if (change.diffQuality === "partial" || change.diffQuality === "missing") stats.partialDiffs++
  if (change.reason) stats.reasons[change.reason] = (stats.reasons[change.reason] ?? 0) + 1
}

export function changeStatistics(change: RecordedChange) {
  const stats = emptyStatistics()
  count(stats, change)
  // A timeline card can include a separate estimated contribution.
  stats.estimatedAdditions = change.estimatedAdditions ?? 0
  stats.estimatedDeletions = change.estimatedDeletions ?? 0
  return stats
}

type Volumes = Pick<Statistics, "additions" | "deletions" | "reconstructedAdditions" | "reconstructedDeletions" |
  "estimatedAdditions" | "estimatedDeletions" | "inferredAdditions" | "inferredDeletions">

export function displayedLines(stats: Volumes) {
  return {
    added: stats.additions + stats.reconstructedAdditions + stats.estimatedAdditions + stats.inferredAdditions,
    removed: stats.deletions + stats.reconstructedDeletions + stats.estimatedDeletions + stats.inferredDeletions,
  }
}

export function messageFrames(messages: readonly ParsedMessage[], directory: string, initialCwd?: string) {
  let location = messages.find((message) => message.type === "location-switched")?.previousDirectory ?? directory
  let workingDirectory = initialCwd ?? location
  const hasIdle = messages.some((message) => message.type === "idle")
  let turn = 0
  let inTurn = false
  return messages.map((message) => {
    if (message.directory) location = workingDirectory = message.directory
    if (message.type === "idle") inTurn = false
    if (message.type === "user" && (!hasIdle || !inTurn)) {
      turn++
      inTurn = true
    }
    const frame = { message, location, directory: workingDirectory, turn: inTurn ? turn : undefined }
    if (message.nextCwd !== undefined) workingDirectory = message.nextCwd ?? location
    return frame
  })
}

export interface HistoryStream {
  frames: ReturnType<typeof messageFrames>
  stop: number
  /** A child's operations inherit the corresponding turn in the displayed root. */
  context?: (time: number) => { visible: boolean; turn?: number }
}

type SessionEvent = ReconstructEvent & { sessionID: string; start: number; end: number; mergeTime: number }

/** Sort for display without reversing any session's transcript order. */
function mergeEvents(events: SessionEvent[]) {
  events.sort((a, b) => a.mergeTime - b.mergeTime || a.sessionID.localeCompare(b.sessionID) || a.order - b.order)
  const byPath = new Map<string, SessionEvent[]>()
  for (const event of events) {
    const paths = eventPaths(event)
    if (event.copySource) paths.push(event.copySource)
    for (const path of paths) {
      const entries = byPath.get(path) ?? []
      entries.push(event)
      byPath.set(path, entries)
    }
  }
  for (const [path, entries] of byPath) {
    if (entries.every((entry) => entry.sessionID === entries[0].sessionID)) continue
    markUnordered(entries, false, path)
    markUnordered(entries.toReversed(), true, path)
  }
  return events.map((event, order) => { event.order = order; return event })
}

/** Find overlapping/inverted cross-session access in both directions, including non-adjacent events. */
function markUnordered(events: SessionEvent[], reverse: boolean, path: string) {
  type Bound = { sessionID: string; time: number }
  const extrema = (bounds: Bound[], sessionID: string, time: number) => {
    const index = bounds.findIndex((entry) => entry.sessionID === sessionID)
    if (index >= 0 && bounds[index].time >= time) return
    if (index >= 0) bounds.splice(index, 1)
    bounds.push({ sessionID, time })
    bounds.sort((a, b) => b.time - a.time)
    if (bounds.length > 2) bounds.pop()
  }
  const writes: Bound[] = []
  const accesses: Bound[] = []
  for (const event of events) {
    const limit = reverse ? -event.end : event.start
    // A copy needs its source for inference only. Never invalidate the
    // native source history because a concurrent copy could not use it.
    if (path === event.copySource) {
      const writer = writes.find((entry) => entry.sessionID !== event.sessionID)
      if (writer && writer.time >= limit) event.copyUnordered = true
      continue
    }
    const bound = (event.read ? writes : accesses).find((entry) => entry.sessionID !== event.sessionID)
    if (bound && bound.time >= limit) event.isolated = true
    const time = reverse ? -event.start : event.end
    extrema(accesses, event.sessionID, time)
    if (event.change) extrema(writes, event.sessionID, time)
  }
}

/** Consume messages in server sequence order, which also orders copied fork messages. */
export function aggregate(messages: readonly ParsedMessage[], directory: string, boundary?: string, options?: ReconstructOptions): History {
  const stop = boundary === undefined ? -1 : messages.findIndex((message) => message.id === boundary)
  return aggregateStreams([{ frames: messageFrames(messages, directory), stop }], boundary !== undefined, options)
}

export function aggregateStreams(streams: readonly HistoryStream[], staged: boolean, options?: ReconstructOptions): History {
  const seen = new Set<string>()
  const events: SessionEvent[] = []
  const turns = new Map<string, number | undefined>()
  for (const { frames, stop, context } of streams) {
    let mergeTime = -Infinity
    for (let index = 0; index < (stop < 0 ? frames.length : stop); index++) {
      const { message, directory, turn } = frames[index]
      const pending = message.events ?? [
        ...message.changes.map((change) => ({ type: "change" as const, change })),
        ...message.reads.map((read) => ({ type: "read" as const, read })),
      ]
      for (const event of pending as readonly ParsedEvent[]) {
        const record = event.type === "listing" ? event.listing : event.type === "read" ? event.read : event.change
        const start = record.interval?.start ?? -Infinity
        const end = Math.max(start, record.interval?.end ?? Infinity)
        const child = context?.(start === -Infinity ? record.time : start)
        if (child?.visible === false || seen.has(record.id)) continue
        seen.add(record.id)
        mergeTime = Math.max(mergeTime, record.time)
        const order = events.length
        const timing = { order, mergeTime, start, end, sessionID: record.sessionID }
        if (event.type === "listing") {
          const { files, workdir } = event.listing
          const cwd = workdir ? filePath(workdir, directory) : directory
          events.push({ ...timing, type: "listing", listing: {
            sessionID: record.sessionID, start, paths: files.map((name) => filePath(name, cwd)),
          } })
          continue
        }
        const shell = event.type === "change" ? event.shell : undefined
        const cwd = shell?.workdir ? filePath(shell.workdir, directory) : directory
        const path = filePath(event.type === "read" ? event.read.path : event.change.path, cwd)
        if (event.type === "read") {
          events.push({ ...timing, type: "read", read: { ...event.read, path } })
        } else {
          turns.set(record.id, child ? child.turn : turn)
          const { previousPath } = event.change
          const from = previousPath === undefined ? undefined : filePath(previousPath, cwd)
          if (shell && (!path.startsWith("/") || path.startsWith("//"))) {
            reportShell(event.change, "path", "unresolved_target")
            continue
          }
          const source = shell?.from ? filePath(shell.from, cwd) : undefined
          if (source !== undefined) {
            if (source === path || !source.startsWith("/")) {
              reportShell(event.change, "path", source === path ? "same_path" : "unresolved_source")
              continue
            }
          }
          events.push({
            ...timing,
            type: "change",
            shell, copySource: shell?.operation === "cp" ? source : undefined,
            change: { ...event.change, path, previousPath: from },
          })
        }
      }
    }
  }

  const reconstructed = reconstructEvents(streams.length > 1 ? mergeEvents(events) : events, options)
  const stats = emptyStatistics()
  const files = new Map<string, FileHistory>()

  for (const change of reconstructed.changes) {
    const {
      writtenText: _writtenText, writtenComplete: _writtenComplete, editInput: _editInput,
      patchOperation: _patchOperation, stateUncertain: _stateUncertain, formatted: _formatted,
      interval: _interval,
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
        (change.additions === undefined && change.estimatedAdditions === undefined) ||
        (change.deletions === undefined && change.estimatedDeletions === undefined),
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
    staged,
    ...(diagnostics.records.length || diagnostics.conflicts
      ? { diagnostics }
      : {}),
  }
}
