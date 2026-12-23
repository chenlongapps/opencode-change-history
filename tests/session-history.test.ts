import { expect, test } from "bun:test"
import type { OpenCodeEvent, SessionCreated, SessionInfo, SessionMessageInfo, SessionToolSuccess } from "@opencode/client"
import { openSessionHistory, type HistoryClient, type HistoryState } from "../src/session-history"
import { recordedShell, workdir } from "./fixtures/shell-267"
import { assistant, completed, edit, time, user } from "./fixtures/messages"

type Ready = Extract<HistoryState, { status: "ready" }>
const ses = "ses_one"
const sessionInfo = (id: string): SessionInfo => ({
  id,
  location: { directory: `/${id}` },
  projectID: "global",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: time, updated: time },
})

function events() {
  const listeners = new Set<(event: { details: OpenCodeEvent }) => void>()
  return {
    listen(handler: (event: { details: OpenCodeEvent }) => void) {
      listeners.add(handler)
      return () => { listeners.delete(handler) }
    },
    emit(details: OpenCodeEvent) {
      for (const handler of listeners) handler({ details })
    },
    get count() { return listeners.size },
  }
}

function model(messages: SessionMessageInfo[], info = sessionInfo(ses)) {
  return treeModel({ [info.id]: { info, messages } })
}

function treeModel(records: Record<string, { info: SessionInfo; messages: SessionMessageInfo[] }>) {
  const calls = {
    pages: 0, messages: [] as string[], sessions: 0, pageSessions: [] as string[],
    discoveries: [] as string[],
  }
  const client: HistoryClient = {
    message: {
      async list({ sessionID, cursor, order, limit }) {
        calls.pages++
        calls.pageSessions.push(sessionID)
        const messages = records[sessionID].messages
        if (cursor) expect(order).toBeUndefined()
        const [direction, anchor] = cursor?.split(":") ?? []
        const at = messages.findIndex((item) => item.id === anchor)
        const size = Math.min(limit ?? 50, 25)
        const data = !cursor
          ? messages.slice(-size).reverse()
          : at < 0
            ? []
            : direction === "next"
              ? messages.slice(Math.max(0, at - size), at).reverse()
              : messages.slice(at + 1, at + 1 + size).reverse()
        return {
          data,
          cursor: data.length ? { previous: `previous:${data[0].id}`, next: `next:${data.at(-1)!.id}` } : {},
        }
      },
    },
    session: {
      async list({ parentID, cursor } = {}) {
        if (cursor) expect(parentID).toBeUndefined()
        const [parent, offset] = cursor?.split(":") ?? [parentID, "0"]
        calls.discoveries.push(parent!)
        const entries = Object.values(records).map(({ info }) => info).filter((info) => info.parentID === parent)
        const end = Number(offset) + 3
        const data = entries.slice(Number(offset), end)
        return { data, cursor: data.length ? { next: `${parent}:${end}` } : {} }
      },
      async get({ sessionID }) {
        calls.sessions++
        if (!records[sessionID]) {
          const error = new Error("Session not found")
          error.name = "SessionNotFoundError"
          throw error
        }
        return records[sessionID].info
      },
      message: {
        async get({ sessionID, messageID }) {
          calls.messages.push(messageID)
          const result = records[sessionID].messages.find((item) => item.id === messageID)
          if (!result) throw new Error("Message not present")
          return result
        },
      },
    },
  }
  return { client, calls }
}

function record(id: string, messages: SessionMessageInfo[] = [], parentID?: string, directory?: string, created = time) {
  const info = sessionInfo(id)
  return {
    info: { ...info, parentID, location: { directory: directory ?? info.location.directory }, time: { created, updated: created } },
    messages,
  }
}

function at<T extends { time: { created: number; ran?: number; completed?: number } }>(item: T, start: number, end?: number): T {
  return { ...item, time: { created: time + start, ...(end === undefined ? {} : { ran: time + start, completed: time + end }) } }
}

function created(id: string, parentID: string, start = 0): SessionCreated {
  return {
    type: "session.created", id: `evt_created_${id}`, created: time + start,
    durable: { aggregateID: id, version: 1, seq: 1 },
    data: { sessionID: id, parentID, projectID: "global", slug: id, version: "2.4.2", location: { directory: `/${id}` } },
  }
}

function undo(sessionID: string, messageID?: string): OpenCodeEvent {
  const data = { sessionID }
  const base = { id: "evt_undo", created: time + 90, durable: { aggregateID: sessionID, seq: 250, version: 1 as const } }
  return messageID ? { ...base, type: "session.revert.staged", data: { ...data, revert: { messageID } } }
    : { ...base, type: "session.revert.cleared", data }
}

function publications() {
  const states: HistoryState[] = []
  let changed = Promise.withResolvers<void>()
  return {
    states,
    publish(state: HistoryState) {
      states.push(state)
      changed.resolve()
      changed = Promise.withResolvers<void>()
    },
    async ready(predicate: (state: Ready) => boolean = () => true): Promise<Ready> {
      for (;;) {
        const last = states.at(-1)
        if (last?.status === "ready" && predicate(last)) return last
        if (last?.status === "error") throw new Error(last.message)
        await changed.promise
      }
    },
    async error(): Promise<Extract<HistoryState, { status: "error" }>> {
      for (;;) {
        const last = states.at(-1)
        if (last?.status === "error") return last
        await changed.promise
      }
    },
  }
}

const success = (messageID: string, id: string, sessionID = ses): SessionToolSuccess => ({
  type: "session.tool.success",
  id: `evt_${id}`,
  created: time + 2,
  durable: { aggregateID: sessionID, seq: 250, version: 2 },
  data: { sessionID, assistantMessageID: messageID, id, content: [{ type: "text", text: "Edited a.ts (1 replacement)" }], executed: false },
})

test("read every page, then fetch only the appended messages and affected assistant on duplicate terminal updates", async () => {
  const transcript = Array.from({ length: 121 }, (_, index) => assistant(`msg_${index}`, edit(`edit_${index}`, "a.ts")))
  const live = assistant("msg_live")
  transcript.push(live)
  const fixture = model(transcript)
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  try {
    const initial = await states.ready()
    expect(initial.history.operations).toBe(121)
    expect(initial.history.files[0].changes[0].messageID).toBe("msg_0")
    expect(initial.history.files[0].changes.at(-1)?.messageID).toBe("msg_120")
    expect(fixture.calls.pages).toBe(6)
    expect(fixture.calls.messages).toEqual([])

    const otherSession = success("msg_live", "added", "ses_other")
    feed.emit(otherSession)
    feed.emit({
      type: "session.tool.progress", id: "evt_progress", created: time,
      data: { sessionID: ses, assistantMessageID: live.id, id: "added", metadata: {} },
    })
    await Promise.resolve()
    expect(fixture.calls.pages).toBe(6)

    transcript[transcript.length - 1] = { ...live, content: [edit("added", "a.ts")] }
    feed.emit(success(live.id, "added"))
    feed.emit(success(live.id, "added"))
    expect((await states.ready((state) => state.history.operations === 122)).history.additions).toBe(122)
    expect(fixture.calls.messages).toEqual([live.id])
    expect(fixture.calls.pages).toBe(7)
    expect(fixture.calls.sessions).toBe(1)

    const next = assistant("msg_next", edit("another", "b.ts"))
    transcript.push(next)
    feed.emit(success(next.id, "another"))
    expect((await states.ready((state) => state.history.operations === 123)).history.files).toHaveLength(2)
    expect(fixture.calls.messages).toEqual([live.id])
    expect(fixture.calls.pages).toBe(9)
  } finally {
    history.dispose()
  }
  expect(feed.count).toBe(0)
})

test("buffer a terminal event while the first page is loading; catch up beyond an initially empty session", async () => {
  const transcript: SessionMessageInfo[] = []
  const fixture = model(transcript)
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(0)
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const list = fixture.client.message.list
    fixture.client.message.list = async (input, options) => {
      const result = await list(input, options)
      entered.resolve()
      await gate.promise
      return result
    }
    history.refresh()
    await entered.promise
    for (let index = 0; index < 30; index++) transcript.push(assistant(`msg_live_${index}`, edit(`call_${index}`)))
    feed.emit(success("msg_live_29", "call_29"))
    gate.resolve()
    expect((await states.ready((state) => state.history.operations === 30)).history.additions).toBe(30)
  } finally {
    history.dispose()
  }
})

test("switching sessions aborts older reads and reopening a history loads it afresh", async () => {
  const transcript = [assistant("msg_first", edit())]
  const first = model(transcript)
  const second = model([], sessionInfo("ses_two"))
  const feed = events()
  const former = publications()
  const next = publications()
  const started = Promise.withResolvers<AbortSignal | undefined>()
  const release = Promise.withResolvers<void>()
  const list = first.client.message.list
  first.client.message.list = async (input, options) => {
    started.resolve(options?.signal)
    await release.promise
    return list(input, options)
  }
  const prior = openSessionHistory(ses, first.client, feed.listen, former.publish)
  const signal = await started.promise
  prior.dispose()
  expect(signal?.aborted).toBe(true)
  const current = openSessionHistory("ses_two", second.client, feed.listen, next.publish)
  release.resolve()
  try {
    expect((await next.ready()).history.files).toEqual([])
    expect(former.states.some((state) => state.status === "ready")).toBe(false)
    expect(feed.count).toBe(1)
  } finally {
    current.dispose()
  }
  const reopened = publications()
  const restored = openSessionHistory(ses, first.client, feed.listen, reopened.publish)
  try {
    expect((await reopened.ready()).history.files[0].path).toBe(`/${ses}/src/main.ts`)
  } finally {
    restored.dispose()
  }
})

test("includes file changes from subagent sessions and hides them under parent undo", async () => {
  const child = "ses_child"
  const task = completed("task", "task", { description: "explore", prompt: "read only" },
    `<task id="${child}" state="completed">\n<task_result>done</task_result>\n</task>`,
    { sessionId: child, truncated: false })
  const transcripts: Record<string, SessionMessageInfo[]> = {
    [ses]: [user("msg_user"), assistant("msg_task", task)],
    [child]: [assistant("msg_child", edit("child_edit", "a.ts"))],
  }
  const { client } = treeModel(Object.fromEntries(Object.entries(transcripts)
    .map(([id, messages]) => [id, { info: sessionInfo(id), messages }])))
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, client, feed.listen, states.publish)
  const base = { created: time, durable: { aggregateID: ses, seq: 250, version: 1 as const } }
  try {
    const ready = await states.ready()
    expect(ready.history.operations).toBe(1)
    expect(ready.history.files[0].path).toBe(`/${child}/a.ts`)
    expect(ready.history.files[0].changes[0].turn).toBe(1)

    feed.emit({ ...base, id: "evt_stage", type: "session.revert.staged", data: { sessionID: ses, revert: { messageID: "msg_task" } } })
    expect((await states.ready((state) => state.history.staged)).history.operations).toBe(0)
    feed.emit({ ...base, id: "evt_clear", type: "session.revert.cleared", data: { sessionID: ses } })
    expect((await states.ready((state) => !state.history.staged)).history.operations).toBe(1)

    transcripts[child].push(assistant("msg_child_2",
      completed("child_edit_2", "write", { path: "a.ts", content: "one\n" }, "Done")))
    const write = success("msg_child_2", "child_edit_2", child)
    feed.emit({ ...write, data: { ...write.data, content: [{ type: "text", text: "Done" }] } })
    const live = await states.ready((state) => state.history.operations === 2)
    expect(live.history.files).toHaveLength(1)
    expect(live.history.files[0].changes.map((change) => change.kind)).toEqual(["modified", "write"])
    expect(live.history.files.every((file) => file.changes.every((change) => change.turn === 1))).toBe(true)
  } finally {
    history.dispose()
  }
})

test("staged undo hides the transcript suffix, redo reveals it, and committed undo reloads native history", async () => {
  const transcript: SessionMessageInfo[] = [
    user("msg_first"), assistant("msg_edited", edit()),
    user("msg_boundary"), assistant("msg_second", edit("second")),
  ]
  const fixture = model(transcript)
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  const base = { created: time, durable: { aggregateID: ses, seq: 250, version: 1 as const } }
  try {
    expect((await states.ready()).history.operations).toBe(2)
    feed.emit({ ...base, id: "evt_stage", type: "session.revert.staged", data: { sessionID: ses, revert: { messageID: "msg_boundary" } } })
    expect((await states.ready((state) => state.history.staged)).history.operations).toBe(1)
    feed.emit({ ...base, id: "evt_clear", type: "session.revert.cleared", data: { sessionID: ses } })
    expect((await states.ready((state) => !state.history.staged)).history.operations).toBe(2)
    expect(fixture.calls.sessions).toBe(1)

    transcript.splice(2)
    feed.emit({ ...base, id: "evt_commit", type: "session.revert.committed", data: { sessionID: ses, to: "msg_boundary" } })
    expect((await states.ready((state) => state.history.operations === 1)).history.staged).toBe(false)
    expect(fixture.calls.sessions).toBe(2)
  } finally {
    history.dispose()
  }
})

test("reconnect reconciles changes that happened while the native event stream was offline", async () => {
  const transcript = [assistant("msg_first", edit())]
  const fixture = model(transcript)
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    transcript.push(assistant("msg_offline", edit("after", "src/offline.ts")))
    feed.emit({ type: "server.connected", id: "evt_connect", data: {} })
    const reloaded = await states.ready((state) => state.history.operations === 2)
    expect(reloaded.history.files[1].path).toBe(`/${ses}/src/offline.ts`)
    expect(fixture.calls.sessions).toBe(2)
  } finally {
    history.dispose()
  }
})

test("incremental write updates rebuild the baseline and survive a full refresh", async () => {
  const create = completed("create", "write", { path: "/work/a.txt", content: "a\nb\n" },
    "Created file successfully: a.txt", { truncated: false })
  const overwrite = completed("overwrite", "write", { path: "/work/a.txt", content: "a\nc\n" },
    "Wrote file successfully: a.txt", { truncated: false })
  const transcript: SessionMessageInfo[] = [assistant("msg_create", create)]
  const fixture = model(transcript)
  const feed = events()
  const states = publications()
  const history = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    transcript.push(assistant("msg_overwrite", overwrite))
    feed.emit(success("msg_overwrite", "overwrite"))
    const incremental = await states.ready((state) => state.history.operations === 2)
    expect(incremental.history.files[0].changes[1]).toMatchObject({
      diffQuality: "full", additions: 2, deletions: 0, countsQuality: "derived",
    })
    feed.emit({ type: "server.connected", id: "evt_connect", data: {} })
    const refreshed = await states.ready((state) => state.history.operations === 2 && fixture.calls.sessions === 2)
    expect(refreshed.history.files[0].changes[1]).toMatchObject({
      diffQuality: "full", additions: 2, deletions: 0, countsQuality: "derived",
    })
  } finally {
    history.dispose()
  }
})

test("discovers ten API children over multiple pages and updates just the child whose tool settled", async () => {
  const records: Record<string, ReturnType<typeof record>> = { [ses]: record(ses, [user("msg_user")]) }
  for (let index = 0; index < 10; index++) {
    const id = `ses_child_${index}`
    records[id] = record(id, [assistant(`msg_${id}`, edit(`call_${index}`, `${index}.ts`))], ses, "/work")
  }
  const { client, calls } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    const initial = await states.ready()
    expect(initial.history.operations).toBe(10)
    expect(initial.history.files).toHaveLength(10)
    expect(calls.discoveries.filter((id) => id === ses)).toHaveLength(5)
    const child = "ses_child_4"
    const message = records[child].messages[0].id
    const pages = calls.pages
    const discoveries = calls.discoveries.length
    records[child].messages[0] = assistant(message, edit("call_4", "4.ts"), edit("call_new", "late.ts"))
    feed.emit(success(message, "call_new", child))
    expect((await states.ready((state) => state.history.operations === 11)).history.additions).toBe(11)
    expect(calls.pageSessions.slice(pages)).toEqual([child])
    expect(calls.messages).toEqual([message])
    expect(calls.discoveries).toHaveLength(discoveries)
  } finally {
    opened.dispose()
  }
})

test("walks deep descendants, deduplicates repeated references, and rejects unrelated targets", async () => {
  const task = (id: string, child: string) =>
    completed(id, "task", { task_id: child }, `<task id="${child}" state="completed">`, { sessionId: child })
  const rootMessages = [
    user("msg_root"),
    assistant("msg_tasks", task("via_a", "ses_depth_0"), task("via_b", "ses_depth_0"),
      task("foreign", "ses_other_child"), completed("bad_input", "task", { task_id: "ses_other" }, "Done")),
    assistant("msg_repeat", task("again", "ses_depth_0")),
  ]
  const records = {
    [ses]: record(ses, rootMessages),
    ses_other: record("ses_other", [assistant("msg_other", edit("other", "unrelated.ts"))]),
    ses_other_child: record("ses_other_child", [assistant("msg_other_child", edit("other_child", "unrelated.ts"))], "ses_other"),
  } as Record<string, ReturnType<typeof record>>
  for (let depth = 0; depth < 8; depth++) {
    const id = `ses_depth_${depth}`
    records[id] = record(id, [assistant(`msg_${depth}`, edit(`call_${depth}`, `${depth}.ts`),
      ...(depth === 7 ? [task("cycle", ses)] : []))], depth === 0 ? ses : `ses_depth_${depth - 1}`)
  }
  const { client, calls } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    const { history } = await states.ready()
    expect(history.operations).toBe(8)
    expect(history.files.at(-1)?.path).toBe("/ses_depth_7/7.ts")
    expect(calls.pageSessions).not.toContain("ses_other")
    expect(calls.pageSessions).not.toContain("ses_other_child")
    expect(calls.pageSessions.filter((id) => id === "ses_depth_0")).toHaveLength(2)
    const pages = calls.pages
    feed.emit(success("msg_other", "other", "ses_other"))
    await Promise.resolve()
    expect(calls.pages).toBe(pages)
  } finally {
    opened.dispose()
  }
})

test("streams a running child before subagent returns, retains successful operations on cancellation, and removes it on deletion", async () => {
  const child = "ses_live"
  const task = {
    ...completed("sub", "subagent", { agent: "general", prompt: "edit" }, ""),
    time: { created: time + 1, ran: time + 1 },
    state: { status: "running" as const, input: { agent: "general" }, metadata: {} },
  }
  const root = record(ses, [user("msg_prompt"), at(assistant("msg_running", task), 1)])
  const records: Record<string, ReturnType<typeof record>> = { [ses]: root }
  const { client, calls } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(0)
    records[child] = record(child, [], ses, "/work", time + 2)
    feed.emit(created(child, ses, 2))
    records[child].messages.push(assistant("msg_child_live", at(edit("good", "live.ts"), 3, 5)))
    feed.emit(success("msg_child_live", "good", child))
    expect((await states.ready((state) => state.history.operations === 1)).history.files[0].path).toBe("/work/live.ts")
    expect(task.state.status).toBe("running")

    const bad = {
      ...edit("bad", "unconfirmed.ts"),
      state: { status: "error" as const, input: {}, error: { type: "cancelled", message: "Cancelled" } },
    }
    records[child].messages.push(assistant("msg_cancelled", bad))
    const seq = { aggregateID: child, seq: 251, version: 2 as const }
    feed.emit({
      type: "session.tool.failed", id: "evt_bad", created: time + 20, durable: seq,
      data: { sessionID: child, assistantMessageID: "msg_cancelled", id: "bad", error: bad.state.error, executed: false },
    })
    feed.emit({
      type: "session.execution.interrupted", id: "evt_stop", created: time + 21,
      durable: { ...seq, seq: 252, version: 1 }, data: { sessionID: child, reason: "user" },
    })
    const previous = states.states.at(-1)
    expect((await states.ready((state) => state !== previous)).history.operations).toBe(1)

    delete records[child]
    feed.emit({
      type: "session.deleted", id: "evt_delete", created: time + 22,
      durable: { ...seq, seq: 253 }, data: { sessionID: child },
    })
    expect((await states.ready((state) => state.history.operations === 0)).history.files).toEqual([])
    const finalTask = completed("sub", "subagent", { agent: "general" }, "Done", { sessionID: child, status: "running" })
    root.messages[1] = assistant("msg_running", finalTask)
    feed.emit(success("msg_running", "sub"))
    const total = calls.pageSessions.filter((id) => id === child).length
    const before = states.states.at(-1)
    expect((await states.ready((state) => state !== before)).history.operations).toBe(0)
    expect(calls.pageSessions.filter((id) => id === child)).toHaveLength(total)
  } finally {
    opened.dispose()
  }
})

test("retries child discovery and a failed later message page without losing healthy sessions or double-counting", async () => {
  const bad = "ses_retry"
  const good = "ses_healthy"
  const { client } = treeModel({
    [ses]: record(ses, [assistant("msg_parent", edit("parent", "parent.ts"))]),
    [good]: record(good, [assistant("msg_good", edit("good", "good.ts"))], ses),
    [bad]: record(bad, Array.from({ length: 60 }, (_, index) => assistant(`msg_${index}`, edit(`edit_${index}`, "long.ts"))), ses),
  })
  const listSessions = client.session.list
  const listMessages = client.message.list
  let failedDiscovery = false
  let failedPage = false
  client.session.list = async (input, options) => {
    if (input?.parentID === ses && !failedDiscovery) {
      failedDiscovery = true
      throw new Error("List temporarily unavailable")
    }
    return listSessions(input, options)
  }
  client.message.list = async (input, options) => {
    if (input.sessionID === bad && input.cursor && !failedPage) {
      failedPage = true
      throw new Error("Transcript page temporarily unavailable")
    }
    return listMessages(input, options)
  }
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    const recovered = await states.ready((state) => state.history.operations === 62)
    expect(failedDiscovery && failedPage).toBe(true)
    const changes = recovered.history.files.find((file) => file.path.endsWith("/long.ts"))!.changes
    expect(changes.map((change) => change.messageID)).toEqual(Array.from({ length: 60 }, (_, index) => `msg_${index}`))
  } finally {
    opened.dispose()
  }
})

test("reconnect reconciles deleted and newly discovered children as well as their persisted undo state", async () => {
  const gone = "ses_gone"
  const added = "ses_new"
  const records: Record<string, ReturnType<typeof record>> = {
    [ses]: record(ses, [assistant("msg_root", edit("root", "root.ts"))]),
    [gone]: record(gone, [assistant("msg_gone", edit("gone", "gone.ts"))], ses),
  }
  const { client } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(2)
    delete records[gone]
    records[added] = record(added, [
      assistant("msg_kept", edit("kept", "kept.ts")),
      user("msg_boundary_new"),
      assistant("msg_hidden", edit("hidden", "hidden.ts")),
    ], ses)
    const info: SessionInfo = records[added].info
    info.revert = { messageID: "msg_boundary_new" }
    feed.emit({ type: "server.connected", id: "evt_connect_tree", data: {} })
    const reloaded = await states.ready((state) => state.history.staged && state.history.operations === 2)
    expect(reloaded.history.files.map((file) => file.path)).toEqual(["/ses_new/kept.ts", "/ses_one/root.ts"])
    feed.emit(undo(added))
    expect((await states.ready((state) => !state.history.staged)).history.operations).toBe(3)
  } finally {
    opened.dispose()
  }
})

test("retries a first lookup that races the new session record instead of reporting deletion", async () => {
  const fixture = model([assistant("msg_one", edit("one", "one.ts"))])
  const get = fixture.client.session.get
  let attempts = 0
  fixture.client.session.get = async (input, options) => {
    if (attempts++ === 0) {
      const error = new Error("Session not found")
      error.name = "SessionNotFoundError"
      throw error
    }
    return get(input, options)
  }
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, fixture.client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    expect(states.states.some((state) => state.status === "error")).toBe(false)
  } finally {
    opened.dispose()
  }
})

test("still reports a session that disappears after it was loaded as deleted", async () => {
  const records: Record<string, ReturnType<typeof record>> = {
    [ses]: record(ses, [assistant("msg_root", edit("root", "root.ts"))]),
  }
  const { client } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    delete records[ses]
    feed.emit({ type: "server.connected", id: "evt_connect_deleted", data: {} })
    expect((await states.error()).message).toBe("This session has been deleted.")
  } finally {
    opened.dispose()
  }
})

test("reconciles a possible event gap in the affected child without reloading siblings", async () => {
  const child = "ses_gap"
  const records = {
    [ses]: record(ses, [assistant("msg_root", edit("root", "root.ts"))]),
    [child]: record(child, [assistant("msg_missed")], ses),
    ses_sibling: record("ses_sibling", [assistant("msg_sibling", edit("sibling", "sibling.ts"))], ses),
  }
  const { client, calls } = treeModel(records)
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(2)
    const pages = calls.pages
    const seq = { aggregateID: child, version: 1 as const }
    feed.emit({
      type: "session.renamed", id: "evt_tag", created: time, durable: { ...seq, seq: 10 },
      data: { sessionID: child, title: "Renamed" },
    })
    records[child].messages[0] = assistant("msg_missed", edit("missed", "missed.ts"))
    feed.emit({
      type: "session.execution.succeeded", id: "evt_finish", created: time + 3, durable: { ...seq, seq: 20 },
      data: { sessionID: child },
    })
    const recovered = await states.ready((state) => state.history.operations === 3)
    expect(recovered.history.files[0].path).toBe("/ses_gap/missed.ts")
    expect(new Set(calls.pageSessions.slice(pages))).toEqual(new Set([child]))
  } finally {
    opened.dispose()
  }
})

test("applies root and child undo independently and keeps earlier work when the root undoes a resume", async () => {
  const child = "ses_resume"
  const launch = (id: string, start: number, resume = false) => at(completed(id, "subagent",
    { agent: "general", ...(resume ? { sessionID: child } : {}) }, "Started", { sessionID: child, status: "running" }),
  start, start + 1)
  const root = record(ses, [
    at(user("msg_root_1"), 1),
    at(assistant("msg_launch", launch("launch", 2)), 2),
    at(user("msg_root_2"), 20),
    at(assistant("msg_resume", launch("resume", 21, true)), 21),
  ], undefined, "/work")
  const resumed = record(child, [
    at(assistant("msg_old", at(edit("old", "old.ts"), 5, 7)), 4),
    at(user("msg_child_boundary"), 23),
    at(assistant("msg_new", at(edit("new", "new.ts"), 25, 28)), 24),
  ], ses, "/work", time + 3)
  const apiOnly = record("ses_api_only", [
    at(assistant("msg_api_only", at(edit("api", "api.ts"), 25, 28)), 24),
  ], ses, "/work", time + 22)
  const { client, calls } = treeModel({ [ses]: root, [child]: resumed, [apiOnly.info.id]: apiOnly })
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    const initial = await states.ready()
    expect(initial.history.operations).toBe(3)
    expect(initial.history.files.find((file) => file.path.endsWith("new.ts"))!.changes[0].turn).toBe(2)
    const pages = calls.pages
    feed.emit(undo(child, "msg_child_boundary"))
    expect((await states.ready((state) => state.history.staged)).history.operations).toBe(2)
    feed.emit(undo(child))
    expect((await states.ready((state) => !state.history.staged)).history.operations).toBe(3)
    feed.emit(undo(ses, "msg_root_2"))
    const staged = await states.ready((state) => state.history.staged)
    expect(staged.history.files.map((file) => file.path)).toEqual(["/work/old.ts"])
    feed.emit(undo(ses))
    expect((await states.ready((state) => !state.history.staged)).history.operations).toBe(3)
    expect(calls.pages).toBe(pages)

    root.messages.splice(2)
    feed.emit({
      type: "session.revert.committed", id: "evt_commit_parent", created: time + 99,
      durable: { aggregateID: ses, version: 1, seq: 251 }, data: { sessionID: ses, to: "msg_root_2" },
    })
    expect((await states.ready((state) => state.history.operations === 1)).history.staged).toBe(false)
    feed.emit({ type: "server.connected", id: "evt_reconnect", data: {} })
    const before = states.states.at(-1)
    expect((await states.ready((state) => state !== before)).history.files.map((file) => file.path)).toEqual(["/work/old.ts"])
  } finally {
    opened.dispose()
  }
})

test("keeps recorded and derived counts for overlapping edits without borrowing a false same-file baseline", async () => {
  const a = "ses_writer"
  const b = "ses_deleter"
  const write = (id: string, path: string, content: string) =>
    completed(id, "write", { path, content }, `Wrote file successfully: ${path}`)
  const remove = completed("remove", "patch", { patchText: "*** Begin Patch\n*** Delete File: race.txt\n*** End Patch" },
    "Success. Updated the following files:\nD race.txt")
  const change = completed("child_edit", "edit", { path: "ordered.txt", oldString: "old", newString: "new" },
    "Edited ordered.txt (1 replacement)")
  const last = completed("parent_edit", "edit", { path: "ordered.txt", oldString: "new", newString: "last" },
    "Edited ordered.txt (1 replacement)")
  const { client } = treeModel({
    [ses]: record(ses, [
      assistant("msg_initial", at(write("seed_order", "ordered.txt", "header\nold\n"), 1, 2), at(write("seed_race", "race.txt", "a\n"), 3, 4)),
      assistant("msg_parent_after", at(last, 60, 61)),
    ], undefined, "/work"),
    [a]: record(a, [assistant("msg_a", at(change, 10, 11), at(write("writer", "race.txt", "b\nc\n"), 20, 50))], ses, "/work"),
    [b]: record(b, [
      assistant("msg_b_remove", at(remove, 25, 35)),
      assistant("msg_b_new", at(edit("native", "race.txt"), 36, 40)),
    ], ses, "/work"),
  })
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    const { history } = await states.ready()
    const ordered = history.files.find((file) => file.path.endsWith("ordered.txt"))!.changes
    expect(ordered.map((change) => change.toolCallID)).toEqual(["seed_order", "child_edit", "parent_edit"])
    expect(ordered[1]).toMatchObject({ diffQuality: "reconstructed", additions: 1, deletions: 1 })
    expect(ordered[2]).toMatchObject({ diffQuality: "reconstructed", additions: 1, deletions: 1 })
    const race = history.files.find((file) => file.path.endsWith("race.txt"))!.changes
    expect(race.filter((change) => change.sessionID === b).map((change) => change.toolCallID)).toEqual(["remove", "native"])
    expect(race.find((change) => change.toolCallID === "remove")).toMatchObject({
      diffQuality: "missing", countsQuality: "unknown", reason: "concurrent_file_activity",
    })
    expect(race.find((change) => change.toolCallID === "native")).toMatchObject({
      diffQuality: "recorded", countsQuality: "recorded", additions: 1, deletions: 1,
    })
    expect(race.find((change) => change.toolCallID === "writer")).toMatchObject({
      diffQuality: "full", countsQuality: "derived", additions: 2, deletions: 0,
    })
  } finally {
    opened.dispose()
  }
})

test("tracks inherited and local cwd independently across a child location move", async () => {
  const child = "ses_cwd"
  const cd = (id: string, path: string) => completed(id, "cd", { path }, `Working directory set to ${path} from the next step.`)
  const launch = at(completed("spawn", "subagent", { agent: "general" }, "Started", { sessionID: child }), 4, 7)
  const { client } = treeModel({
    [ses]: record(ses, [
      at(assistant("msg_parent_cd", at(cd("p_cd", "/work/nested"), 1, 2)), 1),
      at(assistant("msg_launch", launch), 3),
      at(assistant("msg_parent_edit", edit("p_edit", "parent.txt")), 30),
    ], undefined, "/work"),
    [child]: record(child, [
      at(assistant("msg_child_first", edit("c_first", "initial.txt")), 7),
      at(assistant("msg_child_cd", cd("c_cd", "/work/child")), 9),
      at(assistant("msg_child_second", edit("c_edit", "child.txt")), 11),
      {
        id: "msg_switch", type: "location-switched", time: { created: time + 14 }, location: { directory: "/moved" },
        previous: { location: { directory: "/work" } },
      },
      at(assistant("msg_after_move", edit("moved", "moved.txt")), 16),
    ], ses, "/moved", time + 5),
  })
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.files.map((file) => file.path)).toEqual([
      "/moved/moved.txt", "/work/child/child.txt", "/work/nested/initial.txt", "/work/nested/parent.txt",
    ])
  } finally {
    opened.dispose()
  }
})

test("child shell updates match refresh and follow parent undo and redo", async () => {
  const child = "ses_shell"
  const messages: SessionMessageInfo[] = [
    assistant("msg_file", completed("write", "write", { path: "a", content: "hello" }, "Created file successfully: a")),
    assistant("msg_live"),
  ]
  const task = completed("spawn", "subagent", { agent: "general" }, "Started", { sessionID: child })
  const { client } = treeModel({
    [ses]: record(ses, [user("msg_user"), assistant("msg_launch", task)]),
    [child]: record(child, messages, ses),
  })
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    messages[1] = assistant("msg_live", completed("remove", "shell", { command: "rm -f a" }, "", { status: "completed", exit: 0 }))
    feed.emit(success("msg_live", "remove", child))
    const live = await states.ready((state) => state.history.operations === 2)
    expect(live.history.files[0].changes[1]).toMatchObject({
      turn: 1, source: "inferred", kind: "deleted", path: `/${child}/a`,
    })
    opened.refresh()
    const refreshed = await states.ready((state) => state !== live && state.history.operations === 2)
    expect(refreshed.history).toEqual(live.history)
    feed.emit(undo(ses, "msg_launch"))
    expect((await states.ready((state) => state.history.staged)).history.operations).toBe(0)
    feed.emit(undo(ses))
    expect((await states.ready((state) => !state.history.staged)).history).toEqual(live.history)
  } finally {
    opened.dispose()
  }
})

test("2.6.7 listing confirms a pending git move incrementally, on refresh and after redo", async () => {
  const transcript: SessionMessageInfo[] = [
    assistant("msg_write", completed("source", "write", { path: "git-rename.txt", content: "old" },
      "Created file successfully: git-rename.txt")),
    assistant("msg_move", recordedShell.gitMove),
  ]
  const { client } = model(transcript, { ...sessionInfo(ses), location: { directory: workdir } })
  const feed = events()
  const states = publications()
  const opened = openSessionHistory(ses, client, feed.listen, states.publish)
  try {
    expect((await states.ready()).history.operations).toBe(1)
    transcript.push(assistant("msg_ls", recordedShell.listing))
    feed.emit(success("msg_ls", recordedShell.listing.id))
    const live = await states.ready((state) => state.history.operations === 2)
    expect(live.history.files.flatMap((file) => file.changes).find((c) => c.kind === "moved")).toMatchObject({
      path: workdir + "/git-renamed.txt", previousPath: workdir + "/git-rename.txt",
      messageID: "msg_move", source: "inferred", countsQuality: "inferred", additions: 0, deletions: 0,
    })
    opened.refresh()
    expect((await states.ready((state) => state !== live)).history).toEqual(live.history)
    feed.emit(undo(ses, "msg_ls"))
    expect((await states.ready((state) => state.history.staged)).history.operations).toBe(1)
    feed.emit(undo(ses))
    expect((await states.ready((state) => !state.history.staged)).history).toEqual(live.history)
  } finally {
    opened.dispose()
  }
})
