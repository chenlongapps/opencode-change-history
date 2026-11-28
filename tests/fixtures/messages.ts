import type { FileDiffInfo, JsonValue, SessionMessageAssistant, SessionMessageAssistantTool, SessionMessageUser } from "@opencode/client"

// The public v2.4.2 message projection uses epoch milliseconds and completed content arrays.
// Metadata below follows core/src/tool/plugin/{edit,patch,write,file-diff}.ts; paths and text are fixture data.
export const time = 1_790_000_000_000

export function completed(
  id: string,
  name: string,
  input: Record<string, JsonValue>,
  text: string,
  metadata?: Extract<SessionMessageAssistantTool["state"], { status: "completed" }>["metadata"],
): SessionMessageAssistantTool {
  return {
    type: "tool",
    id,
    name,
    executed: false,
    time: { created: time, ran: time + 1, completed: time + 2 },
    state: { status: "completed", input, content: [{ type: "text", text }], metadata },
  }
}

export function assistant(id: string, ...content: SessionMessageAssistant["content"]): SessionMessageAssistant {
  return { id, type: "assistant", agent: "build", model: { providerID: "openai", id: "test" }, time: { created: time }, content }
}

export function user(id: string): SessionMessageUser {
  return { id, type: "user", text: "Update the sample files.", time: { created: time } }
}

export function changed(file: string): FileDiffInfo {
  return {
    file,
    status: "modified",
    patch: `Index: ${file}\n${"=".repeat(67)}\n--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-const timeout = 3000\n+const timeout = 5000\n`,
    additions: 1,
    deletions: 1,
  }
}

export function edit(id = "call_edit", path = "src/main.ts") {
  return completed(id, "edit", { path, oldString: "3000", newString: "5000" }, `Edited ${path} (1 replacement)`, {
    files: [changed(path)],
  })
}
