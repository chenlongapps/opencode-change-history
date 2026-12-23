import type { SessionMessageAssistantTool } from "@opencode/client"

// Public message.list projection from the 2026-12-23 OpenCode 2.6.7 session.
// IDs, cwd, timestamps, user/group, sizes and unrelated entries redacted.
// Keep command spelling, per-call durations, text placeholders and metadata.
export const workdir = "/fixture/work"
export const silent = "(no output, exit code 0)"
const listing = `total 32
drwxr-xr-x@ 10 user  staff  320 Dec 23 16:42 .
drwx------@ 10 user  staff  320 Dec 23 16:42 ..
drwxr-xr-x@ 10 user  staff  320 Dec 23 16:42 .git
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 copied.txt
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 copy.txt
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 git-renamed.txt
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 overwrite.txt
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 recreate.txt
-rw-r--r--@  1 user  staff  100 Dec 23 16:42 renamed.txt
`

function call(index: number, command: string, delay: number, duration: number, text = silent, exit = 0): SessionMessageAssistantTool {
  const created = 1_790_000_000_000 + 1000 * index
  const ran = created + delay
  return {
    type: "tool", id: "call_" + index, name: "shell", executed: false,
    state: {
      status: "completed",
      input: { command, workdir },
      content: exit === 0 ? [{ type: "text", text }] : [{ type: "text", text }, { type: "text", text: "Exit code: 1" }],
      metadata: { status: "completed", truncated: false, exit },
    },
    time: { created, ran, completed: ran + duration },
  }
}

export const recordedShell = {
  remove: call(7, "rm delete.txt", 174, 28),
  force: call(8, "rm -f force-delete.txt", 225, 25),
  multi: call(9, "rm multi-a.txt multi-b.txt", 197, 28),
  quoted: call(10, 'rm "file with spaces.txt"', 208, 27),
  move: call(11, "mv rename.txt renamed.txt", 200, 26),
  copy: call(12, "cp copy.txt copied.txt", 227, 30),
  overwrite: call(13, "cp copy.txt overwrite.txt", 212, 29),
  recreate: call(18, "rm recreate.txt", 188, 24),
  gitRemove: call(25, "git rm -f git-delete.txt", 203, 44, "rm 'git-delete.txt'\n"),
  gitMove: call(26, "git mv git-rename.txt git-renamed.txt", 272, 41),
  missing: call(29, "rm -f missing.txt", 179, 14),
  failed: call(30, "rm missing.txt", 118, 24, "rm: missing.txt: No such file or directory\n", 1),
  conditional: call(31, "rm missing.txt || true", 189, 15, "rm: missing.txt: No such file or directory\n"),
  listing: call(33, "ls -la", 174, 21, listing),
}
