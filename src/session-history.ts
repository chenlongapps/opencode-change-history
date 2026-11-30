import type { OpenCodeClient, OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"
import { reportDiagnostics, reportSync } from "./core/diagnostics"
import { parseMessage, type ChildInvocation, type ParsedMessage } from "./core/parser"
import { aggregateTree, type CommittedUndo, type SessionTranscript } from "./core/session-tree"
import type { History } from "./core/types"

export type HistoryState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; directory: string; history: History }

export type HistoryClient = {
  message: Pick<OpenCodeClient["message"], "list">
  session: Pick<OpenCodeClient["session"], "get" | "list"> & {
    message: Pick<OpenCodeClient["session"]["message"], "get">
  }
}

type Listen = (listener: (event: { details: OpenCodeEvent }) => void) => () => void
type Dirty = Map<string, Set<string>>

interface SessionCache {
  id: string
  abort: AbortController
  parent?: string
  verified: boolean
  legacy: boolean
  info?: SessionInfo
  messages?: Map<string, ParsedMessage>
  newest?: string
  boundary?: string
  boundaryRevision: number
  revision: number
  seq?: number
  reconcileGapAt: number
  gap: boolean
  full: boolean
  discover: boolean
  tail: boolean
  dirty: Dirty
  committed: CommittedUndo[]
  failures: number
  retry?: ReturnType<typeof setTimeout>
  incompleteMessages: boolean
  incompleteDiscovery: boolean
}

const pageSize = 100
const pageBudget = 512
const sessionBudget = 512
const messageBudget = 100_000
const dirtyBudget = 32
const concurrency = 6
const retryDelays = [250, 1_000, 4_000]

function errorCode(error: unknown) {
  const tag = error instanceof Error ? error.name : ""
  return /^[a-z][\w.]{0,60}$/i.test(tag) ? tag : "UnknownError"
}

export function openSessionHistory(
  sessionID: string,
  client: HistoryClient,
  listen: Listen,
  publish: (state: HistoryState) => void,
) {
  const abort = new AbortController()
  const options = (cache: SessionCache) => ({
    signal: AbortSignal.any([abort.signal, cache.abort.signal, AbortSignal.timeout(10_000)]),
  })
  const sessions = new Map<string, SessionCache>()
  const pending = new Set<SessionCache>()
  const inFlight = new Set<SessionCache>()
  const deleted = new Set<string>()
  const rejected = new Map<string, boolean>()
  let cachedMessages = 0
  let scheduled = false
  let limitedSessions = false
  let publication: ReturnType<typeof setTimeout> | undefined
  let unsubscribe = () => {}

  function log(event: string, id: string, details: Record<string, string | number | boolean | undefined> = {}) {
    reportSync(event, { rootSessionID: sessionID, sessionID: id, ...details })
  }

  function schedule() {
    if (scheduled || abort.signal.aborted) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; flush() })
  }

  function enqueue(cache: SessionCache) {
    if (cache.retry !== undefined) {
      clearTimeout(cache.retry)
      cache.retry = undefined
    }
    pending.add(cache)
    schedule()
  }

  function register(id: string, parent?: string, verified = false, legacy = false, info?: SessionInfo) {
    if (deleted.has(id) || (parent && id === sessionID) || id === parent) return
    const rejectedAsLegacy = rejected.get(JSON.stringify([parent, id]))
    if (!verified && (rejectedAsLegacy === true || (rejectedAsLegacy === false && !legacy))) return
    const existing = sessions.get(id)
    if (existing) {
      existing.legacy ||= legacy && existing.parent === parent
      if (!verified || existing.verified) return
      existing.verified = true
      existing.parent = parent
      existing.revision++
      existing.full = true
      existing.discover = true
      if (!existing.messages && existing.boundaryRevision === 0) {
        existing.info = info
        existing.boundary = info?.revert?.messageID
      }
      enqueue(existing)
      return
    }
    if (sessions.size >= sessionBudget) {
      if (!limitedSessions) log("session_budget_reached", id, { limit: sessionBudget, parentID: parent })
      limitedSessions = true
      return
    }
    const cache: SessionCache = {
      id, parent, verified, legacy, info, abort: new AbortController(), boundary: info?.revert?.messageID,
      boundaryRevision: 0, revision: 0, reconcileGapAt: 0, gap: false, full: true, discover: true,
      tail: false, dirty: new Map(), committed: [], failures: 0, incompleteMessages: false, incompleteDiscovery: false,
    }
    sessions.set(id, cache)
    enqueue(cache)
  }

  function forget(cache: SessionCache, missing: boolean) {
    const queue = [cache]
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]
      if (sessions.get(current.id) !== current) continue
      current.abort.abort()
      if (current.retry !== undefined) clearTimeout(current.retry)
      if (missing && deleted.size < sessionBudget) deleted.add(current.id)
      pending.delete(current)
      cachedMessages -= current.messages?.size ?? 0
      sessions.delete(current.id)
      for (const child of sessions.values()) {
        if (child.parent === current.id) queue.push(child)
      }
    }
    if (cache.id === sessionID) {
      dispose()
      publish({ status: "error", message: "This session has been deleted." })
    }
  }

  function valid(cache: SessionCache, revision: number) {
    return !abort.signal.aborted && cache.revision === revision && sessions.get(cache.id) === cache
  }

  function rememberUndo(cache: SessionCache, to: string, committedAt: number, missed = false) {
    const messages = [...cache.messages?.values() ?? []]
    const stop = messages.findIndex((message) => message.id === to)
    if (stop < 0) {
      log("undo_boundary_missing", cache.id, { messageID: to })
      return
    }
    if (cache.committed.length >= pageBudget) {
      log("undo_budget_reached", cache.id, { limit: pageBudget })
      return
    }
    cache.committed.push({
      boundaryTime: messages[stop].created, committedAt,
      invocations: messages.slice(stop).flatMap((message) => message.childInvocations ?? []),
      // After reconnect, a fresh API-only child may belong to new work. Only infer
      // a removed launch for children we already knew about before rediscovery.
      knownChildren: missed ? new Set([...sessions.values()]
        .filter((child) => child.parent === cache.id && child.messages !== undefined).map((child) => child.id)) : undefined,
    })
    if (!missed) {
      for (const message of messages.slice(stop)) {
        if (cache.messages?.delete(message.id)) cachedMessages--
      }
      cache.newest = undefined
    }
  }

  async function discover(cache: SessionCache, revision: number) {
    // Activity moves rows forward in an oldest-first scan instead of behind its cursor.
    // The cursor carries the parent filter and order, even on the last non-empty page.
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await client.session.list(cursor ? { cursor, limit: pageSize }
        : { parentID: cache.id, limit: pageSize, order: "asc" }, options(cache))
      if (!valid(cache, revision)) return
      for (const child of page.data) {
        if (child.parentID === cache.id) register(child.id, cache.id, true, false, child)
      }
      cursor = page.data.length ? page.cursor.next ?? undefined : undefined
      if (!cursor) break
      if (cursors.has(cursor) || cursors.size >= pageBudget || limitedSessions) {
        cache.incompleteDiscovery = true
        log("child_pagination_incomplete", cache.id, { pages: cursors.size + 1 })
        return
      }
      cursors.add(cursor)
    } while (cursor)
    cache.incompleteDiscovery = false
  }

  async function readMessages(cache: SessionCache, revision: number, full: boolean, tail: boolean, dirty: Dirty) {
    const boundaryRevision = cache.boundaryRevision
    // Listed children already include location and revert state. Reconciliation reads fresh session info.
    const fetchInfo = full && (cache.messages || !cache.info)
    const info = fetchInfo
      ? await client.session.get({ sessionID: cache.id }, options(cache)) : cache.info!
    if (!valid(cache, revision)) return
    const fork = cache.parent ? sessions.get(cache.parent)?.info?.fork : undefined
    if (cache.parent && info.parentID !== cache.parent && (info.parentID || cache.verified || !cache.legacy || fork)) {
      log("child_reference_rejected", cache.id, { expectedParentID: cache.parent, parentID: info.parentID })
      if (rejected.size < sessionBudget) rejected.set(JSON.stringify([cache.parent, cache.id]), cache.legacy)
      forget(cache, false)
      return
    }
    const replace = full || (tail && !cache.newest)
    const oldSize = cache.messages?.size ?? 0
    const maxEntries = Math.max(0, messageBudget - cachedMessages + (replace ? oldSize : 0))
    const entries = new Map<string, ParsedMessage>()
    const seenTerminal = new Map<string, Set<string>>()
    const parse = (message: SessionMessageInfo) => {
      if (dirty.has(message.id) && message.type === "assistant") {
        seenTerminal.set(message.id, new Set(message.content.flatMap((part) =>
          part.type === "tool" && (part.state.status === "completed" || part.state.status === "error") ? [part.id] : [],
        )))
      }
      entries.set(message.id, parseMessage(cache.id, message))
    }
    let newest = replace ? undefined : cache.newest
    let complete = true
    if (replace || tail) {
      let cursor = replace ? undefined : newest
      const cursors = new Set<string>()
      do {
        const page = await client.message.list(cursor
          ? { sessionID: cache.id, limit: pageSize, cursor }
          : { sessionID: cache.id, limit: pageSize, order: "desc" }, options(cache))
        if (!valid(cache, revision)) return
        if (!page.data.length) break
        const list = replace ? page.data : page.data.toReversed()
        const remaining = Math.max(0, maxEntries - entries.size)
        for (const message of list.slice(0, remaining)) parse(message)
        if (!replace || cursors.size === 0) newest = page.cursor.previous ?? newest
        cursor = (replace ? page.cursor.next : page.cursor.previous) ?? undefined
        if (list.length > remaining || (cursor && (cursors.has(cursor) || cursors.size >= pageBudget))) {
          complete = false
          break
        }
        if (cursor) cursors.add(cursor)
      } while (cursor)
    }
    for (const [messageID, terminals] of dirty) {
      if (!entries.has(messageID)) {
        if (replace || !cache.messages?.has(messageID)) {
          // A terminal message outside the visible projection calls for a bounded reconciliation.
          if (terminals.size && complete) throw new Error("Terminal message missing", { cause: "TerminalMessageMissing" })
          continue
        }
        parse(await client.session.message.get({ sessionID: cache.id, messageID }, options(cache)))
        if (!valid(cache, revision)) return
      }
      for (const terminal of terminals) {
        if (!seenTerminal.get(messageID)?.has(terminal)) {
          throw new Error("Terminal tool missing", { cause: "TerminalToolMissing" })
        }
      }
    }
    if (full && complete && cache.messages) {
      const lost = [...cache.messages.keys()].find((id) => !entries.has(id))
      if (lost) {
        log("transcript_suffix_changed", cache.id, { firstMissingMessageID: lost })
        rememberUndo(cache, lost, info.time.updated, true)
      }
    }
    if (full) {
      cache.info = info
      if (fetchInfo && cache.boundaryRevision === boundaryRevision) cache.boundary = info.revert?.messageID
    }
    if (replace) {
      cachedMessages -= oldSize
      cache.messages = new Map()
    }
    const references: ChildInvocation[] = []
    for (const [id, entry] of replace ? [...entries].reverse() : entries) {
      if (!cache.messages!.has(id)) {
        if (cachedMessages >= messageBudget) { complete = false; continue }
        cachedMessages++
      }
      cache.messages!.set(id, entry)
      if (entry.childInvocations) references.push(...entry.childInvocations)
    }
    cache.newest = newest
    cache.incompleteMessages = replace ? !complete : cache.incompleteMessages || !complete
    if (!complete) log("message_pagination_incomplete", cache.id, { cachedMessages, limit: messageBudget })
    return references
  }

  async function sync(cache: SessionCache) {
    const { revision, full, tail, dirty, discover: readChildren } = cache
    cache.full = cache.tail = cache.discover = false
    cache.dirty = new Map()
    let references: ChildInvocation[] | undefined
    let failed = false
    if (full || tail || dirty.size) {
      try {
        references = await readMessages(cache, revision, full, tail, dirty)
      } catch (error) {
        if (!valid(cache, revision)) return
        const code = errorCode(error)
        if (code === "SessionNotFoundError") {
          // A new session's sidebar mounts before its record is committed, so a
          // not-found before the first successful read is not proof of deletion.
          if (cache.messages === undefined && cache.failures < retryDelays.length) {
            log("session_not_found_retry", cache.id, { parentID: cache.parent, attempt: cache.failures + 1 })
            failed = cache.full = true
          } else {
            log("session_missing", cache.id, { parentID: cache.parent })
            forget(cache, true)
            return
          }
        } else {
          failed = cache.full = cache.incompleteMessages = true
          const cause = error instanceof Error ? error.cause : undefined
          const projection = cause === "TerminalMessageMissing" || cause === "TerminalToolMissing" ? cause : undefined
          log("message_load_failed", cache.id, { code: projection ?? code, attempt: cache.failures + 1 })
        }
      }
    }
    if (!valid(cache, revision)) return
    if (readChildren && cache.messages) {
      try {
        await discover(cache, revision)
      } catch (error) {
        if (!valid(cache, revision)) return
        failed = cache.discover = cache.incompleteDiscovery = true
        log("child_discovery_failed", cache.id, { code: errorCode(error), attempt: cache.failures + 1 })
      }
    } else cache.discover ||= readChildren
    if (!valid(cache, revision)) return
    for (const call of references ?? []) {
      if (call.childID) register(call.childID, cache.id, false, call.legacy && call.confirmed)
    }
    if (!failed) {
      cache.failures = 0
      return
    }
    const delay = retryDelays[cache.failures++]
    if (delay !== undefined && !pending.has(cache)) {
      cache.retry = setTimeout(() => enqueue(cache), delay)
    }
  }

  function publishHistory() {
    const root = sessions.get(sessionID)
    if (!root?.messages || !root.info) {
      // A first load that is still being retried is not a failure yet; keep showing Loading.
      if (root?.retry !== undefined) return
      publish({ status: "error", message: "Could not read recorded changes from OpenCode." })
      return
    }
    const transcripts = new Map<string, SessionTranscript>()
    let incomplete = Number(limitedSessions)
    for (const cache of sessions.values()) {
      if (cache.incompleteDiscovery || cache.incompleteMessages || !cache.messages) incomplete++
      if (!cache.info || !cache.messages) continue
      if (cache.boundary && !cache.messages.has(cache.boundary)) {
        incomplete++
        log("revert_boundary_not_loaded", cache.id, { messageID: cache.boundary })
      }
      transcripts.set(cache.id, {
        directory: cache.info.location.directory, created: cache.info.time.created,
        messages: [...cache.messages.values()], children: [], boundary: cache.boundary, committed: cache.committed,
      })
    }
    const children = new Map<string, string[]>()
    for (const { id, parent } of sessions.values()) {
      if (parent === undefined) continue
      const list = children.get(parent) ?? []
      list.push(id)
      children.set(parent, list)
    }
    for (const [parent, ids] of children) {
      const transcript = transcripts.get(parent)
      if (transcript) transcript.children = ids
    }
    if (incomplete) log("history_incomplete", sessionID, { incompleteSources: incomplete })
    const history = aggregateTree(sessionID, transcripts)
    reportDiagnostics(history)
    publish({ status: "ready", directory: root.info.location.directory, history })
  }

  function flush() {
    if (abort.signal.aborted) return
    for (const cache of pending) {
      if (inFlight.size >= concurrency) break
      if (inFlight.has(cache)) continue
      pending.delete(cache)
      inFlight.add(cache)
      void sync(cache).finally(() => {
        inFlight.delete(cache)
        schedule()
      })
    }
    if (!inFlight.size && !pending.size) {
      clearTimeout(publication)
      publication = undefined
      publishHistory()
    } else if (publication === undefined && sessions.get(sessionID)?.messages) {
      // A slow child or a sustained burst must not hold back already verified changes.
      publication = setTimeout(() => {
        publication = undefined
        if (!abort.signal.aborted) publishHistory()
      }, 125)
    }
  }

  function refresh() {
    if (abort.signal.aborted) return
    deleted.clear()
    rejected.clear()
    limitedSessions = false
    for (const cache of sessions.values()) {
      cache.revision++
      cache.failures = 0
      cache.seq = undefined
      cache.gap = false
      cache.full = cache.discover = true
      enqueue(cache)
    }
  }

  function requestMessage(cache: SessionCache, id: string, terminal?: string) {
    if (cache.dirty.size >= dirtyBudget && !cache.dirty.has(id)) {
      cache.dirty.clear()
      cache.full = true
    }
    const tools = cache.dirty.get(id) ?? new Set<string>()
    if (terminal) tools.add(terminal)
    cache.dirty.set(id, tools)
    cache.tail = true
  }

  function onEvent({ details: event }: { details: OpenCodeEvent }) {
    if (event.type === "server.connected") {
      log("event_stream_connected", sessionID, { cachedSessions: sessions.size })
      return refresh()
    }
    if (!("sessionID" in event.data) || typeof event.data.sessionID !== "string") return
    const id = event.data.sessionID
    if (event.type === "session.created" && event.data.parentID && sessions.has(event.data.parentID)) {
      deleted.delete(id)
      register(id, event.data.parentID, true)
    }
    const cache = sessions.get(id)
    if (!cache) return
    if ("durable" in event && event.durable?.aggregateID === id) {
      const seq = event.durable.seq
      if (cache.seq !== undefined && seq > cache.seq + 1) {
        // Some durable events are private to OpenCode; a gap alone is not proof of a drop.
        log("event_sequence_gap", id, { after: cache.seq, next: seq })
        cache.gap = true
      }
      cache.seq = Math.max(seq, cache.seq ?? seq)
    }
    switch (event.type) {
      case "session.deleted":
        forget(cache, true)
        return schedule()
      case "session.revert.committed":
        rememberUndo(cache, event.data.to, event.created)
        cache.boundary = undefined
        cache.boundaryRevision++
        // Discard terminal events for the discarded suffix.
        cache.dirty.clear()
        cache.revision++
        cache.full = true
        break
      case "session.moved":
        cache.revision++
        cache.full = true
        break
      case "session.revert.staged":
      case "session.revert.cleared":
        cache.boundary = event.type === "session.revert.staged" ? event.data.revert.messageID : undefined
        cache.boundaryRevision++
        if (cache.boundary && !cache.messages?.has(cache.boundary)) cache.tail = true
        break
      case "session.tool.called":
        if (event.data.executed || !(typeof event.data.input.task_id === "string" ||
            typeof event.data.input.sessionID === "string")) return
        requestMessage(cache, event.data.assistantMessageID)
        break
      case "session.tool.progress":
        if (typeof event.data.metadata.sessionID !== "string" || event.data.metadata.status !== "running") return
        requestMessage(cache, event.data.assistantMessageID)
        break
      case "session.tool.success":
      case "session.tool.failed":
        requestMessage(cache, event.data.assistantMessageID, event.data.id)
        break
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        if (cache.gap && Date.now() >= cache.reconcileGapAt) {
          cache.reconcileGapAt = Date.now() + 30_000
          cache.gap = false
          cache.full = cache.discover = true
          log("reconciling_event_gap", id)
        }
        cache.tail = true
        break
      case "session.inbox.delivered":
      case "session.execution.started":
        cache.tail = true
        break
      default:
        return
    }
    enqueue(cache)
  }

  function dispose() {
    abort.abort()
    unsubscribe()
    clearTimeout(publication)
    for (const cache of sessions.values()) clearTimeout(cache.retry)
    sessions.clear()
    pending.clear()
  }

  publish({ status: "loading" })
  register(sessionID, undefined, true)
  unsubscribe = listen(onEvent)
  if (abort.signal.aborted) unsubscribe()
  return { refresh, dispose }
}
