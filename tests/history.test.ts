import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { aggregate } from "../src/core/history"
import { filePath } from "../src/core/paths"
import { parseMessage } from "../src/core/parser"
import { assistant, completed, edit, time, user } from "./fixtures/messages"

const history = (messages: SessionMessageInfo[], directory = "/work", boundary?: string) =>
  aggregate(messages.map((message) => parseMessage("ses_one", message)), directory, boundary)

test("aggregate chronological edits and count known additions/deletions rather than net lines", () => {
  const added = {
    file: "a.ts", status: "added", patch: "--- a.ts\n+++ a.ts\n@@ -0,0 +1,2 @@\n+a\n+b\n", additions: 2, deletions: 0,
  }
  const deleted = {
    file: "/work/a.ts", status: "deleted", patch: "--- a.ts\n+++ a.ts\n@@ -1,2 +0,0 @@\n-a\n-b\n", additions: 0, deletions: 2,
  }
  const write = completed("write", "write", { path: ".\\a.ts", content: "new" }, "Wrote file successfully: .\\a.ts")
  const data = [
    user("msg_fork_8"),
    assistant("msg_fork_9", completed("add", "patch", {}, "OK", { files: [added] })),
    assistant("msg_fork_10", write, write, completed("delete", "patch", {}, "OK", { files: [deleted] })),
  ]
  const result = history(data)
  expect(result).toMatchObject({
    operations: 3, additions: 3, deletions: 2, reconstructedAdditions: 0, reconstructedDeletions: 0,
    reconstructed: 0, incomplete: 0, unknownAdditions: 0, unknownDeletions: 0,
  })
  expect(result.files).toHaveLength(1)
  expect(result.files[0].lastModified).toBe(time + 2)
  expect(result.files[0].changes.map((change) => change.kind)).toEqual(["added", "modified", "deleted"])
  expect(result.files[0].changes[1]).toMatchObject({
    diffQuality: "full", additions: 1, deletions: 0, countsQuality: "derived",
  })
  expect(history(data, "/work", "msg_fork_10")).toMatchObject({ staged: true, operations: 1 })
})

test("count a confirmed creation exactly and keep submitted content as a baseline", () => {
  const data = [
    assistant("msg_create", completed("create", "write", { path: "a.ts", content: "one\ntwo\nthree\n" },
      "Created file successfully: a.ts")),
    assistant("msg_edit", edit("edit", "a.ts")),
  ]
  const result = history(data)
  expect(result).toMatchObject({
    operations: 2, additions: 4, deletions: 1, estimatedAdditions: 0,
    unknownAdditions: 0, unknownDeletions: 0, incomplete: 0,
  })
  expect(result.files[0]).toMatchObject({ additions: 4, deletions: 1, estimatedAdditions: 0, incomplete: 0 })
  expect(result.files[0].changes[0]).toMatchObject({ kind: "added", additions: 3, deletions: 0, countsQuality: "derived" })
  expect(result.files[0].changes[0].estimatedAdditions).toBeUndefined()
})

test("normalize paths on the server platform lexically, including drive, UNC and machine paths", () => {
  expect(filePath("src\\main.ts", "c:\\work")).toBe("C:/work/src/main.ts")
  expect(filePath("C:/work/src/./main.ts", "c:\\work")).toBe("C:/work/src/main.ts")
  expect(filePath("C:relative.ts", "/work")).toBe("C:relative.ts")
  expect(filePath("\\rooted.ts", "C:/work")).toBe("C:/rooted.ts")
  expect(filePath("../main.ts", "\\\\server\\share\\work")).toBe("//server/share/main.ts")
  expect(filePath("gpu:/work/x", "/work")).not.toBe(filePath("/work/x", "/work"))
  expect(filePath("../x", "gpu:/work/sub")).toBe("gpu:/work/x")
})

test("use location and cwd recorded at each step and assign steered input to its active turn", () => {
  const data: SessionMessageInfo[] = [
    user("msg_a"),
    assistant("msg_b", edit("a", "before.ts"), completed("cd", "cd", { path: "sub" },
      "Working directory set to /older/sub from the next step. Other tool calls in this step still use the previous working directory.")),
    user("msg_steer"),
    assistant("msg_c", edit("b", "within.ts")),
    { id: "msg_d", type: "idle", outcome: "succeeded", time: { created: time } },
    { id: "msg_e", type: "location-switched", location: { directory: "/newer" },
      previous: { location: { directory: "/older" } }, time: { created: time } },
    user("msg_f"),
    assistant("msg_g", edit("c", "after.ts")),
  ]
  const result = history(data, "/newer")
  expect(result.files.map((file) => [file.path, file.changes[0].turn])).toEqual([
    ["/newer/after.ts", 2], ["/older/before.ts", 1], ["/older/sub/within.ts", 1],
  ])
})

test("empty session and read-only transcript have zero recorded operations", () => {
  expect(history([])).toMatchObject({ files: [], operations: 0, incomplete: 0 })
  expect(history([user("msg_a"), assistant("msg_b", { type: "text", text: "Done." })]).files).toEqual([])
})

test("recorded history survives file moves/deletes in a non-Git directory and works in a Git working tree", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opencode-change-history-"))
  const messages = [assistant("msg_a", edit("modify", "src/main.ts"))]
  try {
    const baseline = history(messages, directory)
    await mkdir(join(directory, "src"))
    await writeFile(join(directory, "src/main.ts"), "Content from another session")
    expect(history(messages, directory)).toEqual(baseline)
    await rename(join(directory, "src/main.ts"), join(directory, "src/moved.ts"))
    expect(history(messages, directory)).toEqual(baseline)
    await rm(join(directory, "src/moved.ts"))
    expect(history(messages, directory)).toEqual(baseline)

    // The fixture project has a Git marker, but the parser receives exactly the same public session data.
    await mkdir(join(directory, ".git"))
    expect(history(messages, directory)).toEqual(baseline)
    expect(history(messages, process.cwd()).files[0].changes[0].diff).toEqual(baseline.files[0].changes[0].diff)
  } finally {
    await rm(directory, { recursive: true })
  }
})
