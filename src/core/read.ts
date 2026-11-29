import type { FileRead } from "./types"

interface ReadTool {
  readonly id: string
  readonly name: string
  readonly time: { readonly created: number; readonly completed?: number; readonly ran?: number }
  readonly state: {
    readonly status: string
    readonly input?: Readonly<Record<string, unknown>>
    readonly metadata?: Readonly<Record<string, unknown>> | null
    readonly content?: readonly { readonly type: string; readonly text?: string }[]
  }
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

const pathString = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined)

function bodyLines(text: string) {
  const normalized = text.replaceAll("\r\n", "\n")
  const eol: "\n" | "\r\n" = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = normalized.split("\n")
  // Read results terminate with a newline. A lone empty item is not a file line.
  if (lines.at(-1) === "") lines.pop()
  return { lines: lines.map((line) => line.endsWith("\r") ? line.slice(0, -1) : line), eol }
}

function fromDisplay(tool: ReadTool, display: Record<string, unknown>, metadata: Record<string, unknown>, input: Record<string, unknown>, time: number): FileRead | undefined {
  if (display.type !== "file") return undefined
  const path = pathString(display.path) ?? pathString(input.filePath) ?? pathString(input.path)
  const text = typeof display.text === "string" ? display.text : undefined
  const lineStart = integer(display.lineStart)
  const lineEnd = integer(display.lineEnd)
  const totalLines = integer(display.totalLines)
  if (!path || text === undefined || lineStart === undefined || lineEnd === undefined || totalLines === undefined) {
    return undefined
  }
  if (lineStart === 0 || lineEnd < lineStart - 1 || totalLines < lineEnd) {
    return {
      id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
      path, state: "segment", text: "", startLine: lineStart, endLine: lineEnd, totalLines,
      eol: "\n", source: "read", reason: "invalid_read", reasonDetail: "Read metadata has inconsistent line ranges.",
    }
  }
  const expected = lineEnd >= lineStart ? lineEnd - lineStart + 1 : 0
  const parsed = bodyLines(text)
  const actual = text === "" ? 0 : parsed.lines.length
  if (actual !== expected) {
    return {
      id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
      path, state: "segment", text: "", startLine: lineStart, endLine: lineEnd, totalLines,
      eol: parsed.eol, source: "read", reason: "invalid_read",
      reasonDetail: `Read display text has ${actual} lines, metadata says ${expected}.`,
    }
  }
  const textOut = parsed.lines.join("\n")
  const truncated = metadata.truncated === true || display.truncated === true
  const state = truncated
    ? lineStart === 1 ? "prefix" : "segment"
    : lineStart === 1 && lineEnd === totalLines ? "complete" : lineStart === 1 ? "prefix" : "segment"
  return {
    id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
    path, state, text: textOut, startLine: lineStart, endLine: lineEnd, totalLines, eol: parsed.eol,
    source: "read",
    ...(truncated && lineStart === 1
      ? { reason: "truncated_read" as const, reasonDetail: "Read stopped before the end of the file." }
      : {}),
  }
}

function fromNumbered(tool: ReadTool, text: string, metadata: Record<string, unknown>, input: Record<string, unknown>, time: number): FileRead | undefined {
  if (metadata.truncated === true) {
    // Still parse the range for diagnostics, but never use it as a complete baseline.
  }
  const header = /^Read (?:file )?(.+), lines (\d+)-(\d+)\n/.exec(text)
  if (!header) return undefined
  const startLine = Number(header[2])
  const endLine = Number(header[3])
  if (!(startLine >= 1) || endLine < startLine) return undefined
  const path = pathString(input.path) ?? header[1]
  if (!path) return undefined
  const expected = endLine - startLine + 1
  const body = text.slice(header[0].length)
  const raw = body.split("\n")
  if (raw.at(-1) === "") raw.pop()
  if (raw.length !== expected) {
    return {
      id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
      path, state: "segment", text: "", startLine, endLine, eol: "\n", source: "read",
      reason: "invalid_read", reasonDetail: `Read text has ${raw.length} lines, header says ${expected}.`,
    }
  }
  const lines: string[] = []
  let eol: "\n" | "\r\n" = "\n"
  for (let index = 0; index < raw.length; index++) {
    const match = /^(\d+): ?(.*)$/.exec(raw[index])
    if (!match || Number(match[1]) !== startLine + index) {
      return {
        id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
        path, state: "segment", text: "", startLine, endLine, eol: "\n", source: "read",
        reason: "invalid_read", reasonDetail: "Read text does not use consecutive line numbers.",
      }
    }
    let line = match[2]
    if (line.endsWith("\r")) {
      line = line.slice(0, -1)
      eol = "\r\n"
    }
    lines.push(line)
  }
  const offset = integer(input.offset)
  const limit = integer(input.limit)
  const truncated = metadata.truncated === true
  const reachedEnd = !truncated && (limit === undefined
    ? offset === undefined || offset === 1
    : expected < limit)
  const state = reachedEnd
    ? startLine === 1 ? "complete" : "segment"
    : startLine === 1 ? "prefix" : "segment"
  return {
    id: tool.id, sessionID: "", messageID: "", toolCallID: tool.id, tool: tool.name, time,
    path, state, text: lines.join("\n"), startLine, endLine, eol, source: "read",
    ...(state !== "complete"
      ? { reason: truncated ? "truncated_read" as const : "partial_read" as const,
          reasonDetail: truncated
            ? "Read output was truncated by the tool."
            : `Read covered lines ${startLine}-${endLine} only.` }
      : {}),
  }
}

/** Parse a completed Read result into a baseline observation, or ignore non-file reads. */
export function parseFileRead(tool: ReadTool): FileRead | undefined {
  if (tool.name !== "read" || tool.state.status !== "completed") return undefined
  const metadata = tool.state.metadata ?? {}
  if (metadata.error === true) return undefined
  const input = tool.state.input ?? {}
  const time = tool.time.completed ?? tool.time.ran ?? tool.time.created
  const display = object(metadata.display)
  if (display) {
    const legacy = fromDisplay(tool, display, metadata, input, time)
    if (legacy) return legacy
  }
  const text = tool.state.content?.find((item) => item.type === "text")?.text
  if (typeof text !== "string" || !text.startsWith("Read ")) return undefined
  return fromNumbered(tool, text, metadata, input, time)
}