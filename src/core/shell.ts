import type { Change } from "./types"

/** Only literal arguments of a single simple command. Never expand or run anything. */
function words(command: string): string[] | undefined {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(command)) return
  const args: string[] = []
  let word = ""
  let started = false
  let quote = ""
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (!quote && (ch === " " || ch === "\t")) {
      if (started) args.push(word)
      started = false
      word = ""
      continue
    }
    started = true
    if (ch === quote) quote = ""
    else if (quote === "'") word += ch
    else if (ch === "\\") {
      const next = command[++i]
      if (!next) return
      if (quote && !'\\$"`'.includes(next)) word += "\\"
      word += next
    } else if (ch === "$" || ch === "`") return
    else if (quote) word += ch
    else if (ch === "'" || ch === '"') quote = ch
    else if (";&|<>()*?[]{}~!#".includes(ch)) return
    else word += ch
  }
  if (quote) return
  if (started) args.push(word)
  return args
}

export interface ShellCandidate {
  path: string
  from?: string
  workdir?: string
  operation: "rm" | "mv" | "cp"
  /** Forced deletion can succeed even when the file is missing. */
  needsFile?: boolean
  /** -T or a verbose result establishes the exact destination. */
  literalTarget?: boolean
}

const flags = {
  rm: "fv", mv: "fvT", cp: "fvpT", "git rm": "fq", "git mv": "fv",
}
const long = new Map([["--force", "f"], ["--verbose", "v"], ["--quiet", "q"], ["--no-target-directory", "T"]])

function operand(path: string) {
  return path !== "" && !path.includes("\\") && !path.includes(":") &&
    !path.startsWith("//") && !/(^|\/)\.{0,2}$/.test(path) && !/[\x00-\x1f\x7f]/.test(path)
}

// Only a plain long listing of the current directory can supply positive
// regular-file evidence. Never infer absence, contents or changes from ls.
function listedFiles(text: string): string[] | undefined {
  const [header, ...rows] = text.replace(/\r?\n$/, "").split(/\r?\n/)
  if (!/^total +\d+$/.test(header)) return
  const files: string[] = []
  for (const row of rows) {
    const entry = /^([-d])[rwxstST-]{9}[@+.]? +\d+ +\S+ +\S+ +\d+ +[A-Za-z]{3} +\d{1,2} +(?:\d{2}:\d{2}|\d{4}) ([^/\x00-\x1f]+)$/.exec(row)
    if (!entry) return
    if (entry[1] === "-" && operand(entry[2])) files.push(entry[2])
  }
  return files
}

type ShellResult =
  | { reason: string }
  | { candidates: ShellCandidate[] }
  | { files: string[]; workdir?: string }

// V2 core/src/tool/plugin/shell.ts and shell/result.ts expose metadata.exit
// on the transcript. exitCode belongs to Code Mode's structured output.
export function parseShell(
  input: Readonly<Record<string, unknown>>,
  metadata: Readonly<Record<string, unknown>>,
  content: readonly { readonly type: string; readonly text?: string }[],
): ShellResult {
  if (metadata.signal != null || metadata.killed || metadata.timeout || metadata.error) return { reason: "interrupted" }
  if (metadata.shellID != null || (metadata.status !== undefined && metadata.status !== "completed")) {
    return { reason: "not_final" }
  }
  if (typeof metadata.exit !== "number") return { reason: "exit_unknown" }
  if (metadata.exit !== 0) return { reason: "nonzero_exit" }
  if (metadata.truncated) return { reason: "truncated_output" }
  const { command, workdir } = input
  if (typeof command !== "string") return { reason: "missing_command" }
  if (workdir !== undefined && (typeof workdir !== "string" || !workdir ||
      workdir.startsWith("~") || /[\\:\x00-\x1f]/.test(workdir))) return { reason: "invalid_workdir" }
  const args = words(command)
  if (!args?.length) return { reason: "unsafe_syntax" }
  if (content.some((part) => part.type !== "text" || typeof part.text !== "string")) return { reason: "unexpected_content" }
  if (args[0] === "ls" && args.length === 2 && (args[1] === "-la" || args[1] === "-al")) {
    const files = content.length === 1 && listedFiles(content[0].text ?? "")
    return files ? { files, workdir } : { reason: "unverified_listing" }
  }
  const git = args[0] === "git"
  const op = args[git ? 1 : 0]
  if (op !== "rm" && op !== "mv" && (op !== "cp" || git)) return { reason: "unsupported_command" }
  const allowed = git ? flags[op === "mv" ? "git mv" : "git rm"] : flags[op]
  const paths: string[] = []
  let options = true
  let selected = ""
  for (const arg of args.slice(git ? 2 : 1)) {
    if (options && arg === "--") {
      options = false
    } else if (options && arg.startsWith("-")) {
      if (paths.length) return { reason: "option_after_path" }
      const short = arg.startsWith("--") ? long.get(arg) : arg.slice(1)
      if (!short || [...short].some((flag) => !allowed.includes(flag))) return { reason: "unsupported_option" }
      selected += short
    } else {
      // Git interprets pathspecs even after shell quoting and --.
      if (!operand(arg) || (git && /[*?\[\]]/.test(arg))) return { reason: "unsafe_operand" }
      paths.push(arg)
    }
  }
  const output = content.map((part) => part.text ?? "").join("\n").trimEnd()
  const cancelled = (text: string) => text.includes("<bash_metadata>") || text.includes("Command interrupted by the user") ||
    text.includes("User aborted the command") || text.includes("bash tool terminated command")
  if (cancelled(output) || (typeof metadata.output === "string" && cancelled(metadata.output))) return { reason: "interrupted" }
  const verbose = selected.includes("v")
  // A prompt declined on stdin can leave a successful exit without a change.
  // OpenCode 2.6.7 records this exact placeholder for silent successful
  // commands. It is not exit evidence: metadata.exit must already equal 0.
  const silent = !output || (content.length === 1 && (output === "(no output)" || output === "(no output, exit code 0)"))
  if (!verbose && !(git && op === "rm") && !silent) return { reason: "unexpected_output" }
  if (!paths.length) return { reason: "missing_operand" }
  if (op === "rm") {
    const lines = new Set(output.split(/\r?\n/))
    const candidates = [...new Set(paths)].flatMap((path): ShellCandidate[] => {
      if (verbose && !lines.has(`removed '${path}'`) && !lines.has(path)) return []
      const needsFile = git ? !lines.has(`rm '${path}'`) : selected.includes("f") && !verbose
      return [{ operation: op, path, workdir, needsFile }]
    })
    return candidates.length ? { candidates } : { reason: "verbose_mismatch" }
  }
  if (paths.length !== 2) return { reason: "ambiguous_operands" }
  if (paths[0] === paths[1]) return { reason: "same_path" }
  const [from, path] = paths
  const reported = verbose && (
    output === `${from} -> ${path}` || output === `'${from}' -> '${path}'` ||
    output === `renamed '${from}' -> '${path}'` || output === `Renaming ${from} to ${path}`
  )
  if (verbose && !reported) return { reason: "verbose_mismatch" }
  return { candidates: [{ operation: op, path, workdir, from, literalTarget: selected.includes("T") || reported }] }
}

export type Evidence = "file" | "absent" | "unknown"

/** Evaluate after cwd resolution, undo filtering and cross-session ordering. */
export function inferShell(candidate: ShellCandidate, target: Evidence, source: Evidence, fileAfter: boolean):
  { kind: Change["kind"] } | { reason: string } {
  if (candidate.operation === "rm") {
    if (target === "absent") return { reason: "already_absent" }
    if (candidate.needsFile && target !== "file") return { reason: "missing_file_evidence" }
    return { kind: "deleted" }
  }
  if (!candidate.literalTarget && target === "unknown" && !fileAfter) return { reason: "ambiguous_target" }
  if (candidate.operation === "mv") {
    // A directory can also be renamed. A known file at either end rules that out.
    if (source === "file" || target === "file" || fileAfter) return { kind: "moved" }
    return { reason: "unknown_source_type" }
  }
  // Non-recursive cp cannot copy a directory. Unknown prior existence is a write.
  return { kind: target === "file" ? "modified" : target === "absent" ? "added" : "write" }
}
