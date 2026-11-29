import { expect, test } from "bun:test"
import type { OpenCodeEvent, SessionInfo, SessionMessageInfo, SessionToolSuccess } from "@opencode/client"
import { openSessionHistory, type HistoryClient, type HistoryState } from "../src/session-history"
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
  const calls = { pages: 0, messages: [] as string[], sessions: 0 }
  const client: HistoryClient = {
    message: {
      async list({ cursor, order, limit }) {
        calls.pages++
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
      async get() {
        calls.sessions++
        return info
      },
      message: {
        async get({ messageID }) {
          calls.messages.push(messageID)
          const result = messages.find((item) => item.id === messageID)
          if (!result) throw new Error("Message not present")
          return result
        },
      },
    },
  }
  return { client, calls }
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
  const calls = { sessions: 0 }
  const client: HistoryClient = {
    message: {
      async list({ sessionID, cursor, limit, order }) {
        const messages = transcripts[sessionID] ?? []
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
      async get({ sessionID }) {
        calls.sessions++
        return sessionInfo(sessionID)
      },
      message: {
        async get({ messageID }) {
          const found = transcripts[ses].find((item) => item.id === messageID)
          if (!found) throw new Error("Message not present")
          return found
        },
      },
    },
  }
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

    transcripts[child].push(assistant("msg_child_2", edit("child_edit_2", "b.ts")))
    feed.emit(success("msg_child_2", "child_edit_2", child))
    const live = await states.ready((state) => state.history.operations === 2)
    expect(live.history.files.map((file) => file.path)).toContain(`/${child}/b.ts`)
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
