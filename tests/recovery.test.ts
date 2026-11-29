import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { applyEdit } from "../src/core/content"
import { reportDiagnostics } from "../src/core/diagnostics"
import { lineCount, unifiedCounts } from "../src/core/diff"
import { aggregate } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import { filePath } from "../src/core/paths"
import { reconstructEvents, type ReconstructEvent } from "../src/core/reconstruct"
import { assistant, completed, user } from "./fixtures/messages"
import {
  readWriteDirectory, readWriteMessages, v2PartialReadDirectory, v2PartialReadMessages,
  v2ReadEditWriteDirectory, v2ReadEditWriteMessages, v2ReadPatchDirectory, v2ReadPatchMessages,
} from "./fixtures/real-sessions"

const history = (messages: SessionMessageInfo[], directory = "/work") =>
  aggregate(messages.map((message) => parseMessage("ses_one", message)), directory)

/** Every reconstructed Diff must agree with its exact line counts. */
function expectDiffCounts(result: ReturnType<typeof history>) {
  for (const file of result.files) {
    for (const change of file.changes) {
      if ((change.diffQuality !== "reconstructed" && change.diffQuality !== "full") || !change.diff) continue
      if (change.additions === undefined || change.deletions === undefined) continue
      expect(unifiedCounts(change.diff)).toEqual({
        additions: change.additions,
        deletions: change.deletions,
      })
    }
  }
}

const write = (id: string, path: string, content: string, result = "Wrote", metadata: Record<string, unknown> = {}) =>
  completed(id, "write", { path, content }, `${result} file successfully: ${path}`, { truncated: false, ...metadata })

const create = (id: string, path: string, content: string) => write(id, path, content, "Created")

function legacyRead(id: string, path: string, text: string, options: {
  lineStart?: number
  lineEnd?: number
  totalLines?: number
  truncated?: boolean
  outputTruncated?: boolean
} = {}) {
  const lines = text === "" ? [] : text.split("\n")
  const lineStart = options.lineStart ?? 1
  const lineEnd = options.lineEnd ?? (lines.length ? lineStart + lines.length - 1 : 0)
  return completed(id, "read", { filePath: path }, "", {
    display: {
      type: "file", path, text, lineStart, lineEnd,
      totalLines: options.totalLines ?? lineEnd, truncated: options.truncated ?? false,
    },
    truncated: options.outputTruncated ?? false,
  })
}

function numberedRead(id: string, path: string, text: string, options: {
  offset?: number
  limit?: number
  truncated?: boolean
} = {}) {
  const lines = text === "" ? [] : text.split("\n")
  const start = (options.offset ?? 0) + 1
  const end = start + lines.length - 1
  const header = `Read file ${path}, lines ${start}-${end}\n`
  const body = lines.map((line, index) => `${start + index}: ${line}`).join("\n")
  return completed(id, "read", {
    path,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.offset === undefined ? {} : { offset: options.offset }),
  }, header + body, { truncated: options.truncated ?? false })
}

test("an overwrite counts its complete submitted content", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha\nbeta\ngamma")),
    assistant("msg_write", write("write", "a.txt", "alpha\nBETA\ngamma\ndelta\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  expect(result).toMatchObject({
    operations: 1, additions: 4, deletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0,
    incomplete: 0, unknownAdditions: 0, unknownDeletions: 0,
  })
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 4, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
})

test("a V2 numbered Read seeds the baseline for a later overwrite after an edit", () => {
  const messages = [
    assistant("msg_read", numberedRead("read", "a.txt", "alpha\nbeta\ngamma")),
    assistant("msg_edit", completed("edit", "edit", { path: "a.txt", oldString: "beta", newString: "BETA" },
      "Edited a.txt (1 replacement)")),
    assistant("msg_write", write("write", "a.txt", "alpha\nBETA\ngamma\ndelta\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  const changes = result.files[0].changes
  expect(changes[0]).toMatchObject({ additions: 1, deletions: 1, countsQuality: "derived" })
  expect(changes[1]).toMatchObject({
    additions: 4, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(result).toMatchObject({ additions: 5, deletions: 1, incomplete: 0 })
})

test("a limit-sized Read does not affect write volume", () => {
  const messages = [
    assistant("msg_read", numberedRead("read", "a.txt", "alpha\nbeta\ngamma", { limit: 3 })),
    assistant("msg_write", write("write", "a.txt", "alpha\nbeta\ngamma\ndelta\n", "Wrote", { exists: true })),
    assistant("msg_write2", write("write2", "a.txt", "alpha\nbeta\ngamma\ndelta\nepsilon\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  const changes = result.files[0].changes
  expect(changes[0]).toMatchObject({ additions: 4, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(changes[1]).toMatchObject({ additions: 5, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(result.incomplete).toBe(0)
})

test("a truncated Read does not affect write volume", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha\nbeta", { totalLines: 10, truncated: true })),
    assistant("msg_write", write("write", "a.txt", "alpha\nbeta\ngamma\n", "Wrote", { exists: true })),
    assistant("msg_write2", write("write2", "a.txt", "alpha\nbeta\ngamma\ndelta\n", "Wrote", { exists: true })),
  ]
  const changes = history(messages).files[0].changes
  expect(changes[0]).toMatchObject({ additions: 3, deletions: 0, diffQuality: "full" })
  expect(changes[1]).toMatchObject({ additions: 4, deletions: 0, diffQuality: "full" })
})

test("a later verified Read reconstructs an earlier ambiguous replace-all edit backwards", () => {
  const messages = [
    assistant("msg_edit", completed("edit", "edit",
      { filePath: "a.txt", oldString: "a", newString: "b", replaceAll: true },
      "Edit applied successfully.")),
    assistant("msg_read", legacyRead("read", "a.txt", "b\nb")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 2, deletions: 2, countsQuality: "reconstructed", diffQuality: "reconstructed",
  })
  expect(result).toMatchObject({ additions: 0, deletions: 0, reconstructedAdditions: 2, reconstructedDeletions: 2 })
})

test("a later Read does not change the submitted write volume", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha\nbeta")),
    assistant("msg_write", write("write", "a.txt", "one\ntwo", "Wrote", { exists: true })),
    assistant("msg_read2", legacyRead("read2", "a.txt", "external\ncontent\nchanged")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(result).toMatchObject({ additions: 2, deletions: 0, incomplete: 0 })
  expect(result.diagnostics?.conflicts ?? 0).toBe(0)
})

test("a conflicting Read does not rewrite operation volume", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha\nbeta")),
    assistant("msg_write", write("write", "a.txt", "alpha\nBETA", "Wrote", { exists: true })),
    assistant("msg_edit", completed("edit", "edit", { path: "a.txt", oldString: "BETA", newString: "GAMMA" },
      "Edited a.txt (1 replacement)",
      { files: [{ file: "a.txt", status: "modified", patch: "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n+BETA\n", additions: 1, deletions: 1 }] })),
    assistant("msg_read2", legacyRead("read2", "a.txt", "external\ncontent\nchanged")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(result.files[0].changes[1]).toMatchObject({ additions: 1, deletions: 1, countsQuality: "recorded" })
  expect(result).toMatchObject({ additions: 3, deletions: 1, incomplete: 0 })
  expect(result.diagnostics?.conflicts).toBe(1)
})

test("a matching later Read verifies a reconstructed overwrite", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha\nbeta")),
    assistant("msg_write", write("write", "a.txt", "one\ntwo", "Wrote", { exists: true })),
    assistant("msg_read2", legacyRead("read2", "a.txt", "one\ntwo")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({ additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(result.incomplete).toBe(0)
  expect(result.diagnostics?.conflicts ?? 0).toBe(0)
})

test("empty files, CRLF and trailing newlines keep exact counts and round-trip", () => {
  const messages = [
    assistant("msg_empty", create("empty", "a.txt", "")),
    assistant("msg_crlf", write("crlf", "a.txt", "a\r\nb\r\n", "Wrote", { exists: true })),
    assistant("msg_clear", write("clear", "a.txt", "", "Wrote", { exists: true })),
    assistant("msg_plain", create("plain", "b.txt", "a")),
    assistant("msg_newline", write("newline", "b.txt", "a\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  const a = result.files.find((file) => file.path === "/work/a.txt")!
  const b = result.files.find((file) => file.path === "/work/b.txt")!
  expect(a.changes[0]).toMatchObject({ additions: 0, deletions: 0, countsQuality: "derived" })
  expect(a.changes[1]).toMatchObject({ additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(a.changes[2]).toMatchObject({ additions: 0, deletions: 0, countsQuality: "derived", diffQuality: "full", noChanges: true })
  expect(a.changes[2].diff).toBeUndefined()
  expect(b.changes[0]).toMatchObject({ additions: 1, deletions: 0 })
  expect(b.changes[1]).toMatchObject({ additions: 1, deletions: 0, diffQuality: "full" })
  expect(result.incomplete).toBe(0)
})

test("a write's submitted content defines its volume even when a Read cannot confirm the newline", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "alpha")),
    assistant("msg_write", write("write", "a.txt", "alpha\n", "Wrote", { exists: true })),
  ]
  const change = history(messages).files[0].changes[0]
  expect(change).toMatchObject({ additions: 1, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(change.incomplete).toBe(false)
})

test("large whole-file rewrites use the exact fast path instead of an edit-distance cap", () => {
  const before = Array.from({ length: 3000 }, (_, index) => `old line ${index}`).join("\n")
  const after = Array.from({ length: 3000 }, (_, index) => `new line ${index}`).join("\n")
  const result = history([
    assistant("msg_create", create("create", "big.txt", before)),
    assistant("msg_write", write("write", "big.txt", after, "Wrote", { exists: true })),
  ])
  const rewrite = result.files[0].changes[1]
  expect(rewrite).toMatchObject({
    additions: 3000, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(rewrite.estimatedAdditions).toBeUndefined()
  expect(result).toMatchObject({ additions: 6000, deletions: 0, incomplete: 0 })
  expectDiffCounts(result)
})

test("a resource-limited coarse edit Diff is marked estimated, never exact", () => {
  const first = Array.from({ length: 600 }, (_, index) => `line ${index}`)
  const swapped = [...first.slice(300), ...first.slice(0, 300)]
  const messages = [
    assistant("msg_edit", completed("edit", "edit",
      { path: "a.txt", oldString: first.join("\n"), newString: swapped.join("\n") },
      "Edited a.txt (1 replacement)")),
  ]
  const parsed = messages.map((message) => parseMessage("ses_one", message))
  const events = parsed.flatMap((message, messageIndex) =>
    message.events.map((event, eventIndex) => ({
      order: messageIndex * 100 + eventIndex,
      type: event.type,
      ...(event.type === "change" ? { change: event.change } : { read: event.read }),
    })) as ReconstructEvent[])
  const output = reconstructEvents(events, { diffBudget: 10 })
  const edit = output.changes[0]
  expect(edit).toMatchObject({ countsQuality: "estimated", reason: "diff_budget_exceeded" })
  expect(edit.additions).toBeUndefined()
  expect(edit.estimatedAdditions).toBe(600)
  expect(edit.estimatedDeletions).toBe(600)

  const aggregated = aggregate(parsed, "/work", undefined, { diffBudget: 10 })
  expect(aggregated.files[0].changes[0]).toMatchObject({
    countsQuality: "estimated", estimatedAdditions: 600, estimatedDeletions: 600, incomplete: false,
  })
  expect(aggregated).toMatchObject({
    additions: 0, estimatedAdditions: 600, estimatedDeletions: 600, incomplete: 0,
  })
})

test("repeated updates in one patch are replayed in order without double counting", () => {
  const patchText = [
    "*** Begin Patch",
    "*** Update File: a.txt", "@@", "-a", "+A",
    "*** Update File: a.txt", "@@", "-b", "+B",
    "*** End Patch",
  ].join("\n")
  const messages = [
    assistant("msg_create", create("create", "a.txt", "a\nb\n")),
    assistant("msg_patch", completed("patch", "patch", { patchText },
      "Success. Updated the following files:\nM a.txt\nM a.txt")),
    assistant("msg_write", write("write", "a.txt", "A\nB\nc\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  const changes = result.files[0].changes
  expect(changes[1]).toMatchObject({ additions: 1, deletions: 1, countsQuality: "derived" })
  expect(changes[2]).toMatchObject({ additions: 1, deletions: 1, countsQuality: "derived" })
  expect(changes[3]).toMatchObject({ additions: 3, deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(result).toMatchObject({ additions: 7, deletions: 2, reconstructedAdditions: 0, incomplete: 0 })
})

test("development diagnostics expose reason codes without file contents", () => {
  const secret = "TOP SECRET FILE CONTENT"
  const result = history([
    assistant("msg_write", completed("write", "write", { path: "secret.txt", content: secret },
      "Wrote file successfully: secret.txt", { truncated: true })),
  ])
  const lines: unknown[] = []
  const previous = process.env.OPENCODE_CHANGE_HISTORY_DEBUG
  try {
    process.env.OPENCODE_CHANGE_HISTORY_DEBUG = "1"
    reportDiagnostics(result, { debug: (...args: unknown[]) => { lines.push(...args) } } as Pick<Console, "debug">)
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CHANGE_HISTORY_DEBUG
    else process.env.OPENCODE_CHANGE_HISTORY_DEBUG = previous
  }
  const logged = JSON.stringify(lines)
  expect(logged).toContain("truncated_input")
  expect(logged).not.toContain(secret)
  expect(result.diagnostics?.records[0]).toMatchObject({
    reason: "truncated_input", countsQuality: "estimated", baseline: "unknown",
  })
})

test("real OpenCode V2.4.2 records recover all counts", () => {
  const legacy = aggregate(readWriteMessages.map((message) => parseMessage("ses_real", message)), readWriteDirectory)
  expect(legacy).toMatchObject({ operations: 1, additions: 16, deletions: 0, reconstructed: 0, incomplete: 0 })
  expectDiffCounts(legacy)
  expect(legacy.files[0].path.endsWith("/next.config.js")).toBe(true)
  expect(legacy.files[0].changes[0].diffQuality).toBe("full")

  const v2 = aggregate(v2ReadEditWriteMessages.map((message) => parseMessage("ses_real", message)), v2ReadEditWriteDirectory)
  expect(v2).toMatchObject({ operations: 2, additions: 45, deletions: 0, incomplete: 0 })
  expectDiffCounts(v2)
  const logos = v2.files.find((file) => file.path.endsWith("/LOGOS.md"))!.changes[0]
  expect(logos).toMatchObject({ additions: 12, deletions: 0, countsQuality: "recorded" })
  const script = v2.files.find((file) => file.path.endsWith("/verify-logos.sh"))!.changes[0]
  expect(script).toMatchObject({ kind: "added", additions: 33, deletions: 0, countsQuality: "derived" })

  const patch = aggregate(v2ReadPatchMessages.map((message) => parseMessage("ses_real", message)), v2ReadPatchDirectory)
  expect(patch).toMatchObject({ operations: 1, additions: 1, deletions: 0, incomplete: 0 })
  expect(patch.files[0].path.endsWith("/wedding-invitation/AGENTS.md")).toBe(true)

  const partial = aggregate(v2PartialReadMessages.map((message) => parseMessage("ses_real", message)), v2PartialReadDirectory)
  expect(partial).toMatchObject({ operations: 1, additions: 18, deletions: 0, incomplete: 0 })
})

test("a real V2 Read and Edit feed a later overwrite with precise counts", () => {
  const readTool = v2ReadEditWriteMessages
    .flatMap((message) => message.type === "assistant" ? message.content : [])
    .find((part) => part.type === "tool" && part.name === "read")
  expect(readTool?.type).toBe("tool")
  if (readTool?.type !== "tool" || readTool.state.status !== "completed") return
  const path = "/Users/chenlong/Downloads/model-atlas/res/LOGOS.md"
  const text = readTool.state.content.flatMap((item) => item.type === "text" ? [item.text] : [])[0] ?? ""
  const header = /^Read (?:file )?(.+), lines (\d+)-(\d+)\n/.exec(text)
  if (!header) return
  const readText = text.slice(header[0].length).replace(/\n$/, "").split("\n")
    .map((line) => line.replace(/^\d+: ?/, "")).join("\n")
  const editTool = v2ReadEditWriteMessages
    .flatMap((message) => message.type === "assistant" ? message.content : [])
    .find((part) => part.type === "tool" && part.name === "edit")
  if (editTool?.type !== "tool" || editTool.state.status !== "completed") return
  const edited = applyEdit(readText, {
    oldText: String(editTool.state.input.oldString),
    newText: String(editTool.state.input.newString),
    replaceAll: false,
  })
  expect(edited).toBeDefined()
  if (edited === undefined) return
  const follow = write("follow", path, `${edited}\nExtra section\n`, "Wrote", { exists: true })
  const result = aggregate([
    ...v2ReadEditWriteMessages,
    assistant("msg_follow", follow),
  ].map((message) => parseMessage("ses_real", message)), v2ReadEditWriteDirectory)
  const change = result.files.find((file) => file.path === path)!.changes.at(-1)!
  expect(change).toMatchObject({ additions: lineCount(`${edited}\nExtra section\n`), deletions: 0, countsQuality: "derived", diffQuality: "full" })
  expect(change.diff).toContain("+")
  expect(result.incomplete).toBe(0)
  expectDiffCounts(result)
})

test("a real V2 mid-file Read is not mistaken for a complete baseline", () => {
  const result = aggregate([
    ...v2PartialReadMessages,
    assistant("msg_write", write("write", "app/src/main/java/io/github/chenlongapps/modelatlas/ui/modellist/ModelListScreen.kt",
      "class Different {\n}\n", "Wrote", { exists: true })),
  ].map((message) => parseMessage("ses_real", message)), v2PartialReadDirectory)
  const change = result.files[0].changes.at(-1)!
  expect(change).toMatchObject({ additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full", incomplete: false })
})

test("an empty Read establishes a complete empty-file baseline", () => {
  const messages = [
    assistant("msg_read", legacyRead("read", "a.txt", "", { totalLines: 0 })),
    assistant("msg_write", write("write", "a.txt", "first\nsecond\n", "Wrote", { exists: true })),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 2, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(result.incomplete).toBe(0)
})

test("a V2 Read marked truncated does not affect write volume", () => {
  const messages = [
    assistant("msg_read", numberedRead("read", "a.txt", "alpha\nbeta\ngamma", { truncated: true })),
    assistant("msg_write", write("write", "a.txt", "alpha\nbeta\ngamma\ndelta\n", "Wrote", { exists: true })),
    assistant("msg_write2", write("write2", "a.txt", "alpha\nbeta\ngamma\ndelta\nepsilon\n", "Wrote", { exists: true })),
  ]
  const changes = history(messages).files[0].changes
  expect(changes[0]).toMatchObject({ additions: 4, deletions: 0, diffQuality: "full" })
  expect(changes[1]).toMatchObject({ additions: 5, deletions: 0, diffQuality: "full" })
})

test("replaceAll uses the recorded replacement count without needing a baseline", () => {
  const messages = [
    assistant("msg_edit", completed("edit", "edit",
      { path: "a.txt", oldString: "a", newString: "b", replaceAll: true },
      "Edited a.txt (3 replacements)")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[0]).toMatchObject({
    additions: 3, deletions: 3, countsQuality: "derived", diffQuality: "partial",
  })
  expect(result.incomplete).toBe(0)
})

test("truncated patch output still yields exact counts from the patch input", () => {
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n@@\n a\n-b\n+c\n*** End Patch"
  const result = history([
    assistant("msg_create", create("create", "a.txt", "a\nb\n")),
    assistant("msg_patch", completed("patch", "patch", { patchText },
      "Success. Updated the following files:\nM a.txt", { truncated: true })),
  ])
  expect(result.files[0].changes[1]).toMatchObject({
    additions: 1, deletions: 1, countsQuality: "derived", diffQuality: "reconstructed",
  })
  expect(result.incomplete).toBe(0)
})

test("a recorded Diff that contradicts its totals is marked partial, never shown as complete", () => {
  const result = history([
    assistant("msg_edit", completed("edit", "edit", { path: "a.txt", oldString: "a", newString: "b" },
      "Edited a.txt (1 replacement)",
      { files: [{ file: "a.txt", status: "modified", patch: "--- a.txt\n+++ a.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n", additions: 5, deletions: 5 }] })),
  ])
  const change = result.files[0].changes[0]
  expect(change).toMatchObject({
    additions: 5, deletions: 5, countsQuality: "recorded", diffQuality: "partial",
  })
  expect(change.diff).toBeDefined()
  expect(change.note).toContain("do not match")
  expect(result.incomplete).toBe(0)
})

test("sessions with no file-changing tools produce no operations", () => {
  const result = history([user("msg_user"), assistant("msg_assistant")])
  expect(result).toMatchObject({ operations: 0, files: [], incomplete: 0 })
})