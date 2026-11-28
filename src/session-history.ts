import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client"
import { aggregate } from "./core/history"
import { parseMessage, type ParsedMessage } from "./core/parser"
import type { History } from "./core/types"

export type HistoryState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; directory: string; history: History }

export type HistoryClient = {
  message: Pick<OpenCodeClient["message"], "list">
  session: Pick<OpenCodeClient["session"], "get"> & {
    message: Pick<OpenCodeClient["session"]["message"], "get">
  }
}

type Listen = (listener: (event: { details: OpenCodeEvent }) => void) => () => void

const limit = 100

export function openSessionHistory(
  sessionID: string,
  client: HistoryClient,
  listen: Listen,
  publish: (state: HistoryState) => void,
) {
  const abort = new AbortController()
  const options = { signal: abort.signal }
  const messages = new Map<string, ParsedMessage>()
  const dirty = new Set<string>()
  let newest: string | undefined
  let directory: string
  let boundary: string | undefined
  let boundaryUpdate: { value: string | undefined } | undefined
  let reload = true
  let append = false
  let running = false
  let failed = false

  // A descending first page fixes the upper bound while older pages load.
  // The reverse-direction cursor subsequently fetches only newly delivered messages.
  const list = (cursor?: string) =>
    client.message.list(cursor === undefined ? { sessionID, limit, order: "desc" } : { sessionID, limit, cursor }, options)

  async function load() {
    const session = await client.session.get({ sessionID }, options)
    const first = await list()
    newest = first.cursor.previous ?? undefined
    const entries = first.data.map((message) => parseMessage(sessionID, message))
    let cursor = first.cursor.next
    // The 2.4 API can return a cursor even for the last non-empty page.
    while (cursor && !abort.signal.aborted && !reload) {
      const page = await list(cursor)
      if (!page.data.length) break
      cursor = page.cursor.next
      for (const message of page.data) entries.push(parseMessage(sessionID, message))
    }
    if (abort.signal.aborted || reload) return
    directory = session.location.directory
    boundary = session.revert?.messageID
    messages.clear()
    for (const entry of entries.reverse()) messages.set(entry.id, entry)
  }

  async function update(ids: readonly string[], readTail: boolean) {
    const fresh = new Set<string>()
    if (readTail) {
      // A previous cursor returns the next interval in descending order, nearest the anchor.
      let cursor = newest
      do {
        const page = await list(cursor)
        if (reload || abort.signal.aborted) return
        if (!page.data.length) break
        for (const message of page.data.toReversed()) {
          fresh.add(message.id)
          messages.set(message.id, parseMessage(sessionID, message))
        }
        cursor = page.cursor.previous ?? undefined
        newest = cursor
      } while (cursor)
    }
    await Promise.all(ids.filter((id) => messages.has(id) && !fresh.has(id)).map(async (messageID) => {
      const data = await client.session.message.get({ sessionID, messageID }, options)
      if (!reload && !abort.signal.aborted) messages.set(messageID, parseMessage(sessionID, data))
    }))
  }

  async function flush() {
    if (running || abort.signal.aborted) return
    running = true
    try {
      while (!abort.signal.aborted && (reload || append || dirty.size || boundaryUpdate)) {
        const refresh = reload
        const readTail = append
        const ids = [...dirty]
        reload = false
        append = false
        dirty.clear()
        if (refresh || (readTail && !newest)) {
          publish({ status: "loading" })
          await load()
        } else if (readTail || ids.length) {
          await update(ids, readTail)
        }
        if (reload || abort.signal.aborted) continue
        if (boundaryUpdate) {
          boundary = boundaryUpdate.value
          boundaryUpdate = undefined
        }
        failed = false
        publish({ status: "ready", directory, history: aggregate([...messages.values()], directory, boundary) })
      }
    } catch {
      if (!abort.signal.aborted) {
        failed = true
        if (append || dirty.size) reload = true
        if (!reload) publish({ status: "error", message: "Could not read recorded changes from OpenCode." })
      }
    } finally {
      running = false
      if (reload && !abort.signal.aborted) schedule()
    }
  }

  const schedule = () => queueMicrotask(() => void flush())
  const refresh = () => {
    if (abort.signal.aborted) return
    reload = true
    boundaryUpdate = undefined
    schedule()
  }

  const unsubscribe = listen(({ details: event }) => {
    if (event.type === "server.connected") return refresh()
    if (!("sessionID" in event.data) || event.data.sessionID !== sessionID) return
    switch (event.type) {
      case "session.deleted":
        abort.abort()
        messages.clear()
        unsubscribe()
        publish({ status: "error", message: "This session has been deleted." })
        return
      case "session.revert.committed":
      case "session.moved":
        return refresh()
      case "session.revert.staged":
        boundaryUpdate = { value: event.data.revert.messageID }
        break
      case "session.revert.cleared":
        boundaryUpdate = { value: undefined }
        break
      case "session.tool.success":
      case "session.tool.failed":
        dirty.add(event.data.assistantMessageID)
        append = true
        break
      case "session.inbox.delivered":
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        append = true
        break
      default:
        return
    }
    if (failed) reload = true
    schedule()
  })
  publish({ status: "loading" })
  schedule()
  return {
    refresh,
    dispose() {
      abort.abort()
      unsubscribe()
      messages.clear()
    },
  }
}
