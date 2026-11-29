import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { unifiedCounts } from "../src/core/diff"
import { aggregate } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import { assistant, completed } from "./fixtures/messages"
import {
  executedSteps, plannedSteps, skippedStep, writeOverwriteMessages,
} from "./fixtures/write-overwrite-session"

const history = (messages: SessionMessageInfo[], directory = "/work", boundary?: string) =>
  aggregate(messages.map((message) => parseMessage("ses_one", message)), directory, boundary)

const write = (id: string, path: string, content: string, result = "Wrote", truncated = false) =>
  completed(id, "write", { path, content }, `${result} file successfully: ${path}`, { truncated })

const create = (id: string, path: string, content: string, truncated = false) =>
  write(id, path, content, "Created", truncated)

const modification = (file: string, patch: string, additions: number, deletions: number) => ({
  files: [{ file, status: "modified", patch, additions, deletions }],
  truncated: false,
})

test("counts the written volume of every step in the real eight-step transcript", () => {
  const parsed = writeOverwriteMessages.map((message) => parseMessage("ses_one", message))
  const changes = parsed.flatMap((message) => message.changes)
  // Step 5 never ran (no tool call exists), so seven records are complete rather than a parser omission.
  expect(plannedSteps).toBe(8)
  expect(executedSteps).toBe(7)
  expect(skippedStep.step).toBe(5)
  expect(changes).toHaveLength(7)

  const result = history(writeOverwriteMessages)
  expect(result).toMatchObject({
    operations: 7,
    additions: 27,
    deletions: 2,
    estimatedAdditions: 0,
    estimatedDeletions: 0,
    reconstructedAdditions: 0,
    reconstructedDeletions: 0,
    reconstructed: 0,
    unknownAdditions: 0,
    unknownDeletions: 0,
    incomplete: 0,
  })
  const entries = result.files[0].changes
  expect(entries.map(({ diffQuality }) => diffQuality)).toEqual([
    "full", "recorded", "full", "recorded", "full", "full", "full",
  ])
  expect(entries[0]).toMatchObject({
    kind: "added", additions: 5, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(entries[1]).toMatchObject({ additions: 1, deletions: 1, countsQuality: "recorded" })

  expect(entries[2]).toMatchObject({
    additions: 6, deletions: 0, countsQuality: "derived", diffQuality: "full",
  })
  expect(entries[2].diff).toContain("+Zeta")
  expect(entries[2].diff).toContain("+Eta")
  expect(unifiedCounts(entries[2].diff!)).toEqual({ additions: 6, deletions: 0 })

  expect(entries[3]).toMatchObject({ additions: 0, deletions: 1, countsQuality: "recorded" })
  expect(entries[4]).toMatchObject({
    additions: 5, deletions: 0, countsQuality: "derived", diffQuality: "full", noChanges: false,
  })
  expect(entries[5]).toMatchObject({
    additions: 0, deletions: 0, countsQuality: "derived", diffQuality: "full", noChanges: true,
  })
  expect(entries[5].diff).toBeUndefined()
  expect(entries[6].diff).toBeDefined()
  expect(unifiedCounts(entries[6].diff!)).toEqual({ additions: 10, deletions: 0 })
  expect(result.files[0]).toMatchObject({ reconstructed: 0, incomplete: 0, unknownAdditions: 0 })
})

test("staged undo reconstructs from only the messages that remain visible", () => {
  expect(history(writeOverwriteMessages, "/work", "msg_4")).toMatchObject({
    operations: 3, additions: 12, deletions: 1, reconstructedAdditions: 0, reconstructedDeletions: 0,
    reconstructed: 0, incomplete: 0, staged: true,
  })
  const visible = history(writeOverwriteMessages, "/work", "msg_6")
  expect(visible).toMatchObject({ operations: 4, additions: 12, deletions: 2, reconstructed: 0 })
})

test("a failed patch context does not affect the written volume of later overwrites", () => {
  const messages = [
    assistant("msg_1", create("create", "a.txt", "a\nb\nc\n")),
    assistant("msg_2", completed("bad", "edit", { path: "a.txt", oldString: "zzz", newString: "yyy" },
      "Edited a.txt (1 replacement)",
      modification("a.txt", "--- a.txt\n+++ a.txt\n@@ -1,1 +1,1 @@\n-zzz\n+yyy\n", 1, 1))),
    assistant("msg_3", write("overwrite", "a.txt", "x\ny\n")),
    assistant("msg_4", write("recover", "a.txt", "x\nz\n")),
  ]
  const result = history(messages)
  expect(result.files[0].changes[1]).toMatchObject({ additions: 1, deletions: 1, diffQuality: "recorded" })
  expect(result.files[0].changes[2]).toMatchObject({
    diffQuality: "full", additions: 2, deletions: 0, countsQuality: "derived", incomplete: false,
  })
  expect(result.files[0].changes[3]).toMatchObject({
    diffQuality: "full", additions: 2, deletions: 0, countsQuality: "derived",
  })
  expect(result).toMatchObject({ additions: 8, deletions: 1, incomplete: 0 })
})

test("truncated write content is estimated, while later complete writes stay exact", () => {
  const messages = [
    assistant("msg_1", create("create", "big.txt", "a\nb\nc\n", true)),
    assistant("msg_2", write("overwrite", "big.txt", "x\n")),
    assistant("msg_3", write("next", "big.txt", "x\ny\n")),
  ]
  const changes = history(messages).files[0].changes
  expect(changes[0]).toMatchObject({
    diffQuality: "partial", incomplete: false, reason: "truncated_input", estimatedAdditions: 3,
  })
  expect(changes[0].additions).toBeUndefined()
  expect(changes[1]).toMatchObject({ diffQuality: "full", additions: 1, deletions: 0 })
  expect(changes[2]).toMatchObject({ diffQuality: "full", additions: 2, deletions: 0 })
  expect(history(messages)).toMatchObject({ additions: 3, deletions: 0, estimatedAdditions: 3, incomplete: 0 })
})

test("writes count submitted content regardless of prior history", () => {
  const messages = [
    assistant("msg_1", write("first", "a.txt", "a\nb\n")),
    assistant("msg_2", write("second", "a.txt", "a\nc\n")),
  ]
  const changes = history(messages).files[0].changes
  expect(changes[0]).toMatchObject({ diffQuality: "full", additions: 2, deletions: 0, incomplete: false })
  expect(changes[1]).toMatchObject({ diffQuality: "full", additions: 2, deletions: 0 })
})

test("patch input supplies exact counts and later writes count their full content", () => {
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n@@\n a\n-b\n+c\n*** End Patch"
  const messages = [
    assistant("msg_1", create("create", "a.txt", "a\nb\n")),
    assistant("msg_2", completed("patch", "patch", { patchText },
      "Success. Updated the following files:\nM a.txt", { files: [{ file: "a.txt", status: "modified" }] })),
    assistant("msg_3", write("overwrite", "a.txt", "a\nc\nd\n")),
  ]
  const result = history(messages)
  const changes = result.files[0].changes
  expect(changes[1]).toMatchObject({
    diffQuality: "reconstructed", countsQuality: "derived", additions: 1, deletions: 1,
  })
  expect(changes[2]).toMatchObject({ diffQuality: "full", additions: 3, deletions: 0 })
  expect(result).toMatchObject({ additions: 6, deletions: 1, incomplete: 0 })
})

test("moves carry content to the destination and deletions clear it", () => {
  const patchText = "*** Begin Patch\n*** Update File: old.txt\n*** Move to: new.txt\n*** End Patch"
  const header = "--- old.txt\n+++ new.txt\n"
  const move = completed("move", "patch", { patchText },
    "Success. Updated the following files:\nM new.txt", {
      files: [{ file: "new.txt", status: "modified", patch: header, additions: 0, deletions: 0 }],
    })
  const remove = completed("delete", "patch", {},
    "Success. Updated the following files:\nD new.txt", {
      files: [{ file: "new.txt", status: "deleted", patch: "--- new.txt\n+++ new.txt\n@@ -1,2 +0,0 @@\n-a\n-b\n", additions: 0, deletions: 2 }],
    })
  const messages = [
    assistant("msg_1", create("create", "old.txt", "a\nb\n")),
    assistant("msg_2", move),
    assistant("msg_3", write("overwrite", "new.txt", "a\nc\n")),
    assistant("msg_4", remove),
    assistant("msg_5", write("after_delete", "new.txt", "z\n")),
  ]
  const result = history(messages)
  const destination = result.files.find((file) => file.path === "/work/new.txt")!
  expect(destination.changes[0]).toMatchObject({ kind: "moved", previousPath: "/work/old.txt", additions: 0, deletions: 0 })
  expect(destination.changes[1]).toMatchObject({ diffQuality: "full", additions: 2, deletions: 0 })
  expect(destination.changes[2]).toMatchObject({ kind: "deleted", additions: 0, deletions: 2 })
  expect(destination.changes[3]).toMatchObject({ kind: "added", additions: 1, deletions: 0 })
  expect(result).toMatchObject({ additions: 5, deletions: 2, incomplete: 0 })
})