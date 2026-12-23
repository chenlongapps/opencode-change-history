import { expect, spyOn, test } from "bun:test"
import type { JsonValue, SessionMessageAssistantTool } from "@opencode/client"
import { recordedShell as calls, silent, workdir } from "./fixtures/shell-267"
import { reportDiagnostics } from "../src/core/diagnostics"
import { aggregate, aggregateStreams, displayedLines, messageFrames, sumStatistics } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import { parseShell } from "../src/core/shell"
import { assistant, changed, completed } from "./fixtures/messages"

const shell = (command: string, text = "", id = "sh") =>
  completed(id, "shell", { command }, text, { status: "completed", exit: 0, truncated: false })
const write = (path: string, content = "old\n") =>
  completed("write", "write", { path, content }, `Created file successfully: ${path}`)
const edit = (path: string) => completed("edit", "edit", { path, oldString: "old", newString: "new" },
  `Edited ${path} (1 replacement)`)
const read = (path: string, text = "old") =>
  completed("read_" + path, "read", { path }, "", { display: { type: "file", path, text, lineStart: 1, lineEnd: 1, totalLines: 1 } })
const parsed = (...tools: SessionMessageAssistantTool[]) =>
  tools.map((tool, i) => parseMessage("ses", assistant("msg_" + i, tool)))
const history = (...tools: SessionMessageAssistantTool[]) => aggregate(parsed(...tools), "/repo")

test("literal words, quotes, escapes, multi-file deletion and --", () => {
  const command = `rm -- -file.ts "a b/c.ts" 'd $e.ts' f\\ g 'x;y' "a\\"b" 'a'*'b'`
  expect(parseShell({ command }, { exit: 0 }, [])).toEqual({ reason: "unsafe_syntax" })
  const result = history(shell(command.slice(0, command.lastIndexOf(" "))))
  expect(result.files.map((file) => file.path).sort()).toEqual(
    ["-file.ts", "a b/c.ts", "d $e.ts", "f g", "x;y", 'a"b'].map((p) => "/repo/" + p).sort())
  expect(result).toMatchObject({ operations: 6, unknownAdditions: 6, unknownDeletions: 6, additions: 0, deletions: 0 })
  expect(JSON.stringify(result)).not.toContain("rm --")
})

test("resolve per-call workdir, cd, migrated bash, absolute paths and location changes", () => {
  const messages = [
    ...parsed(completed("cd", "cd", { path: "/work/sub" }, "Working directory set to /work/sub from the next step."),
      completed("s", "shell", { command: "rm a /other/b", workdir: "../dir" }, "", { status: "completed", exit: 0 }),
      completed("b", "bash", { command: "rm c", workdir: "/legacy" }, "", { exit: 0, output: "" }), shell("rm d")),
    parseMessage("ses", { type: "location-switched", id: "move", location: { directory: "/next" } }),
    parseMessage("ses", assistant("after", shell("rm e"))),
  ]
  expect(aggregate(messages, "/repo").files.map((f) => f.path)).toEqual([
    "/legacy/c", "/next/e", "/other/b", "/work/dir/a", "/work/sub/d",
  ])
})

test("reject expansion, control syntax, unsafe flags, ambiguous paths and directory operations", () => {
  for (const command of [
    'echo "rm a.ts"', "rm -i a", "rm -I a", "rm *.ts", 'rm "$FILE"', "rm $(find .)", "rm `pwd`", "rm -rf src/",
    "rm -r src", "rm -d dir", "rm a || true", "cd src && rm a", "rm a | cat", "rm a; true", "rm a > log",
    "rm a\nrm b", "rm a # comment", "rm {a,b}", "rm ~user/a", "rm 'open", "rm a\\", "rm --", "rm .", "rm a/..",
    "git rm --cached a", "git rm -n a", "git rm -- '*.ts'", "git rm :/a", "git mv -k a b", "git mv -n a b",
    "cp -n a b", "cp -r a b", "cp a dir/", "cp a b c", "cp a b", "mv a b", "mv -T dir another", "mv -i a b",
    "mv a dir/", "mv a b dir", "git mv old.ts new.ts", "cp -T a ./a", "rm ''", "rm /", "rm a &",
  ]) expect(history(shell(command)).operations, command).toBe(0)
})

test("only confirmed foreground results, no text-based exit guesses or duplicate native changes", () => {
  const good = shell("rm a")
  const cases: Record<string, JsonValue>[] = [{}, { exit: 1 }, { exit: null }, { exitCode: 0 }, { exit: "0" }, { exit: 0, status: "running" },
    { exit: 0, signal: "SIGTERM" }, { exit: 0, killed: true }, { exit: 0, timeout: true }, { exit: 0, shellID: "bg" },
    { exit: 0, error: true }, { exit: 0, truncated: true }]
  for (const metadata of cases) {
    expect(history(completed("bad", "shell", { command: "rm a" }, "Exit code: 0", { ...metadata })).operations).toBe(0)
  }
  expect(history({ ...good, executed: true }, { ...good, state: { status: "running", metadata: {}, input: { command: "rm a" } } },
    { ...good, state: { status: "error", input: { command: "rm a" }, error: { type: "tool.interrupted", message: "Cancelled" } } },
    completed("bad", "bash", { command: "rm a" }, "<bash_metadata>User aborted the command</bash_metadata>", { exit: 0 }),
  ).operations).toBe(0)
  expect(history(shell("rm a", "rm: remove write-protected file 'a'? ")).operations).toBe(0)
  expect(history(read("b"), shell("cp -v a b", "'a' -> 'b/a'")).operations).toBe(0)
  const native = history(completed("s", "shell", { command: "rm a b" }, "", { exit: 0, files: [changed("a")] }))
  expect(native.operations).toBe(1)
  expect(native.files[0].changes[0].source).toBe("metadata")
})

test("forced deletions need per-path evidence and never add precise lines", () => {
  const result = history(write("a"), read("b"), shell("rm -f a b missing"), shell("rm --force a"),
    shell("rm -fv c d", "removed 'c'\n"), shell("git rm -- e", "rm 'e'"), shell("git rm -q missing"))
  expect(result.files.map((file) => file.path)).toEqual(["/repo/a", "/repo/b", "/repo/c", "/repo/e"])
  expect(result).toMatchObject({ operations: 5, additions: 1, deletions: 0, reconstructedDeletions: 0, inferredDeletions: 2, incomplete: 2 })
  for (const file of result.files) {
    expect(file.changes.at(-1)).toMatchObject({ kind: "deleted", source: "inferred", countsQuality: file.inferredDeletions ? "inferred" : "unknown" })
  }
  expect(result.files[0].changes[1].fragments?.[0]).toContain("-old")
  expect(result.files[2].changes[0].fragments).toBeUndefined()
})

test("copy overwrite, creation and unknown prior existence preserve source and invalidate destination", () => {
  const deleted = completed("patch", "patch", { patchText: "*** Begin Patch\n*** Delete File: gone\n*** End Patch" }, "OK")
  const result = history(read("src"), read("dest"), shell("cp -fp src dest"), edit("dest"), edit("src"),
    deleted, shell("cp src gone"), shell("cp --no-target-directory src other"), shell("cp -v src copy", "'src' -> 'copy'"))
  const file = (path: string) => result.files.find((file) => file.path === "/repo/" + path)!.changes
  expect(file("dest")[0].kind).toBe("modified")
  expect(file("dest")[1].diffQuality).not.toBe("reconstructed")
  expect(file("src")[0].diffQuality).toBe("reconstructed")
  expect(file("gone")[1].kind).toBe("added")
  expect(file("other")[0].kind).toBe("write")
  expect(file("copy")[0].source).toBe("inferred")
})

test("rename evidence respects undo boundaries and cannot leak old contents in either direction", () => {
  for (const command of ["mv old.ts new.ts", "git mv -f old.ts new.ts"]) {
    const messages = parsed(write("old.ts"), shell(command), edit("new.ts"), edit("old.ts"))
    expect(aggregate(messages, "/repo", "msg_2").operations).toBe(1)
    const result = aggregate(messages, "/repo")
    expect(result.files[0].changes[0]).toMatchObject({ kind: "moved", previousPath: "/repo/old.ts", source: "inferred" })
    for (const file of result.files) expect(file.changes.at(-1)?.diffQuality).not.toBe("reconstructed")
    expect(aggregate(messages, "/repo")).toEqual(result)
  }
  expect(history(read("a"), shell("mv -T a b")).operations).toBe(1)
  expect(history(read("a"), shell("git mv -v a b", "Renaming a to b")).operations).toBe(1)
  const recreated = history(write("a"), shell("rm a"), write("a", "fresh\n"), read("a", "fresh"))
  expect(recreated.files[0].changes.map((change) => change.kind)).toEqual(["added", "deleted", "added"])
  expect(recreated.diagnostics?.conflicts).toBe(0)
  expect(history(edit("a"), shell("rm a"), read("a", "new")).files[0].changes[0].diffQuality).not.toBe("reconstructed")
})

test("large transcripts with mixed shell calls and repeated paths", () => {
  const messages = Array.from({ length: 20000 }, (_, i) =>
    parseMessage("ses", assistant(String(i), shell(i % 2 ? "echo rm a" : "rm a"))))
  expect(aggregate(messages, "/repo").operations).toBe(10000)
}, 5000)

test("2.6.7 recorded silent successes, Git output and controls preserve exact volume", () => {
  const paths = ["delete.txt", "force-delete.txt", "multi-a.txt", "multi-b.txt", "file with spaces.txt",
    "rename.txt", "copy.txt", "overwrite.txt", "recreate.txt", "git-delete.txt", "git-rename.txt"]
  const before = paths.map((name) => write(name))
  const messages = parsed(...before, calls.remove, calls.force, calls.multi, calls.quoted, calls.move, calls.copy,
    calls.overwrite, edit("renamed.txt"), edit("copied.txt"), calls.recreate, write("recreate.txt"), edit("recreate.txt"),
    calls.gitRemove, calls.gitMove, calls.missing, calls.failed, calls.conditional, calls.listing)
  const result = aggregate(messages, workdir)
  const kinds = (name: string) => result.files.find((f) => f.path === workdir + "/" + name)?.changes.map((c) => c.kind)
  for (const name of [...paths.slice(0, 5), "git-delete.txt"]) expect(kinds(name)).toEqual(["added", "deleted"])
  expect(kinds("renamed.txt")).toEqual(["moved", "modified"])
  expect(kinds("copied.txt")).toEqual(["write", "modified"])
  expect(kinds("overwrite.txt")).toEqual(["added", "modified"])
  expect(kinds("recreate.txt")).toEqual(["added", "deleted", "added", "modified"])
  expect(kinds("git-renamed.txt")).toEqual(["moved"])
  expect(kinds("missing.txt")).toBeUndefined()
  expect(result).toMatchObject({ additions: 15, deletions: 3, inferred: 11, inferredDeletions: 7, incomplete: 1, partialDiffs: 13 })
  expect(result.files.flatMap((f) => f.changes).filter((c) => c.source === "inferred")).toHaveLength(11)
  expect(aggregate(messages, workdir, messages.at(-1)!.id).operations).toBe(result.operations - 1)
})

test("a listing only confirms an ordered literal regular-file target in the same directory", () => {
  const initial = [write("git-rename.txt"), calls.gitMove]
  const list = calls.listing
  if (list.state.status !== "completed") throw Error("fixture")
  const text = list.state.content[0].type === "text" ? list.state.content[0].text : ""
  const invalid = [
    completed("dir", "shell", { command: "ls -la", workdir }, text.replaceAll("-rw-r--r--", "drwxr-xr-x"), { exit: 0 }),
    completed("other", "shell", { command: "ls -la", workdir: "/other" }, text, { exit: 0 }),
    completed("bad", "shell", { command: "ls -la", workdir }, text, { exit: 1 }),
    completed("cut", "shell", { command: "ls -la", workdir }, text, { exit: 0, truncated: true }),
    completed("echo", "shell", { command: "echo ls -la", workdir }, text, { exit: 0 }),
    completed("mixed", "shell", { command: "ls -la", workdir }, text + "unexpected\n", { exit: 0 }),
  ]
  const replay = (...tools: SessionMessageAssistantTool[]) => aggregate(parsed(...initial, ...tools), workdir)
  for (const tool of invalid) expect(replay({ ...tool, time: list.time }).operations).toBe(1)
  expect(replay({ ...list, time: calls.gitMove.time }).operations).toBe(1)
  expect(replay(write("git-renamed.txt"), list).operations).toBe(2)
  expect(replay(list).operations).toBe(2)
})

test("shell rejection diagnostics omit paths, commands, outputs and path-bearing change IDs", () => {
  const previous = process.env.OPENCODE_CHANGE_HISTORY_DEBUG
  const log = spyOn(console, "debug").mockImplementation(() => {})
  try {
    const run = () => history(calls.remove, calls.missing, calls.failed, calls.conditional, calls.gitMove,
      shell("rm secret.txt", "private-output"), completed("bad", "shell", { command: "rm secret.txt" }, silent, {}))
    process.env.OPENCODE_CHANGE_HISTORY_DEBUG = "0"
    run()
    expect(log).not.toHaveBeenCalled()
    process.env.OPENCODE_CHANGE_HISTORY_DEBUG = "1"
    reportDiagnostics(run())
    const logged = JSON.stringify(log.mock.calls)
    for (const code of ["missing_file_evidence", "nonzero_exit", "unsafe_syntax", "ambiguous_target",
      "unexpected_output", "exit_unknown"]) expect(logged).toContain(code)
    for (const secret of [".txt", "private-output", "rm ", workdir, silent]) expect(logged).not.toContain(secret)
  } finally {
    log.mockRestore()
    if (previous === undefined) delete process.env.OPENCODE_CHANGE_HISTORY_DEBUG
    else process.env.OPENCODE_CHANGE_HISTORY_DEBUG = previous
  }
})

test("deletion counts the complete file, never the preview or a truncated input", () => {
  const lines = Array.from({ length: 135 }, (_, i) => "line-" + i).join("\r\n")
  const result = history(write("a", lines), write("b", "last"), shell("rm a b missing"))
  expect(result).toMatchObject({
    additions: 136, deletions: 0, inferred: 3, inferredDeletions: 136, incomplete: 1, partialDiffs: 3, issues: 0,
  })
  const deletion = result.files[0].changes[1]
  expect(deletion).toMatchObject({ additions: 0, deletions: 135, countsQuality: "inferred", diffQuality: "partial" })
  expect(deletion.note).toContain("first 100 lines")
  expect(deletion.fragments?.[0]).toContain("-line-99")
  expect(deletion.fragments?.[0]).not.toContain("-line-100")
  const missing = result.files[2].changes[0]
  expect(missing.countsQuality).toBe("unknown")
  expect(missing.deletions).toBeUndefined()
  expect(displayedLines(result)).toEqual({ added: 136, removed: 136 })
  expect(displayedLines(sumStatistics(result.files))).toEqual(displayedLines(result))
  for (const flag of ["truncated", "formatted"]) {
    const invalid = history(completed("w", "write", { path: "a", content: lines }, "OK", { [flag]: true }), shell("rm a"))
    expect(invalid.files[0].changes[1].deletions).toBeUndefined()
    expect(invalid.inferredDeletions).toBe(0)
  }
})

test("copy creation and overwrites keep inferred counts separate from native counts", () => {
  const gone = completed("patch", "patch", { patchText: "*** Begin Patch\n*** Delete File: gone\n*** End Patch" }, "OK")
  const result = history(write("src", "same\nnew\nextra\n"), write("dest", "same\nold\n"), gone,
    shell("cp src gone"), shell("cp src dest"), shell("cp -T src other"))
  expect(result).toMatchObject({ additions: 5, deletions: 0, inferredAdditions: 5, inferredDeletions: 1, inferred: 3 })
  expect(result.files.find((f) => f.path.endsWith("/gone"))?.changes.at(-1)).toMatchObject({
    kind: "added", countsQuality: "inferred", additions: 3, deletions: 0,
  })
  expect(result.files[0].changes[1]).toMatchObject({ kind: "modified", additions: 2, deletions: 1 })
  expect(result.files.find((f) => f.path.endsWith("/other"))?.changes[0].additions).toBeUndefined()
  expect(history(write("dest"), shell("cp missing dest")).files[0].changes[1].countsQuality).toBe("unknown")
  expect(history(write("a"), write("b"), shell("cp a b")).files[1].changes[1]).toMatchObject({
    countsQuality: "inferred", additions: 0, deletions: 0,
  })
})

test("a move carries tentative text through edits without enabling native reconstruction", () => {
  const result = history(write("a", "old\nrest\n"), shell("mv -T a b"), edit("b"), shell("rm b"),
    write("b", "fresh"), shell("rm b"), shell("rm a"))
  const [move, modified, removed, , recreated] = result.files[1].changes
  expect(move).toMatchObject({ countsQuality: "inferred", additions: 0, deletions: 0 })
  expect(modified.diffQuality).not.toBe("reconstructed")
  expect(removed).toMatchObject({ countsQuality: "inferred", deletions: 2 })
  expect(removed.fragments?.[0]).toContain("-new")
  expect(recreated.deletions).toBe(1)
  expect(result.files[0].changes.at(-1)?.deletions).toBeUndefined()
  expect(result).toMatchObject({ reconstructedDeletions: 0, inferredDeletions: 3 })
  const overwrite = history(write("a", "new\n"), write("b", "old\nmore\n"), shell("mv a b"))
  expect(overwrite.files[1].changes[1]).toMatchObject({ kind: "moved", additions: 1, deletions: 2 })
  const stale = history(write("a", "other"), shell("mv -T a b"), edit("b"), shell("rm b"))
  expect(stale.files[1].changes.at(-1)?.deletions).toBeUndefined()
})

test("a concurrent source write prevents a copy comparison without changing the source counts", () => {
  const streams = [assistant("one", write("a")), assistant("two", write("b"), shell("cp a b"))]
    .map((message, i) => ({ frames: messageFrames([parseMessage(String(i), message)], "/repo"), stop: -1 }))
  const result = aggregateStreams(streams, false)
  expect(result.additions).toBe(2)
  expect(result.files[1].changes.at(-1)).toMatchObject({ reason: "concurrent_file_activity", countsQuality: "unknown" })
  expect(result.issues).toBe(1)
})

test("a contradictory partial Read invalidates a complete deletion baseline", () => {
  const segment = completed("r", "read", { path: "a" }, "", {
    display: { type: "file", path: "a", text: "different", lineStart: 2, lineEnd: 2, totalLines: 3 },
  })
  const result = history(write("a", "first\nsecond\nthird"), segment, shell("rm a"))
  expect(result.diagnostics?.conflicts).toBe(1)
  expect(result.inferredDeletions).toBe(0)
  expect(result.files[0].changes[1].deletions).toBeUndefined()
  expect(result.files[0].changes[1].fragments).toBeUndefined()
})
