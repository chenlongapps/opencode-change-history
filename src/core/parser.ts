import { prefixedLines, snippet, unifiedCounts, parseHunks } from "./diff"
import { patchOperations } from "./patch-input"
import { reportShell } from "./diagnostics"
import { parseShell, type ShellCandidate } from "./shell"
import { parseFileRead } from "./read"
import type { Change, ChangeKind, FileRead, PatchOperation, ToolInterval } from "./types"

interface Tool {
  readonly type: "tool"
  readonly id: string
  readonly name: string
  readonly executed?: boolean
  readonly time: { readonly created: number; readonly ran?: number; readonly completed?: number }
  readonly state:
    | { readonly status: "streaming" | "running" | "error" }
    | {
        readonly status: "completed"
        readonly input: Readonly<Record<string, unknown>>
        readonly metadata?: Readonly<Record<string, unknown>> | null
        readonly content: readonly { readonly type: string; readonly text?: string }[]
      }
}

export type Message = { readonly time?: { readonly created: number } } & (
  | { readonly type: "assistant"; readonly id: string; readonly content: readonly (Tool | { readonly type: "text" | "reasoning" })[] }
  | {
      readonly type: "location-switched"
      readonly id: string
      readonly location: { readonly directory: string }
      readonly previous?: { readonly location: { readonly directory: string } } | null
    }
  | { readonly type: "user" | "synthetic" | "idle" | "system" | "agent-switched" | "model-switched" | "skill" | "shell" | "compaction"; readonly id: string }
)

type Detail = Omit<Change, "id" | "sessionID" | "messageID" | "toolCallID" | "tool" | "time" | "timeSource"> & {
  shell?: ShellCandidate
  ordinal?: number
}

interface Listing {
  id: string
  sessionID: string
  time: number
  interval: ToolInterval
  workdir?: string
  files: string[]
}

export type ParsedEvent =
  | { readonly type: "listing"; readonly listing: Listing }
  | { readonly type: "change"; readonly change: Change; readonly shell?: ShellCandidate }
  | { readonly type: "read"; readonly read: FileRead }

export interface ChildInvocation {
  toolID: string
  start: number
  childID?: string
  confirmed: boolean
  resumed: boolean
  legacy: boolean
}

export interface ParsedMessage {
  id: string
  type: Message["type"]
  created?: number
  changes: Change[]
  reads: FileRead[]
  events: ParsedEvent[]
  directory?: string
  previousDirectory?: string
  nextCwd?: string | null
  childInvocations?: ChildInvocation[]
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const pathString = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined)

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

function kind(value: unknown, fallback: ChangeKind): ChangeKind {
  switch (value) {
    case "add":
    case "added":
      return "added"
    case "delete":
    case "deleted":
      return "deleted"
    case "update":
    case "modified":
      return "modified"
    case "move":
      return "moved"
    default:
      return fallback
  }
}

function recorded(
  path: string,
  status: ChangeKind,
  rawDiff: unknown,
  metadata: Record<string, unknown>,
  previousPath?: string,
): Detail {
  const diff = typeof rawDiff === "string" && rawDiff !== "" ? rawDiff : undefined
  const hunks = diff === undefined ? undefined : parseHunks(diff)
  const counts = diff === undefined ? undefined : unifiedCounts(diff)
  const headerOnly = diff !== undefined && hunks !== undefined && hunks.length === 0 &&
    /^--- .+\r?\n\+\+\+ .+\r?\n?$/m.test(diff)
  // A header-only patch is a confirmed zero-line textual change (for example a pure move).
  const additions = headerOnly ? 0 : (count(metadata.additions) ?? counts?.additions)
  const deletions = headerOnly ? 0 : (count(metadata.deletions) ?? counts?.deletions)
  const validDiff = hunks !== undefined && hunks.length > 0
  return {
    path,
    previousPath,
    kind: previousPath ? "moved" : status,
    diff,
    diffQuality: validDiff || headerOnly ? "recorded" : "missing",
    additions,
    deletions,
    noChanges: headerOnly || undefined,
    source: "metadata",
    ...(diff !== undefined && !validDiff && !headerOnly
      ? { reason: "native_diff_invalid" as const, reasonDetail: "The recorded Diff has no valid textual hunks." }
      : {}),
  }
}

function fromInput(
  path: string,
  status: ChangeKind,
  fragments: (string | undefined)[],
  previousPath?: string,
  patchOperation?: PatchOperation,
): Detail {
  const present = fragments.filter((diff): diff is string => diff !== undefined)
  return {
    path,
    previousPath,
    kind: status,
    fragments: present.length ? present : undefined,
    diffQuality: present.length ? "partial" : "missing",
    source: "input",
    patchOperation,
  }
}

function formattingUncertain(text: string, metadata: Record<string, unknown>) {
  if (metadata.formatted === true || metadata.format === true || metadata.formatting === true) return true
  return /\b(?:formatted|reformatted|formatting) (?:the )?file\b/i.test(text)
}

function writeFields(name: string, input: Record<string, unknown>, metadata: Record<string, unknown>, text: string) {
  if (name !== "write") return {}
  const submitted = typeof input.content === "string" ? input.content : undefined
  const formatted = formattingUncertain(text, metadata)
  const submittedComplete = submitted !== undefined && metadata.truncated !== true
  const complete = submittedComplete && !formatted
  const reason = submitted === undefined
    ? { reason: "missing_input" as const, reasonDetail: "The write content was not recorded." }
    : metadata.truncated === true
      ? { reason: "truncated_input" as const, reasonDetail: "The write result was marked truncated." }
      : formatted
        ? { reason: "formatting_uncertain" as const, reasonDetail: "The tool reported a format pass after the write." }
        : {}
  return {
    writtenText: submitted,
    submittedComplete,
    writtenComplete: complete,
    ...(formatted ? { formatted: true } : {}),
    ...reason,
  }
}

function replacementsIn(text: string) {
  const match = /\((\d+) replacements?\)/.exec(text)
  return match ? Number(match[1]) : undefined
}

function toolDetails(tool: Tool & { state: Extract<Tool["state"], { status: "completed" }> }): Detail[] {
  const { name, state: { input, content } } = tool
  const metadata = tool.state.metadata ?? {}
  if (metadata.error === true && name !== "execute") return []
  const patch = name === "patch" || name === "apply_patch"
  const builtin = name === "edit" || name === "write" || patch
  const operations = patch ? patchOperations(input.patchText ?? input.patch_text) : []
  const patchInput = (op: (typeof operations)[number]) =>
    fromInput(op.path, op.kind, op.chunks.map((chunk) => snippet(op.path, chunk.lines)), op.previousPath, op)
  const enrich = (entry: Detail, fallback: Detail): Detail =>
    entry.diffQuality === "recorded" || !fallback.fragments
      ? entry
      : { ...entry, fragments: fallback.fragments, diffQuality: "partial" }
  const text = content.find((item) => item.type === "text")?.text ?? ""
  const editInfo = name === "edit" && typeof input.oldString === "string" && typeof input.newString === "string"
    ? {
        oldText: input.oldString,
        newText: input.newString,
        replaceAll: input.replaceAll === true,
        replacements: replacementsIn(text),
      }
    : undefined
  const writeInfo = name === "write" ? writeFields(name, input, metadata, text) : {}

  if (Array.isArray(metadata.files)) {
    const more = metadata.files.some((entry) => object(entry)?.more === true)
    // A folder listing that stopped early cannot describe every operation; the structured
    // patch input still can.
    if (more && operations.length) return operations.map((op, index) => ({ ...patchInput(op), ordinal: index }))
    const aligned = patch && operations.length === metadata.files.length
    const entries = metadata.files.flatMap((raw: unknown, index) => {
      const entry = object(raw)
      const op = aligned ? operations[index] : undefined
      if (!entry || entry.more === true) return op ? [{ ...patchInput(op), ordinal: index }] : []
      const modernPath = pathString(entry.file)
      const modernKind = kind(entry.status, "unknown")
      const legacyPath = patch ? pathString(entry.filePath) : undefined
      const move = legacyPath ? pathString(entry.movePath) : undefined
      const path = move ?? modernPath ?? legacyPath ?? pathString(entry.path) ?? op?.path
      if (!path) {
        return op ? [{ ...patchInput(op), ordinal: index }] : []
      }
      const status = modernKind === "unknown" ? kind(entry.type, op?.kind ?? "unknown") : modernKind
      const previous = move ? legacyPath : modernPath ? op?.previousPath : undefined
      const detail = recorded(path, status, entry.patch ?? (legacyPath ? entry.diff : undefined), entry, previous)
      if (!builtin && name !== "execute" && detail.diffQuality !== "recorded" &&
          detail.additions === undefined && detail.deletions === undefined) return []
      const merged = op ? enrich(detail, patchInput(op)) : detail
      const operation = op
      return [{
        ...merged,
        ...(operation ? { patchOperation: operation } : {}),
        ...(editInfo ? { editInput: editInfo } : {}),
        ...writeInfo,
        ...(op?.kind === "added" ? { kind: "added" as const } : {}),
        ordinal: index,
      }]
    })
    if (entries.length) return entries
    if (operations.length) return operations.map((op, index) => ({ ...patchInput(op), ordinal: index }))
  }

  // `executed: true` describes provider-side execution, not the outcome of a native OpenCode tool.
  if (!builtin || tool.executed === true) return []
  if (patch) {
    if (operations.length) return operations.map((op, index) => ({ ...patchInput(op), ordinal: index }))
    const summary = /^Success\. Updated the following files:\n([\s\S]+)$/.exec(text)
    if (!summary) return []
    const lines = summary[1].split("\n\nLSP errors detected", 1)[0].replace(/\n+$/, "").split("\n")
    const results = lines.map((line) => /^([ADM]) (.+)$/.exec(line))
    if (results.some((line) => !line)) return []
    return results.flatMap((line) => line ? [{
      path: line[2],
      kind: line[1] === "A" ? "added" : line[1] === "D" ? "deleted" : "modified",
      source: "result",
      diffQuality: "missing",
      reason: "missing_input" as const,
      reasonDetail: "Only the patch summary was recorded; the patch input is unavailable.",
    }] : [])
  }

  const file = name === "edit" ? object(metadata.filediff) : undefined
  const write = name === "write" ? /^(Created|Wrote) file successfully: ([\s\S]+)$/.exec(text) : null
  const editedPath = name === "edit" ? /^Edited ([\s\S]+) \(\d+ replacements?\)$/.exec(text)?.[1] : undefined
  const path = pathString(file?.file) ?? pathString(metadata.filepath) ?? editedPath ?? write?.[2] ??
    pathString(input.path) ?? pathString(input.filePath)
  if (!path) return []
  if (name === "edit") {
    const oldText = input.oldString
    const newText = input.newString
    const status = oldText === "" ? "write" : "modified"
    const editInput = typeof oldText === "string" && typeof newText === "string"
      ? { oldText, newText, replaceAll: input.replaceAll === true, replacements: replacementsIn(text) }
      : undefined
    const fallback = editInput && oldText !== newText
      ? fromInput(path, status, [snippet(path, [...prefixedLines(editInput.oldText, "-"), ...prefixedLines(editInput.newText, "+")])])
      : undefined
    if (file || typeof metadata.diff === "string") {
      const detail = recorded(path, kind(file?.status, status), file?.patch || metadata.diff, file ?? {})
      return [{ ...(fallback ? enrich(detail, fallback) : detail), editInput }]
    }
    if (editInput) {
      return [{
        ...fromInput(path, status, []),
        editInput,
        ...(status === "write" ? { reason: "missing_input" as const, reasonDetail: "The edit used an empty old string." } : {}),
      }]
    }
    return editedPath || pathString(metadata.filepath)
      ? [{ path, kind: status, diffQuality: "missing", source: editedPath ? "result" : "metadata",
          reason: "missing_input" as const, reasonDetail: "The edit arguments were not recorded." }]
      : []
  }

  const status = write
    ? write[1] === "Created" ? "added" : "modified"
    : typeof metadata.exists === "boolean" ? metadata.exists ? "modified" : "added" : "write"
  if (typeof metadata.diff === "string") return [{ ...recorded(path, status, metadata.diff, metadata), ...writeInfo }]
  if (typeof input.content !== "string" && !write && !pathString(metadata.filepath)) return []
  // A write's input is the proposed content. It becomes an exact baseline only when the
  // engine can confirm the file did not exist or the previous content is known.
  const lines = status === "added" && typeof input.content === "string" ? prefixedLines(input.content, "+") : []
  const preview = snippet(path, lines)
  return [{
    ...fromInput(path, status, preview ? [preview] : []),
    ...writeInfo,
    source: write ? "result" : "input",
  }]
}

export function parseMessage(sessionID: string, message: Message): ParsedMessage {
  const parsed: ParsedMessage = {
    id: message.id, type: message.type, created: message.time?.created, changes: [], reads: [], events: [],
  }
  if (message.type === "location-switched") {
    parsed.directory = message.location.directory
    parsed.previousDirectory = message.previous?.location.directory
  }
  if (message.type !== "assistant") return parsed

  const tools = new Map(message.content.flatMap((part) => part.type === "tool" ? [[part.id, part]] : []))
  let cwdTime = -Infinity
  for (const tool of tools.values()) {
    const state = tool.state
    if ((tool.name === "task" || tool.name === "subagent") && tool.executed !== true) {
      const raw = tool.state as unknown as {
        readonly input?: Readonly<Record<string, unknown>>
        readonly metadata?: Readonly<Record<string, unknown>> | null
        readonly content?: readonly { readonly type: string; readonly text?: string }[]
      }
      const metadata = object(raw.metadata)
      const text = raw.content?.find((item) => item.type === "text")?.text
      const legacy = tool.name === "task"
      const confirmed = pathString(metadata?.sessionID) ?? pathString(metadata?.sessionId) ??
        (text === undefined ? undefined : legacy
          ? /<task id="([^"]+)"/.exec(text)?.[1]
          : /^The subagent is working in the background \(sessionID: ([^)]+)\)\./.exec(text)?.[1])
      const requested = pathString(raw.input?.[legacy ? "task_id" : "sessionID"])
      parsed.childInvocations ??= []
      parsed.childInvocations.push({
        toolID: tool.id, start: tool.time.ran ?? tool.time.created,
        childID: confirmed ?? (state.status === "error" ? undefined : requested),
        confirmed: confirmed !== undefined, resumed: requested !== undefined, legacy,
      })
    }
    const shellCall = tool.name === "shell" || tool.name === "bash"
      ? { sessionID, messageID: message.id, toolCallID: tool.id } : undefined
    if (state.status !== "completed") {
      if (shellCall) reportShell(shellCall, "tool", state.status === "error" ? "tool_error" : "unfinished")
      continue
    }
    const time = tool.time.completed ?? tool.time.ran ?? tool.time.created
    const interval: ToolInterval = { start: tool.time.ran ?? tool.time.created, end: tool.time.completed }
    if (tool.name === "cd" && tool.executed !== true && time >= cwdTime) {
      const text = state.content.find((part) => part.type === "text")?.text
      const cwd = /^Working directory set to (.+) from the next step\./.exec(text ?? "")?.[1]
      if (cwd || (state.input.path === null && text === "Reset working directory to the session default from the next step.")) {
        parsed.nextCwd = cwd ?? null
        cwdTime = time
      }
    }
    if (tool.name === "read") {
      const read = parseFileRead({ ...tool, state })
      if (read) {
        read.sessionID = sessionID
        read.messageID = message.id
        read.toolCallID = tool.id
        read.time = time
        read.interval = interval
        parsed.reads.push(read)
        parsed.events.push({ type: "read", read })
      }
      continue
    }
    const details = toolDetails({ ...tool, state })
    // Keep candidates out of confirmed changes until replay can check file evidence.
    if (shellCall && (details.length || tool.executed === true)) {
      reportShell(shellCall, "tool", details.length ? "native_changes" : "provider_execution")
    } else if (shellCall) {
      const result = parseShell(state.input, state.metadata ?? {}, state.content)
      if ("reason" in result) {
        reportShell(shellCall, "parse", result.reason)
        continue
      }
      if ("files" in result) {
        parsed.events.push({ type: "listing", listing: {
          id: JSON.stringify([sessionID, message.id, tool.id]), sessionID, time, interval, ...result,
        } })
        continue
      }
      for (const shell of result.candidates) {
        details.push({
          shell, path: shell.path, previousPath: shell.operation === "mv" ? shell.from : undefined,
          source: "inferred", kind: "unknown", diffQuality: "missing", countsQuality: "unknown",
        })
      }
    }
    details.forEach(({ ordinal, shell, ...detail }, index) => {
      const change: Change = {
        ...detail,
        // Ordinal within the tool result distinguishes multiple operations on one path.
        id: JSON.stringify([sessionID, message.id, tool.id, ordinal ?? index, detail.path]),
        sessionID,
        messageID: message.id,
        toolCallID: tool.id,
        tool: tool.name,
        time,
        timeSource: tool.time.completed !== undefined ? "completion" : "start",
        interval,
      }
      if (!shell) parsed.changes.push(change)
      parsed.events.push({ type: "change", change, ...(shell ? { shell } : {}) })
    })
  }
  return parsed
}
