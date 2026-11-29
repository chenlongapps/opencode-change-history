import { prefixedLines, snippet, unifiedCounts } from "./diff"
import { patchOperations } from "./patch-input"
import type { Change, ChangeKind, PatchOperation } from "./types"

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

export type Message =
  | { readonly type: "assistant"; readonly id: string; readonly content: readonly (Tool | { readonly type: "text" | "reasoning" })[] }
  | {
      readonly type: "location-switched"
      readonly id: string
      readonly location: { readonly directory: string }
      readonly previous?: { readonly location: { readonly directory: string } } | null
    }
  | { readonly type: "user" | "synthetic" | "idle" | "system" | "agent-switched" | "model-switched" | "skill" | "shell" | "compaction"; readonly id: string }

type Detail = Omit<Change, "id" | "sessionID" | "messageID" | "toolCallID" | "tool" | "time" | "timeSource"> & {
  ordinal?: number
}

export interface ParsedMessage {
  id: string
  type: Message["type"]
  changes: Change[]
  directory?: string
  previousDirectory?: string
  nextCwd?: string | null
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
  const counts = diff === undefined ? undefined : unifiedCounts(diff)
  const additions = count(metadata.additions) ?? counts?.additions
  const deletions = count(metadata.deletions) ?? counts?.deletions
  const headerOnly = diff && additions === 0 && deletions === 0 && /^--- .+\r?\n\+\+\+ .+\r?\n?$/m.test(diff) && !diff.includes("\n@@")
  return {
    path,
    previousPath,
    kind: previousPath ? "moved" : status,
    diff,
    // OpenCode also emits header-only patches for zero textual changes (e.g. a pure move).
    diffQuality: counts || headerOnly ? "recorded" : "missing",
    additions,
    deletions,
    noChanges: headerOnly || undefined,
    source: "metadata",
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
  const complete = typeof input.content === "string" && metadata.truncated !== true &&
    !formattingUncertain(text, metadata)
  return {
    writtenText: complete ? input.content as string : undefined,
    writtenComplete: complete,
  }
}

function toolDetails(tool: Tool & { state: Extract<Tool["state"], { status: "completed" }> }): Detail[] {
  const { name, state: { input, content } } = tool
  const metadata = tool.state.metadata ?? {}
  if (metadata.error === true && name !== "execute") return []
  const patch = name === "patch" || name === "apply_patch"
  const builtin = name === "edit" || name === "write" || patch
  const operations = patch ? patchOperations(input.patchText ?? input.patch_text) : []
  const patchInput = (op: (typeof operations)[number]) =>
    fromInput(op.path, op.kind, op.chunks.map((lines) => snippet(op.path, lines)), op.previousPath,
      metadata.truncated === true ? undefined : op)
  const enrich = (entry: Detail, fallback: Detail): Detail =>
    entry.diffQuality === "recorded" || !fallback.fragments
      ? entry
      : { ...entry, fragments: fallback.fragments, diffQuality: "partial" }

  if (Array.isArray(metadata.files)) {
    // In the built-in V2 patch the result array is in input operation order.
    const aligned = patch && operations.length === metadata.files.length
    const entries = metadata.files.flatMap((raw: unknown, index) => {
      const entry = object(raw)
      const op = aligned ? operations[index] : undefined
      if (!entry || entry.more === true) return op ? [{ ...patchInput(op), ordinal: index }] : []
      const modernPath = pathString(entry.file)
      const modernKind = kind(entry.status, "unknown")
      const legacyPath = patch ? pathString(entry.filePath) : undefined
      const move = legacyPath ? pathString(entry.movePath) : undefined
      const path = move ?? modernPath ?? legacyPath
      if (!path || (!builtin && (!modernPath || modernKind === "unknown"))) {
        return op ? [{ ...patchInput(op), ordinal: index }] : []
      }
      const status = modernKind === "unknown" ? kind(entry.type, op?.kind ?? "unknown") : modernKind
      const previous = move ? legacyPath : modernPath ? op?.previousPath : undefined
      const detail = recorded(path, status, entry.patch ?? (legacyPath ? entry.diff : undefined), entry, previous)
      if (!builtin && name !== "execute" && detail.diffQuality !== "recorded" &&
          detail.additions === undefined && detail.deletions === undefined) return []
      const merged = op ? enrich(detail, patchInput(op)) : detail
      const stateOperation = metadata.truncated === true ? undefined : op
      return [{ ...merged, ...(stateOperation ? { patchOperation: stateOperation } : {}), ordinal: index }]
    })
    if (entries.length) {
      // V2 passes a file's final formatted text to each earlier write to the same destination.
      // Its earlier hunks can include changes from a later operation, so don't sum their counts.
      if (patch && metadata.files.every((entry) => typeof object(entry)?.file === "string")) {
        const final = new Map<string, ChangeKind>()
        for (const entry of entries.toReversed()) {
          const later = final.get(entry.path)
          if (later && later !== "deleted" && entry.kind !== "deleted") {
            entry.additions = undefined
            entry.deletions = undefined
            entry.stateUncertain = true
            entry.note = "OpenCode’s recorded Diff may include a later operation on this path. Line counts are unavailable."
          }
          if (!later) final.set(entry.path, entry.kind)
        }
      }
      return entries
    }
  }

  // `executed: true` describes provider-side execution, not the outcome of a native OpenCode tool.
  if (!builtin || tool.executed === true) return []
  const text = content.find((item) => item.type === "text")?.text ?? ""
  if (patch) {
    if (operations.length) return operations.map(patchInput)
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
      ? { oldText, newText, replaceAll: input.replaceAll === true }
      : undefined
    const fallback = editInput && oldText !== newText
      ? fromInput(path, status, [snippet(path, [...prefixedLines(editInput.oldText, "-"), ...prefixedLines(editInput.newText, "+")])])
      : undefined
    if (file || typeof metadata.diff === "string") {
      const detail = recorded(path, kind(file?.status, status), file?.patch || metadata.diff, file ?? {})
      return [{ ...(fallback ? enrich(detail, fallback) : detail), editInput }]
    }
    if (fallback) return [{ ...fallback, editInput }]
    return editedPath || pathString(metadata.filepath)
      ? [{ path, kind: status, diffQuality: "missing", source: editedPath ? "result" : "metadata", editInput }]
      : []
  }

  const status = write
    ? write[1] === "Created" ? "added" : "modified"
    : typeof metadata.exists === "boolean" ? metadata.exists ? "modified" : "added" : "write"
  const writeInfo = writeFields(name, input, metadata, text)
  if (typeof metadata.diff === "string") return [{ ...recorded(path, status, metadata.diff, metadata), ...writeInfo }]
  if (typeof input.content !== "string" && !write && !pathString(metadata.filepath)) return []
  // A write's input is the proposed content; formatting may have changed it before completion.
  // For a confirmed creation it is still the only available volume estimate, so keep it out of
  // `additions` and expose it as an explicitly approximate count.
  const lines = status === "added" && typeof input.content === "string" ? prefixedLines(input.content, "+") : []
  const preview = snippet(path, lines)
  const estimatedAdditions = status === "added" && lines.length > 0 && writeInfo.writtenComplete !== false &&
    metadata.truncated !== true
    ? lines.length
    : undefined
  return [{
    ...fromInput(path, status, preview ? [preview] : []),
    ...writeInfo,
    source: write ? "result" : "input",
    deletions: status === "added" ? 0 : undefined,
    estimatedAdditions,
  }]
}

export function parseMessage(sessionID: string, message: Message): ParsedMessage {
  const parsed: ParsedMessage = { id: message.id, type: message.type, changes: [] }
  if (message.type === "location-switched") {
    parsed.directory = message.location.directory
    parsed.previousDirectory = message.previous?.location.directory
  }
  if (message.type !== "assistant") return parsed

  const tools = new Map(message.content.flatMap((part) => part.type === "tool" ? [[part.id, part]] : []))
  let cwdTime = -Infinity
  for (const tool of tools.values()) {
    const state = tool.state
    if (state.status !== "completed") continue
    const time = tool.time.completed ?? tool.time.ran ?? tool.time.created
    if (tool.name === "cd" && tool.executed !== true && time >= cwdTime) {
      const text = state.content.find((part) => part.type === "text")?.text
      const cwd = /^Working directory set to (.+) from the next step\./.exec(text ?? "")?.[1]
      if (cwd || (state.input.path === null && text === "Reset working directory to the session default from the next step.")) {
        parsed.nextCwd = cwd ?? null
        cwdTime = time
      }
    }
    const details = toolDetails({ ...tool, state })
    details.forEach(({ ordinal, ...detail }, index) => parsed.changes.push({
      ...detail,
      // Ordinal within the tool result distinguishes multiple operations on one path.
      id: JSON.stringify([sessionID, message.id, tool.id, ordinal ?? index, detail.path]),
      sessionID,
      messageID: message.id,
      toolCallID: tool.id,
      tool: tool.name,
      time,
      timeSource: tool.time.completed !== undefined ? "completion" : "start",
    }))
  }
  return parsed
}
