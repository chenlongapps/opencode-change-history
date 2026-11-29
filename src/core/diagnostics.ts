import type { History } from "./types"

/**
 * Development-only diagnostics. Enable with OPENCODE_CHANGE_HISTORY_DEBUG=1.
 * Output never includes file contents, only record metadata and reason codes.
 */
export function diagnosticsEnabled() {
  const value = process.env.OPENCODE_CHANGE_HISTORY_DEBUG
  return value === "1" || value === "true" || value === "debug"
}

export function reportSync(event: string, details: Record<string, string | number | boolean | undefined>) {
  if (diagnosticsEnabled()) console.debug(`[change-history] ${event}`, details)
}

export function reportDiagnostics(history: History, sink: Pick<Console, "debug"> = console) {
  if (!diagnosticsEnabled() || !history.diagnostics) return
  const { records, reasons, reads, conflicts } = history.diagnostics
  sink.debug("[change-history] reconstruction", {
    files: history.files.length,
    operations: history.operations,
    exactAdditions: history.additions,
    exactDeletions: history.deletions,
    estimatedAdditions: history.estimatedAdditions,
    estimatedDeletions: history.estimatedDeletions,
    unknownAdditions: history.unknownAdditions,
    unknownDeletions: history.unknownDeletions,
    reads,
    conflicts,
    reasons,
  })
  for (const record of records) {
    sink.debug("[change-history] partial", record)
  }
}
