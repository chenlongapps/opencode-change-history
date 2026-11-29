/**
 * Development audit over the local OpenCode database (read-only).
 *
 *   bun scripts/audit-sessions.ts [limit]
 *
 * Verifies, across real sessions:
 * - reconstructed/recorded Diff counts agree with exact statistics
 * - every file and session total re-sums from its changes
 * - no aggregation errors
 * and reports remaining incomplete reasons.
 */
import { Database } from "bun:sqlite"
import { homedir } from "node:os"
import { join } from "node:path"
import { unifiedCounts } from "../src/core/diff"
import { aggregate } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import type { SessionMessageInfo } from "@opencode/client"

const database = process.env.OPENCODE_DB ?? join(homedir(), ".local/share/opencode/opencode.db")
const db = new Database(database, { readonly: true })
const limit = Number(process.argv[2] ?? 100_000)
const sessions = db.query("select id, directory from session_v2 order by time_updated desc limit ?").all(limit) as Array<{
  id: string
  directory: string
}>

const totals = {
  sessions: 0, operations: 0, exactLines: 0, incomplete: 0, estimated: 0,
  diffMismatch: 0, partialDiffs: 0, partialMismatch: 0, statMismatch: 0, errors: 0,
  reasons: {} as Record<string, number>,
}

for (const session of sessions) {
  try {
    const rows = db.query("select id, type, time_created, data from session_message where session_id = ? order by seq")
      .all(session.id) as Array<{ id: string; type: string; time_created: number; data: string }>
    const parsed = rows.map((row) => {
      const data = JSON.parse(row.data)
      return parseMessage(session.id, {
        id: row.id, type: row.type, time: { created: row.time_created }, ...data,
      } as unknown as SessionMessageInfo)
    })
    const history = aggregate(parsed, session.directory)
    totals.sessions++
    totals.operations += history.operations
    totals.exactLines += history.additions + history.deletions +
      history.reconstructedAdditions + history.reconstructedDeletions
    totals.incomplete += history.incomplete
    totals.estimated += history.estimatedAdditions + history.estimatedDeletions
    for (const [reason, count] of Object.entries(history.reasons)) {
      totals.reasons[reason] = (totals.reasons[reason] ?? 0) + (count ?? 0)
    }

    let sumExact = 0
    let sumUnknown = 0
    let sumEstimated = 0
    for (const file of history.files) {
      for (const change of file.changes) {
        if (change.diff && !change.noChanges && change.additions !== undefined && change.deletions !== undefined &&
            (change.diffQuality === "recorded" || change.diffQuality === "reconstructed" || change.diffQuality === "full")) {
          const counts = unifiedCounts(change.diff)
          if (!counts || counts.additions !== change.additions || counts.deletions !== change.deletions) {
            totals.diffMismatch++
          }
        }
        if (change.diffQuality === "partial") {
          totals.partialDiffs++
          if (change.diff && change.additions !== undefined && change.deletions !== undefined) {
            const counts = unifiedCounts(change.diff)
            if (counts && (counts.additions !== change.additions || counts.deletions !== change.deletions)) {
              totals.partialMismatch++
            }
          }
        }
        sumExact += (change.additions ?? 0) + (change.deletions ?? 0)
        sumUnknown += Number(change.additions === undefined) + Number(change.deletions === undefined)
        sumEstimated += (change.estimatedAdditions ?? 0) + (change.estimatedDeletions ?? 0)
      }
    }
    const exact = history.additions + history.deletions +
      history.reconstructedAdditions + history.reconstructedDeletions
    const unknown = history.unknownAdditions + history.unknownDeletions
    const estimated = history.estimatedAdditions + history.estimatedDeletions
    if (sumExact !== exact || sumUnknown !== unknown || sumEstimated !== estimated) {
      totals.statMismatch++
    }
  } catch {
    totals.errors++
  }
}

console.log(totals)