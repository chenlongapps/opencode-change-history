import type { SessionMessageInfo } from "@opencode/client"
import { assistant, completed, user } from "./messages"

// Captured from an OpenCode v2.4.2 session. The user planned eight steps, but step 5
// (`patch` / `apply_patch`) was never invoked because the tool was unavailable.
// Seven completed file-changing tool calls were therefore recorded:
// create, edit, overwrite, edit, same-content overwrite, clear and rewrite.
export const plannedSteps = 8
export const executedSteps = 7
export const skippedStep = {
  step: 5,
  tool: "patch/apply_patch",
  reason: "The tool was unavailable, so no tool call or session record exists.",
}

const path = "/work/change-history-test.txt"
const relative = "change-history-test.txt"
const edited = (oldString: string, newString: string) => ({ path, oldString, newString })
const patch = (body: string, additions: number, deletions: number) => ({
  files: [{ file: relative, status: "modified", patch: body, additions, deletions }],
  truncated: false,
})

export const writeOverwriteMessages: SessionMessageInfo[] = [
  user("msg_plan"),
  assistant("msg_1", completed("call_create", "write",
    { path, content: "Alpha\nBeta\nGamma\nDelta\nEpsilon" },
    `Created file successfully: ${relative}`, { truncated: false })),
  assistant("msg_2", completed("call_edit_1", "edit",
    edited("Beta", "Beta Updated"),
    `Edited ${relative} (1 replacement)`,
    patch(`Index: ${relative}\n${"=".repeat(67)}\n--- ${relative}\n+++ ${relative}\n@@ -1,5 +1,5 @@\n Alpha\n-Beta\n+Beta Updated\n Gamma\n Delta\n Epsilon\n\\ No newline at end of file\n`, 1, 1))),
  assistant("msg_3", completed("call_overwrite", "write",
    { path, content: "Alpha\nBeta Updated\nDelta\nEpsilon\nZeta\nEta" },
    `Wrote file successfully: ${relative}`, { truncated: false })),
  assistant("msg_4", completed("call_edit_2", "edit",
    edited("Beta Updated\nDelta\nEpsilon", "Beta Updated\nEpsilon"),
    `Edited ${relative} (1 replacement)`,
    patch(`Index: ${relative}\n${"=".repeat(67)}\n--- ${relative}\n+++ ${relative}\n@@ -1,6 +1,5 @@\n Alpha\n Beta Updated\n-Delta\n Epsilon\n Zeta\n Eta\n\\ No newline at end of file\n`, 0, 1))),
  assistant("msg_6", completed("call_same", "write",
    { path, content: "Alpha\nBeta Updated\nEpsilon\nZeta\nEta" },
    `Wrote file successfully: ${relative}`, { truncated: false })),
  assistant("msg_7", completed("call_clear", "write",
    { path, content: "" },
    `Wrote file successfully: ${relative}`, { truncated: false })),
  assistant("msg_8", completed("call_rewrite", "write",
    { path, content: [
      "Line 01: The quick brown fox jumps over the lazy dog",
      "Line 02: Pack my box with five dozen liquor jugs",
      "Line 03: How vexingly quick daft zebras jump",
      "Line 04: Sphinx of black quartz, judge my vow",
      "Line 05: Two driven jocks help fax my big quiz",
      "Line 06: The five boxing wizards jump quickly",
      "Line 07: Jackdaws love my big sphinx of quartz",
      "Line 08: Bright vixens jump; dozy fowl quack",
      "Line 09: Quick zephyrs blow, vexing daft Jim",
      "Line 10: Watch Jeopardy, Alex Trebek's fun TV quiz game",
    ].join("\n") },
    `Wrote file successfully: ${relative}`, { truncated: false })),
]