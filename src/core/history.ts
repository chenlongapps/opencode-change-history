import type { ParsedMessage } from "./parser"
import { filePath } from "./paths"
import type { FileHistory, History, RecordedChange, Statistics } from "./types"

function emptyStatistics(): Statistics {
  return {
    operations: 0, additions: 0, deletions: 0, estimatedAdditions: 0,
    unknownAdditions: 0, unknownDeletions: 0, incomplete: 0,
  }
}

export function sumStatistics(entries: Iterable<Statistics>): Statistics {
  const total = emptyStatistics()
  for (const entry of entries) {
    total.operations += entry.operations
    total.additions += entry.additions
    total.deletions += entry.deletions
    total.estimatedAdditions += entry.estimatedAdditions
    total.unknownAdditions += entry.unknownAdditions
    total.unknownDeletions += entry.unknownDeletions
    total.incomplete += entry.incomplete
  }
  return total
}

function count(stats: Statistics, change: RecordedChange) {
  stats.operations++
  if (change.additions === undefined) stats.unknownAdditions++
  else stats.additions += change.additions
  if (change.deletions === undefined) stats.unknownDeletions++
  else stats.deletions += change.deletions
  if (change.estimatedAdditions !== undefined) stats.estimatedAdditions += change.estimatedAdditions
  if (change.incomplete) stats.incomplete++
}

/** Consume messages in server sequence order, which also orders copied fork messages. */
export function aggregate(messages: readonly ParsedMessage[], directory: string, boundary?: string): History {
  const stop = boundary === undefined ? -1 : messages.findIndex((message) => message.id === boundary)
  const active = stop >= 0 ? messages.slice(0, stop) : messages
  let location = messages.find((message) => message.type === "location-switched")?.previousDirectory ?? directory
  let workingDirectory = location
  const hasIdle = messages.some((message) => message.type === "idle")
  let turn = 0
  let inTurn = false
  const files = new Map<string, FileHistory>()
  const stats = emptyStatistics()
  const seen = new Set<string>()

  for (const message of active) {
    if (message.directory) {
      location = message.directory
      workingDirectory = location
    }
    if (message.type === "idle") inTurn = false
    if (message.type === "user" && (!hasIdle || !inTurn)) {
      turn++
      inTurn = true
    }
    for (const record of message.changes) {
      if (seen.has(record.id)) continue
      seen.add(record.id)
      const path = filePath(record.path, workingDirectory)
      const previousPath = record.previousPath === undefined ? undefined : filePath(record.previousPath, workingDirectory)
      const change: RecordedChange = {
        ...record,
        path,
        previousPath: previousPath === path ? undefined : previousPath,
        kind: record.kind === "moved" && previousPath === path ? "modified" : record.kind,
        turn: inTurn ? turn : undefined,
        incomplete: record.diffQuality !== "recorded" || record.additions === undefined || record.deletions === undefined,
      }
      let file = files.get(path)
      if (file === undefined) {
        file = { path, lastModified: change.time, changes: [], ...emptyStatistics() }
        files.set(path, file)
      }
      file.changes.push(change)
      file.lastModified = Math.max(file.lastModified, change.time)
      count(file, change)
      count(stats, change)
    }
    if (message.nextCwd !== undefined) workingDirectory = message.nextCwd ?? location
  }

  return { ...stats, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), staged: boundary !== undefined }
}
