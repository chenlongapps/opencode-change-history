import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { unifiedCounts } from "../src/core/diff"
import { parseMessage } from "../src/core/parser"
import { openSessionHistory, type HistoryClient, type HistoryState } from "../src/session-history"

const rootID = process.env.OPENCODE_HISTORY_INTEGRATION_SESSION

test.skipIf(!rootID)("loads a real OpenCode session tree through the public paginated API", async () => {
  const endpoint = await Service.discover()
  if (!endpoint) throw new Error("No running OpenCode service")
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
  expect(["2.4.2", "2.6.7"]).toContain((await client.server.info()).version)

  // Establish the reference set from server ancestry and actual projected tool results.
  const expected = new Set<string>()
  const candidates = new Set<string>()
  const contributingChildren = new Set<string>()
  const subtree = new Set([rootID!])
  for (const sessionID of subtree) {
    let cursor: string | undefined
    do {
      const page = await client.session.list(cursor ? { cursor } : { parentID: sessionID })
      for (const child of page.data) {
        expect(child.parentID).toBe(sessionID)
        subtree.add(child.id)
      }
      cursor = page.cursor.next ?? undefined
    } while (cursor)

    const info = await client.session.get({ sessionID })
    expect(info.revert).toBeUndefined() // Use a settled tree without staged undo for this check.
    cursor = undefined
    do {
      const page = await client.message.list(cursor ? { sessionID, cursor } : { sessionID, order: "desc" })
      for (const message of page.data) {
        const parsed = parseMessage(sessionID, message)
        for (const event of parsed.events) {
          if (event.type === "change" && event.shell) candidates.add(event.change.id)
        }
        for (const change of parsed.changes) {
          expected.add(change.id)
          if (sessionID !== rootID) contributingChildren.add(sessionID)
        }
      }
      cursor = page.cursor.next ?? undefined
    } while (cursor)
  }
  expect(contributingChildren.size).toBeGreaterThanOrEqual(Number(process.env.OPENCODE_HISTORY_INTEGRATION_MIN_CHILDREN ?? 1))

  const paginated: HistoryClient = {
    session: {
      list: (input, options) => client.session.list({ ...input, limit: 2 }, options),
      get: client.session.get,
      message: client.session.message,
    },
    message: { list: (input, options) => client.message.list({ ...input, limit: 8 }, options) },
  }
  const abort = new AbortController()
  const connected = Promise.withResolvers<void>()
  const result = Promise.withResolvers<Extract<HistoryState, { status: "ready" }>>()
  const ready = openSessionHistory(rootID!, paginated, (handle) => {
    void (async () => {
      for await (const details of client.event.subscribe({ signal: abort.signal })) {
        if (details.type === "server.connected") connected.resolve()
        handle({ details })
      }
    })().catch(connected.reject)
    return () => abort.abort()
  }, (state) => {
    if (state.status === "error") result.reject(new Error(state.message))
    if (state.status === "ready" && state.history.files.reduce((sum, file) =>
      sum + file.changes.filter((change) => change.source !== "inferred").length, 0) >= expected.size) result.resolve(state)
  })
  const timeout = setTimeout(() => {
    const error = new Error("Real session history did not converge")
    result.reject(error)
    connected.reject(error)
  }, 20_000)
  try {
    const [{ history }] = await Promise.all([result.promise, connected.promise])
    const changes = history.files.flatMap((file) => file.changes)
    const recorded = changes.filter((change) => change.source !== "inferred")
    expect(new Set(recorded.map((change) => change.id))).toEqual(expected)
    expect(new Set(changes.map((change) => change.id)).size).toBe(changes.length)
    for (const change of changes) {
      expect(subtree.has(change.sessionID)).toBe(true)
      if (change.source === "inferred") {
        expect(candidates.has(change.id)).toBe(true)
        expect(change.countsQuality).toBe(change.incomplete ? "unknown" : "inferred")
      }
      if (!change.diff || change.noChanges || !["recorded", "reconstructed", "full"].includes(change.diffQuality)) continue
      const counts = unifiedCounts(change.diff)
      expect(counts).toBeDefined()
      expect(counts?.additions).toBe(change.additions)
      expect(counts?.deletions).toBe(change.deletions)
    }
    console.info(`Verified ${history.operations} operations across ${history.files.length} files (${contributingChildren.size} contributing child sessions).`)
  } finally {
    clearTimeout(timeout)
    ready.dispose()
  }
}, 60_000)
