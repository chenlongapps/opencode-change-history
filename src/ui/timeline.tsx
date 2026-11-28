import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { PanelInput } from "@opencode/plugin/tui/context"
import type { FileHistory, History, RecordedChange } from "../core/types"
import {
  Counts, HistoryStatus, inline, KeyHints, leftClick, pathLabel, pathTail, Totals, visible,
  type Context, type Hint, type HistoryProps,
} from "./presentation"

const clock = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" })

function Patch(props: { context: Context; diff: string; partial?: boolean }) {
  const theme = () => props.context.theme
  return (
    <diff
      diff={visible(props.diff)}
      view="unified"
      showLineNumbers={!props.partial}
      wrapMode="char"
      flexShrink={0}
      width="100%"
      fg={theme().text.base}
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

const hasHunks = (change: RecordedChange) => change.diffQuality === "recorded" && !!change.diff?.match(/^@@ /m)

function recordStatus(change: RecordedChange) {
  if (change.diffQuality === "partial") return "Partial preview"
  if (change.diffQuality === "missing") return change.diff ? "Incomplete Diff" : "No Diff"
  if (!hasHunks(change)) return "No textual Diff"
  if (change.incomplete) return "Incomplete counts"
  if (change.kind === "added") return "Created"
  if (change.kind === "deleted") return "Deleted"
  if (change.kind === "moved") return "Moved"
}

function RecordDiff(props: { context: Context; change: RecordedChange; directory: string }) {
  const theme = () => props.context.theme
  return (
    <box border={["left"]} borderColor={theme().border.base} paddingLeft={1} paddingY={1} flexShrink={0}>
      <Show when={props.change.previousPath}>
        {(path) => <text fg={theme().text.muted}>Moved from {pathLabel(path(), props.directory)}</text>}
      </Show>
      <Show when={props.change.note}>
        {(note) => <text fg={theme().text.muted}>{visible(note())}</text>}
      </Show>
      <Switch>
        <Match when={hasHunks(props.change) && props.change.diff}>
          {(patch) => <Patch context={props.context} diff={patch()} />}
        </Match>
        <Match when={props.change.diffQuality === "recorded"}>
          <text fg={theme().text.muted}>The recorded Diff has no textual hunks.</text>
        </Match>
        <Match when={props.change.fragments?.length}>
          <text fg={theme().text.muted}>Preview from tool input · positions and changes are unverified.</text>
          <For each={props.change.fragments}>
            {(fragment) => <Patch context={props.context} diff={fragment} partial />}
          </For>
        </Match>
        <Match when={props.change.diff}>
          {(raw) => (
            <>
              <text fg={theme().text.muted}>The recorded Diff is incomplete.</text>
              <text fg={theme().text.base}>{visible(raw())}</text>
            </>
          )}
        </Match>
        <Match when={true}>
          <text fg={theme().text.muted}>No Diff was recorded for this edit.</text>
        </Match>
      </Switch>
    </box>
  )
}

export function FileTimeline(props: HistoryProps & {
  file: FileHistory
  directory: string
  history: History
  panel: PanelInput
  back: () => void
  actions: readonly Hint[]
}) {
  const theme = () => props.context.theme
  const width = () => Math.max(1, Math.min(116, props.panel.width - 3))
  const path = () => pathLabel(props.file.path, props.directory)
  const parent = () => path().slice(0, path().lastIndexOf("/") + 1).replace(/\/$/, "")
  const filename = () => path().slice(path().lastIndexOf("/") + 1) || path()
  const records = createMemo(() => new Map(props.file.changes.map((change, index) =>
    [change.id, { change, number: index + 1 }] as const).reverse()))
  const ids = createMemo(() => [...records().keys()])
  const [selection, setSelection] = createSignal(ids()[0])
  const [expanded, setExpanded] = createSignal(new Set<string>())
  const selected = () => records().has(selection() ?? "") ? selection() : ids()[0]
  let scroll: ScrollBoxRenderable | undefined

  function select(id: string) {
    setSelection(id)
    scroll?.scrollChildIntoView(id)
  }

  function move(delta: number) {
    const index = ids().indexOf(selected() ?? "")
    const id = ids()[Math.max(0, Math.min(ids().length - 1, index + delta))]
    if (id !== undefined) select(id)
  }

  function toggle(id = selected()) {
    if (id === undefined) return
    setSelection(id)
    const opening = !expanded().has(id)
    setExpanded((current) => {
      const next = new Set(current)
      if (opening) next.add(id)
      else next.delete(id)
      return next
    })
    if (scroll) {
      const inset = opening ? Math.max(0, Math.min(4, Math.floor((scroll.viewport.height - 3) / 2))) : 0
      scroll.scrollChildIntoView(id, { inset })
    }
  }

  props.context.keymap.layer(() => ({
    enabled: () => props.panel.focused,
    priority: 10,
    commands: [
      { bind: "up", run: () => move(-1) },
      { bind: "down", run: () => move(1) },
      { bind: "enter", run: () => toggle() },
      { bind: "escape", run: props.back },
      { bind: "left", run: props.back },
      { bind: "pageup", run: () => scroll?.scrollBy(-1, "viewport") },
      { bind: "pagedown", run: () => scroll?.scrollBy(1, "viewport") },
    ],
  }))

  return (
    <box width="100%" maxWidth={116} minHeight={0} flexGrow={1}>
      <box paddingBottom={1} flexShrink={0}>
        <box flexDirection="row" gap={1}>
          <text fg={theme().text.feedback.info.base} selectable={false} flexShrink={0}
            onMouseUp={leftClick(props.back)}>‹ Changes</text>
          <Show when={parent()}>
            {(directory) => (
              <text fg={theme().text.muted} minWidth={0} wrapMode="none">{`/ ${pathTail(directory(), width() - 13)}`}</text>
            )}
          </Show>
        </box>
        <text fg={theme().text.base} wrapMode="none"><b>{pathTail(filename(), width())}</b></text>
        <Totals context={props.context} stats={props.file} />
        <HistoryStatus context={props.context} state={props.state} history={props.history} incomplete={props.file.incomplete} />
      </box>
      <scrollbox flexGrow={1} minHeight={0} scrollX={false} ref={(node) => { scroll = node }}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ trackOptions: { foregroundColor: theme().scrollbar.base } }}>
        <For each={ids()}>
          {(id, index) => {
            const initial = records().get(id)!
            const record = () => records().get(id) ?? initial
            const change = () => record().change
            const isSelected = () => id === selected()
            const isExpanded = () => expanded().has(id)
            const [hover, setHover] = createSignal(false)
            const stats = createMemo(() => ({
              additions: change().additions ?? 0,
              deletions: change().deletions ?? 0,
              unknownAdditions: Number(change().additions === undefined),
              unknownDeletions: Number(change().deletions === undefined),
            }))
            return (
              <box flexShrink={0} paddingRight={1}>
                <box id={id}
                  backgroundColor={isSelected() ? theme().background.raised.base : hover() ? theme().background.raised.high : undefined}
                  onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                  onMouseUp={leftClick(() => {
                    props.panel.focus()
                    toggle(id)
                  })}>
                  <box flexDirection="row" gap={1} paddingRight={1}>
                    <text width={1} flexShrink={0} selectable={false}
                      fg={isSelected() && props.panel.focused ? theme().text.feedback.info.base : theme().text.muted}>
                      {isSelected() ? "●" : "○"}
                    </text>
                    <text flexGrow={1} minWidth={0} flexShrink={1} wrapMode="none" truncate selectable={false}
                      fg={theme().text.base}>
                      {isExpanded() ? "▾ " : "▸ "}<span style={{ fg: theme().text.muted }}>#{record().number}</span>{` ${inline(change().tool)}`}
                    </text>
                    <Counts context={props.context} stats={stats()} />
                  </box>
                  <box border={["left"]} borderColor={theme().border.base} paddingLeft={1} paddingRight={1}
                    flexDirection="row" flexWrap="wrap" columnGap={2}>
                    <text fg={theme().text.muted}>{change().timeSource === "start" ? "Started " : ""}{clock.format(change().time)}</text>
                    <text fg={theme().text.muted}>{change().turn === undefined ? "Turn ?" : `Turn ${change().turn}`}</text>
                    <Show when={recordStatus(change())}>
                      {(status) => <text fg={theme().text.muted}>{status()}</text>}
                    </Show>
                  </box>
                </box>
                <Show when={isExpanded()}>
                  <RecordDiff context={props.context} change={change()} directory={props.directory} />
                </Show>
                <Show when={index() + 1 < ids().length}>
                  <box border={["left"]} borderColor={theme().border.base} height={1} flexShrink={0} />
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
      <box paddingTop={1} flexShrink={0}>
        <KeyHints context={props.context} items={[
          ["↑↓", "Select"], ["Enter", "Diff"], ["PgUp/PgDn", "Scroll"],
          ["Esc", "Back", props.back], ...props.actions,
        ]} />
      </box>
    </box>
  )
}
