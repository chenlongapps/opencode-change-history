import { aggregateStreams, messageFrames, type HistoryStream } from "./history"
import type { ChildInvocation, ParsedMessage } from "./parser"

export interface CommittedUndo {
  boundaryTime?: number
  committedAt: number
  invocations: ChildInvocation[]
  knownChildren?: ReadonlySet<string>
}

export interface SessionTranscript {
  directory: string
  created: number
  messages: readonly ParsedMessage[]
  children: readonly string[]
  boundary?: string
  committed: readonly CommittedUndo[]
}

const visible = { visible: true }
const hidden = { visible: false }
type Context = { visible: boolean; turn?: number }
type ContextAt = (time: number) => Context
type Frame = ReturnType<typeof messageFrames>[number]
type Anchor = { start: number; context: Context }

/** The transcript's messages remain ordered by server sequence; only lookup anchors use wall time. */
function lastAt<T>(entries: readonly T[], time: number, at: (entry: T) => number): T | undefined {
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (at(entries[mid]) <= time) lo = mid + 1
    else hi = mid
  }
  return entries[lo - 1]
}

export function aggregateTree(root: string, sessions: ReadonlyMap<string, SessionTranscript>) {
  const streams: HistoryStream[] = []
  const visited = new Set<string>()
  const queue: { id: string; context?: ContextAt; cwd?: string; relevant: boolean }[] = [{ id: root, relevant: true }]
  let staged = false
  for (let index = 0; index < queue.length; index++) {
    const { id, context, cwd, relevant } = queue[index]
    const session = sessions.get(id)
    if (!session || visited.has(id)) continue
    visited.add(id)
    const frames = messageFrames(session.messages, session.directory, cwd)
    const boundaryIndex = frames.findIndex(({ message }) => message.id === session.boundary)
    const missingBoundary = session.boundary !== undefined && boundaryIndex < 0
    const stop = missingBoundary ? 0 : boundaryIndex
    staged ||= relevant && session.boundary !== undefined
    if (!relevant) continue
    streams.push({ frames, stop, context })
    if (!session.children.length) continue

    const invocations = new Map<string, { call: ChildInvocation; frame?: Frame; active: boolean }[]>()
    const add = (call: ChildInvocation, active: boolean, frame?: Frame) => {
      if (!call.childID) return
      const list = invocations.get(call.childID) ?? []
      list.push({ call, frame, active })
      invocations.set(call.childID, list)
    }
    for (const { invocations: removed } of session.committed) {
      for (const call of removed) add(call, false)
    }
    for (const [position, frame] of frames.entries()) {
      for (const call of frame.message.childInvocations ?? []) add(call, stop < 0 || position < stop, frame)
    }
    const timed = frames.filter(({ message }) => message.created !== undefined)
      .sort((a, b) => a.message.created! - b.message.created!)
    const boundaryTime = frames[boundaryIndex]?.message.created

    for (const childID of session.children) {
      const child = sessions.get(childID)
      if (!child || visited.has(childID)) continue
      const created = child.created
      const calls = invocations.get(childID) ?? []
      const first = calls.reduce<(typeof calls)[number] | undefined>(
        (earliest, call) => !earliest || call.call.start < earliest.call.start ? call : earliest, undefined,
      )
      const launchFrame = (!first?.call.resumed ? first?.frame : undefined) ??
        lastAt(timed, created, ({ message }) => message.created!)
      const excluded = missingBoundary || (boundaryTime !== undefined && created >= boundaryTime) ||
        session.committed.some(({ boundaryTime, committedAt, knownChildren }) =>
          boundaryTime !== undefined && created >= boundaryTime && created <= committedAt &&
          (knownChildren === undefined || knownChildren.has(childID)))
      // A transcript reference can resolve equal timestamps and legacy sessions whose creation
      // predates the available message projection. Later references affect only later work.
      const atCreation = first && (first.call.start <= created || (first.call.confirmed && !first.call.resumed))
        ? (first.active ? context?.(first.call.start) ?? { ...visible, turn: first.frame?.turn } : hidden)
        : (excluded ? hidden : context?.(created) ?? { ...visible, turn: launchFrame?.turn })
      const anchors: Anchor[] = calls.map(({ call, frame, active }) => ({
        start: call.start,
        context: active ? context?.(call.start) ?? { ...visible, turn: frame?.turn } : hidden,
      })).sort((a, b) => a.start - b.start)
      const childLocation = child.messages.find((message) => message.directory)?.previousDirectory ?? child.directory
      queue.push({
        id: childID,
        relevant: atCreation.visible || anchors.some((anchor) => anchor.context.visible),
        cwd: launchFrame?.location === childLocation ? launchFrame.directory : undefined,
        context: (time) => lastAt(anchors, time, (anchor) => anchor.start)?.context ?? atCreation,
      })
    }
  }
  return aggregateStreams(streams, staged)
}
