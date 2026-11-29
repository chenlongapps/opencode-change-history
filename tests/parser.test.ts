import { expect, test } from "bun:test"
import { parseMessage } from "../src/core/parser"
import { unifiedCounts } from "../src/core/diff"
import { assistant, changed, completed, edit, time } from "./fixtures/messages"

test("prefer the authoritative V2 edit metadata and retain IDs, time and raw Diff", () => {
  const [change] = parseMessage("ses_one", assistant("msg_one", edit())).changes
  expect(change).toMatchObject({
    sessionID: "ses_one",
    messageID: "msg_one",
    toolCallID: "call_edit",
    tool: "edit",
    time: time + 2,
    timeSource: "completion",
    path: "src/main.ts",
    kind: "modified",
    source: "metadata",
    diffQuality: "recorded",
    diff: changed("src/main.ts").patch,
    additions: 1,
    deletions: 1,
  })
})

test("ignore failure, interrupted, running and shell calls without structured file changes", () => {
  const good = edit()
  const parsed = parseMessage("ses_one", assistant(
    "msg_fail",
    { ...good, id: "cancel", state: { status: "error", input: { path: "a.ts" }, error: { type: "tool.interrupted", message: "Cancelled" }, metadata: { files: [changed("a.ts")] } } },
    { ...good, id: "failed", state: { status: "error", input: {}, error: { type: "tool.execution", message: "not found" } } },
    { ...good, id: "running", state: { status: "running", input: {}, metadata: { files: [changed("b.ts")] } } },
    { ...good, id: "streaming", state: { status: "streaming", input: "{" } },
    completed("bash", "bash", { command: "touch a.ts" }, "a.ts"),
    completed("shell", "shell", { command: "mv a.ts b.ts" }, "moved a.ts"),
    completed("read", "read", { path: "a.ts" }, "hello", { files: [{ file: "a.ts" }] }),
    completed("ask", "edit", {}, "Nothing to do"),
    { ...completed("hosted", "edit", { path: "a.ts", oldString: "a", newString: "b" }, "OK"), executed: true },
  ))
  expect(parsed.changes).toEqual([])
})

test("missing V2 write diffs keep counts out of the parser and preserve complete submitted content", () => {
  const input = { path: "hello.ts", content: "const answer = 42\n" }
  const found = parseMessage("ses_one", assistant(
    "msg_write",
    completed("new", "write", input, "Created file successfully: hello.ts"),
    completed("overwrite", "write", input, "Wrote file successfully: hello.ts"),
    completed("edit", "edit", { path: "hello.ts", oldString: "42", newString: "43", replaceAll: true }, "Edited hello.ts (5 replacements)"),
  )).changes
  expect(found[0]).toMatchObject({
    path: "hello.ts", kind: "added", source: "result", diffQuality: "partial",
    writtenText: "const answer = 42\n", writtenComplete: true, submittedComplete: true,
  })
  expect(found[0].fragments?.[0]).toContain("+const answer = 42")
  expect(found[0].additions).toBeUndefined()
  expect(found[0].estimatedAdditions).toBeUndefined()
  expect(found[1]).toMatchObject({ kind: "modified", diffQuality: "missing" })
  expect(found[1].additions).toBeUndefined()
  expect(found[1].estimatedAdditions).toBeUndefined()
  expect(found[2]).toMatchObject({ source: "input", diffQuality: "missing" })
  expect(found[2].editInput).toMatchObject({ oldText: "42", newText: "43", replaceAll: true, replacements: 5 })
  expect(found[2].additions).toBeUndefined()
  expect(found[2].estimatedAdditions).toBeUndefined()
})

test("record submitted write content without turning it into a parser estimate", () => {
  const changes = parseMessage("ses_one", assistant(
    "msg_estimate",
    completed("crlf", "write", { path: "crlf.ts", content: "one\r\n\r\ntwo\r\n" }, "Created file successfully: crlf.ts"),
    completed("empty", "write", { path: "empty.ts", content: "" }, "Created file successfully: empty.ts"),
    completed("overwrite", "write", { path: "old.ts", content: "one\ntwo\n" }, "Wrote file successfully: old.ts"),
    completed("truncated", "write", { path: "big.ts", content: "one\ntwo\n" }, "Created file successfully: big.ts",
      { truncated: true }),
    completed("exists", "write", { path: "exists.ts", content: "one\ntwo\n" }, "", { exists: false }),
    completed("recorded", "write", { path: "recorded.ts", content: "one\ntwo\n" },
      "Created file successfully: recorded.ts",
      { diff: "--- recorded.ts\n+++ recorded.ts\n@@ -0,0 +1,1 @@\n+one\n" }),
  )).changes
  expect(changes.map(({ path, writtenComplete, submittedComplete }) => [path, writtenComplete, submittedComplete])).toEqual([
    ["crlf.ts", true, true],
    ["empty.ts", true, true],
    ["old.ts", true, true],
    ["big.ts", false, false],
    ["exists.ts", true, true],
    ["recorded.ts", true, true],
  ])
  expect(changes.slice(0, 5).every((change) => change.additions === undefined && change.estimatedAdditions === undefined)).toBe(true)
  expect(changes[5]).toMatchObject({ additions: 1, deletions: 0, diffQuality: "recorded" })
})

test("multi-file patches preserve file operation order and identify moves", () => {
  const patchText = [
    "*** Begin Patch", "*** Add File: new.ts", "+one", "*** Delete File: gone.ts",
    "*** Update File: src/old.ts", "*** Move to: src/moved.ts", "@@", "-old", "+new", "*** End Patch",
  ].join("\n")
  const result = completed("p", "patch", { patchText }, "Success. Updated the following files:\nA new.ts\nD gone.ts\nM src/moved.ts", {
    files: [
      { file: "new.ts", status: "added", patch: "--- new.ts\n+++ new.ts\n@@ -0,0 +1,1 @@\n+one\n", additions: 1, deletions: 0 },
      { file: "gone.ts", status: "deleted", patch: "--- gone.ts\n+++ gone.ts\n@@ -1,2 +0,0 @@\n-a\n-b\n", additions: 0, deletions: 2 },
      changed("src/moved.ts"),
    ],
  })
  const changes = parseMessage("ses_one", assistant("msg_patch", result)).changes
  expect(changes.map(({ path, kind }) => [path, kind])).toEqual([
    ["new.ts", "added"], ["gone.ts", "deleted"], ["src/moved.ts", "moved"],
  ])
  expect(changes[2].previousPath).toBe("src/old.ts")
  expect(changes[0].patchOperation?.addedContent).toBe("one\n")
  const fallback = parseMessage("ses_one", assistant("msg_patch", completed("p", "patch", { patchText }, "OK"))).changes
  expect(fallback.map((entry) => entry.diffQuality)).toEqual(["partial", "missing", "partial"])
  expect(fallback.every((entry) => entry.additions === undefined && entry.deletions === undefined)).toBe(true)
})

test("a V2 patch keeps per-operation counts when one path is updated repeatedly", () => {
  const patchText = "*** Begin Patch\n*** Update File: one.ts\n@@\n-a\n+b\n*** Update File: one.ts\n@@\n-b\n+c\n*** End Patch"
  const one = changed("one.ts")
  const tool = completed("p", "patch", { patchText }, "Success. Updated the following files:\nM one.ts\nM one.ts", { files: [one, one] })
  const changes = parseMessage("ses_one", assistant("msg_patch", tool)).changes
  expect(changes).toHaveLength(2)
  expect(changes[0].id).not.toBe(changes[1].id)
  expect(changes[0].additions).toBe(1)
  expect(changes[1].additions).toBe(1)
  expect(changes[0].patchOperation).toBeDefined()
  expect(changes[1].patchOperation).toBeDefined()
})

test("read migrated V1 edit/apply_patch metadata from the V2 completed projection", () => {
  const { patch, additions, deletions } = changed("/work/a.ts")
  const migratedEdit = completed("old", "edit", { filePath: "/work/a.ts", oldString: "3000", newString: "5000" }, "[Old tool result content cleared]", {
    diff: patch,
    filediff: { file: "/work/a.ts", additions, deletions },
  })
  const migratedPatch = completed("oldpatch", "apply_patch", {}, "Success. Updated the following files:\nM b.ts", {
    files: [{ filePath: "/work/a.ts", relativePath: "b.ts", type: "move", movePath: "/work/b.ts", diff: patch, additions, deletions }],
  })
  const changes = parseMessage("ses_one", assistant("msg_migrated", migratedEdit, migratedPatch)).changes
  expect(changes[0]).toMatchObject({ path: "/work/a.ts", diff: patch, additions, deletions })
  expect(changes[1]).toMatchObject({ path: "/work/b.ts", kind: "moved", previousPath: "/work/a.ts", diff: patch, additions, deletions })
})

test("retain structured execute edits even when their counts or patch exceeded the collector budget", () => {
  const results = completed("execute", "execute", { code: "fixture" }, "Edited files", {
    error: true, // the program errored after its collected inner operations had succeeded
    files: [
      changed("one.ts"),
      { file: "two.ts", status: "modified", additions: 3, deletions: 4 },
      { file: "three.ts", status: "modified" },
    ],
  })
  const thirdParty = completed("other", "formatter", {}, "formatted", { files: [changed("four.ts")] })
  const changes = parseMessage("ses_one", assistant("msg_execute", results, thirdParty)).changes
  expect(changes.map((entry) => entry.path)).toEqual(["one.ts", "two.ts", "three.ts", "four.ts"])
  expect(changes[1]).toMatchObject({ additions: 3, deletions: 4, diffQuality: "missing" })
  expect(changes[2].additions).toBeUndefined()
})

test("Diff counts use validated hunks and do not confuse lines of code with file headers", () => {
  const valid = "--- a\r\n+++ a\r\n@@ -1 +1 @@\r\n--- old\r\n+++ new\r\n\\ No newline at end of file\r\n"
  expect(unifiedCounts(valid)).toEqual({ additions: 1, deletions: 1 })
  expect(unifiedCounts(valid.replace("-1 +1", "-1,2 +1"))).toBeUndefined()
  expect(unifiedCounts("--- a\n+++ a\n")).toBeUndefined()
  const tool = completed("p", "patch", {}, "OK", { files: [{ file: "a", status: "modified", patch: valid }] })
  expect(parseMessage("ses_one", assistant("msg_diff", tool)).changes[0]).toMatchObject({ additions: 1, deletions: 1 })
})

test("use exact built-in success summaries when the completed input or Diff is unavailable", () => {
  const changes = parseMessage("ses_one", assistant(
    "msg_result",
    completed("edit", "edit", {}, "Edited file name.ts (1 replacement)"),
    completed("write", "write", {}, "Created file successfully: created.ts"),
    completed("patch", "patch", {}, "Success. Updated the following files:\nA added.ts\nD gone.ts"),
    completed("ambiguous", "patch", {}, "Success. Updated the following files:\nA list.ts\nunexpected"),
  )).changes
  expect(changes.map(({ path, kind, source }) => [path, kind, source])).toEqual([
    ["file name.ts", "modified", "result"], ["created.ts", "added", "result"],
    ["added.ts", "added", "result"], ["gone.ts", "deleted", "result"],
  ])
  expect(changes.every(({ diff, additions }) => diff === undefined && additions === undefined)).toBe(true)
})
