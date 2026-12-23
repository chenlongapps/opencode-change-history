import { generateSyntax } from "@opencode/theme/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import type { RecordedChange } from "../core/types"
import { hasHunks, leftClick, pathLabel, tint, visible, type PaneProps } from "./presentation"

// OpenTUI's built-in parsers; unsupported types still get the native Diff colors.
const filetypes = new Map([
  ["js", "javascript"], ["jsx", "javascriptreact"], ["mjs", "javascript"], ["cjs", "javascript"],
  ["ts", "typescript"], ["tsx", "typescriptreact"], ["mts", "typescript"], ["cts", "typescript"],
  ["md", "markdown"], ["markdown", "markdown"], ["zig", "zig"],
])

const cellWidth = (line: string) => Bun.stringWidth(line.replaceAll("\t", "    "))
const longestLine = (text: string) => text.split("\n").reduce((width, line) => Math.max(width, cellWidth(line)), 0)

function patchWidth(patch: string, numbered: boolean) {
  let code = 0
  let digits = 1
  let inHunk = false
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      inHunk = true
      const [, oldStart, oldLength = "1", newStart, newLength = "1"] = hunk
      digits = Math.max(digits, String(Math.max(Number(oldStart) + Number(oldLength) - 1,
        Number(newStart) + Number(newLength) - 1)).length)
    } else if (inHunk && /^[ +\-]/.test(line)) {
      code = Math.max(code, cellWidth(line.slice(1)))
    }
  }
  // OpenTUI's default gutter has two padding cells and two sign cells.
  return code + 4 + (numbered ? digits : 0)
}

export function DiffView(props: PaneProps & {
  change: RecordedChange
  directory: string
  scrollRef: (scroll: ScrollBoxRenderable) => void
}) {
  const theme = () => props.context.theme
  const horizontalThumb = createMemo(() => {
    const dialog = theme().surface("dialog")
    return tint(dialog.background.base, dialog.scrollbar.base, props.focused ? 0.8 : 0.55)
  })
  const [width, setWidth] = createSignal(0)
  const syntax = createMemo(() => {
    const style = generateSyntax(theme(), props.context.renderer.nativeScene)
    onCleanup(() => { void props.context.renderer.idle().then(() => style.destroy()) })
    return style
  })
  const filetype = createMemo(() => filetypes.get(props.change.path.split(".").at(-1)?.toLowerCase() ?? ""))
  let scroll: ScrollBoxRenderable | undefined

  const changeID = createMemo(() => props.change.id)
  createEffect(on(changeID, () => scroll?.scrollTo({ x: 0, y: 0 }), { defer: true }))
  const page = (step: number) => scroll?.scrollBy(step, "viewport")
  props.context.keymap.layer(() => ({
    mode: "modal",
    enabled: () => props.focused,
    priority: 10,
    commands: [
      { bind: "up", run: () => scroll?.scrollBy({ x: 0, y: -1 }) },
      { bind: "down", run: () => scroll?.scrollBy({ x: 0, y: 1 }) },
      { bind: "left", run: () => scroll?.scrollBy({ x: -4, y: 0 }) },
      { bind: "right", run: () => scroll?.scrollBy({ x: 4, y: 0 }) },
      { bind: "pageup", run: () => page(-1) },
      { bind: "pagedown", run: () => page(1) },
      { bind: "home", run: () => { if (scroll) scroll.scrollTop = 0 } },
      { bind: "end", run: () => { if (scroll) scroll.scrollTop = scroll.scrollHeight } },
    ],
  }))

  const notice = (message: () => string) => (
    <text width={width()} flexShrink={0} fg={theme().text.muted}>{message()}</text>
  )
  function Patch(patch: { text: string; partial?: boolean }) {
    const diff = createMemo(() => visible(patch.text))
    const cells = createMemo(() => patchWidth(diff(), !patch.partial))
    return (
      <diff diff={diff()} view="unified" showLineNumbers={!patch.partial} wrapMode="none"
        flexShrink={0} width={Math.max(width(), cells())}
        fg={theme().text.base} filetype={filetype()} syntaxStyle={syntax()}
        addedBg={theme().diff.background.added}
        removedBg={theme().diff.background.removed}
        contextBg={theme().diff.background.context}
        addedSignColor={theme().diff.highlight.added}
        removedSignColor={theme().diff.highlight.removed}
        lineNumberFg={theme().diff.lineNumber.text}
        lineNumberBg={theme().diff.background.context}
        addedLineNumberBg={theme().diff.lineNumber.background.added}
        removedLineNumberBg={theme().diff.lineNumber.background.removed}
      />
    )
  }

  return (
    <scrollbox flexGrow={1} minHeight={0} minWidth={0} scrollX scrollY focusable={false}
      onMouseDown={leftClick(props.focus)}
      scrollbarOptions={{ trackOptions: { foregroundColor: theme().scrollbar.base } }}
      horizontalScrollbarOptions={{ trackOptions: { foregroundColor: horizontalThumb() } }}
      ref={(node) => {
        scroll = node
        props.scrollRef(node)
        node.viewport.onSizeChange = () => setWidth(node.viewport.width)
      }}>
      <Show when={props.change.previousPath}>
        {(path) => notice(() => `Moved from ${pathLabel(path(), props.directory)}`)}
      </Show>
      <Show when={props.change.note}>
        {(note) => notice(() => visible(note()))}
      </Show>
      <Show when={props.change.diffQuality === "reconstructed" && hasHunks(props.change)}>
        {notice(() => "Reconstructed from recorded session content · not a native Diff.")}
      </Show>
      <Show when={props.change.diffQuality === "full" && hasHunks(props.change)}>
        {notice(() => props.change.kind === "added"
          ? "New file · complete written content."
          : "Full file write · complete written content, not a comparison with the previous file.")}
      </Show>
      <Switch>
        <Match when={props.change.source === "inferred"}>
          <Show when={props.change.incomplete}>
            {notice(() => props.change.reason === "diff_budget_exceeded" ? "Comparison exceeded the Diff budget."
              : props.change.kind === "write" ? "Previous destination state unavailable."
              : "File content unavailable.")}
          </Show>
          <Show when={!props.change.incomplete && !props.change.fragments?.length && !props.change.previousPath}>
            {notice(() => props.change.kind === "deleted" ? "Empty file."
              : props.change.kind === "added" ? "Line count based on recorded source content."
              : "Line counts based on previously recorded source and destination content.")}
          </Show>
          <For each={props.change.fragments}>{(fragment) => <Patch text={fragment} partial />}</For>
        </Match>
        <Match when={props.change.noChanges}>
          {notice(() => props.change.diffQuality === "full" ? "Empty file write" : "No Changes")}
        </Match>
        <Match when={hasHunks(props.change) && props.change.diff}>
          {(patch) => <Patch text={patch()} />}
        </Match>
        <Match when={props.change.diffQuality === "recorded"}>
          {notice(() => "The recorded Diff has no textual hunks.")}
        </Match>
        <Match when={props.change.diffQuality === "reconstructed"}>
          {notice(() => "The reconstructed Diff has no textual hunks.")}
        </Match>
        <Match when={props.change.diffQuality === "full"}>
          {notice(() => "The full-write record has no textual content.")}
        </Match>
        <Match when={props.change.fragments?.length}>
          {notice(() => "Preview from tool input · positions and changes are unverified.")}
          <For each={props.change.fragments}>
            {(fragment) => <Patch text={fragment} partial />}
          </For>
        </Match>
        <Match when={props.change.diff}>
          {(raw) => (
            <>
              {notice(() => "The recorded Diff is incomplete.")}
              <text wrapMode="none" flexShrink={0} fg={theme().text.base}
                width={Math.max(width(), longestLine(visible(raw())))}>{visible(raw())}</text>
            </>
          )}
        </Match>
        <Match when={true}>
          {notice(() => "No Diff was recorded for this edit.")}
        </Match>
      </Switch>
    </scrollbox>
  )
}
