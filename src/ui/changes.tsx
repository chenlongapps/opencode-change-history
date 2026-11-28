import { useTerminalDimensions } from "@opentui/solid"
import type { ScrollBoxRenderable } from "@opentui/core"
import { batch, createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { FileHistory, History } from "../core/types"
import { createExplorer, Explorer, sortFiles } from "./explorer"
import { DiffView } from "./diff-view"
import { HistoryNav } from "./history-nav"
import {
  Counts, countLabels, countsWidth, HistoryStatus, KeyHints, leftClick, pathLabel, pathTail, Summary, Totals, useHistory,
  type Context, type Hint, type HistoryProps,
} from "./presentation"

function Ratio(props: { context: Context; history: History }) {
  const theme = () => props.context.theme
  const size = 12
  const known = () => props.history.additions + props.history.deletions
  const unknown = () => props.history.unknownAdditions || props.history.unknownDeletions
  const addedCells = () => {
    if (!props.history.additions) return 0
    if (!props.history.deletions) return size
    return Math.max(1, Math.min(size - 1, Math.round(size * props.history.additions / known())))
  }
  return (
    <box flexDirection="row" gap={1}>
      <Show when={known()} fallback={<text fg={theme().border.base}>{"─".repeat(size)}</text>}>
        <text wrapMode="none" selectable={false}>
          <span style={{ fg: theme().diff.highlight.added }}>{"━".repeat(addedCells())}</span>
          <span style={{ fg: theme().diff.highlight.removed }}>{"━".repeat(size - addedCells())}</span>
        </text>
      </Show>
      <Show when={unknown() && known()}>
        <text fg={theme().text.muted}>Known lines</text>
      </Show>
    </box>
  )
}

export function ChangesSidebar(props: HistoryProps & { open: (path?: string) => void; shortcut: string }) {
  const theme = () => props.context.theme
  const ready = useHistory(() => props.state)
  const history = () => ready()?.history
  const recent = createMemo(() => {
    const value = ready()
    return value ? sortFiles(value.history.files, "Recent", value.directory).slice(0, 6) : []
  })
  const [width, setWidth] = createSignal(30)
  return (
    <box gap={1} onSizeChange={function () { setWidth(this.width) }}>
      <box>
        <box flexDirection="row" justifyContent="space-between" onMouseUp={leftClick(() => props.open())}>
          <text fg={theme().text.base} selectable={false}><b>Changes</b></text>
          <Show when={ready()}>
            {(value) => <text fg={theme().text.muted}>{value().history.files.length}</text>}
          </Show>
        </box>
        <Show when={history()?.files.length ? history() : undefined}>
          {(history) => (
            <>
              <Totals context={props.context} stats={history()} />
              <Ratio context={props.context} history={history()} />
            </>
          )}
        </Show>
        <HistoryStatus context={props.context} state={props.state} history={history()} />
      </box>
      <Show when={recent().length}>
        <box>
          <For each={recent()}>
            {(file) => {
              const [hover, setHover] = createSignal(false)
              const counts = countLabels(file)
              const name = createMemo(() => {
                 const cells = countsWidth(counts)
                 const budget = width() - cells - Number(cells > 0)
                return pathTail(pathLabel(file.path, ready()?.directory ?? ""), budget)
              })
              const split = () => name().lastIndexOf("/") + 1
              return (
                <box flexDirection="row" justifyContent="space-between" gap={1} height={1}
                  backgroundColor={hover() ? theme().background.raised.high : undefined}
                  onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                  onMouseUp={leftClick(() => props.open(file.path))}>
                  <text flexShrink={1} minWidth={0} wrapMode="none" selectable={false} fg={theme().text.base}>
                    <span style={{ fg: theme().text.muted }}>{name().slice(0, split())}</span>{name().slice(split())}
                  </text>
                   <Show when={countsWidth(counts)}><Counts context={props.context} stats={file} /></Show>
                </box>
              )
            }}
          </For>
        </box>
      </Show>
      <KeyHints context={props.context} items={[[props.shortcut, "Full history ›", () => props.open()]]} />
    </box>
  )
}

const noFiles: readonly FileHistory[] = []
const panes = ["files", "history", "diff"] as const
type Pane = (typeof panes)[number]

export function ChangesDialog(props: HistoryProps & { request?: { path: string }; close: () => void; refresh: () => void }) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const height = () => Math.max(1, dimensions().height - Math.max(2, Math.floor(dimensions().height / 6)))
  const [width, setWidth] = createSignal(0)
  const wide = () => width() >= 74
  const [detailWidth, setDetailWidth] = createSignal(0)
  const ready = useHistory(() => props.state, true)
  const history = () => ready()?.history
  const files = () => history()?.files ?? noFiles
  const directory = () => ready()?.directory ?? ""
  const model = createExplorer(files, directory)
  const [path, setPath] = createSignal<string>()
  const [pane, setPane] = createSignal<Pane>()
  const [reveal, setReveal] = createSignal<{ path: string }>()
  const [selection, setSelection] = createSignal<{ path: string; id: string }>()
  const file = createMemo(() => files().find((item) => item.path === path()))
  const selected = createMemo(() => {
    const current = file()
    if (!current) return -1
    const saved = selection()
    const index = saved?.path === current.path ? current.changes.findIndex((change) => change.id === saved.id) : -1
    return index >= 0 ? index : current.changes.length - 1
  })
  const change = () => file()?.changes[selected()]
  const focused = () => file() ? pane() ?? (wide() ? "files" : "history") : "files"
  const focusFiles = () => setPane("files")
  const focusHistory = () => setPane("history")
  const focusDiff = () => setPane("diff")
  let diffScroll: ScrollBoxRenderable | undefined

  function preview(next: string | undefined) {
    if (next === path()) return
    batch(() => {
      setPath(next)
      setSelection(undefined)
    })
  }

  function open(next: string) {
    preview(next)
    if (!wide()) focusHistory()
  }

  createEffect(on(files, (current) => {
    if (current.some((file) => file.path === path())) return
    const next = model.defaultPath()
    batch(() => {
      if (next) model.reveal(next, false)
      preview(next)
    })
  }))

  createEffect(on([() => props.request, files], ([request, current]) => {
    if (!request || reveal() === request || !current.some((file) => file.path === request.path)) return
    batch(() => {
      model.reveal(request.path)
      setReveal(request)
      preview(request.path)
      focusHistory()
    })
  }))

  function switchPane(step: number) {
    if (!file()) return
    setPane(panes[(panes.indexOf(focused()) + step + panes.length) % panes.length])
  }

  function selectEdit(index: number) {
    const current = file()
    const next = current?.changes[index]
    if (current && next) setSelection({ path: current.path, id: next.id })
  }

  // Remember even the implicit latest choice so a refresh can preserve that record.
  createEffect(() => {
    const current = change()
    if (current && selection()?.id !== current.id) setSelection({ path: current.path, id: current.id })
  })

  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      { bind: "tab", run: () => switchPane(1) },
      { bind: "shift+tab", run: () => switchPane(-1) },
      { bind: "r", run: () => props.refresh() },
    ],
  }))

  const hints = (): Hint[] => {
    const label = props.state.status === "loading" && history() ? "Refreshing…" : "Refresh"
    const compact = width() < 48
    const items: Hint[] = [["r", compact ? "" : label, props.refresh]]
    if (!file()) return items
    items.unshift(["Tab", compact ? "" : "Focus", () => switchPane(1)])
    if (focused() === "diff") items.unshift(["↑↓/←→", compact ? "" : "Pan", focusDiff])
    else {
      if (wide() || focused() === "history") items.unshift(["←→", "History", focusHistory])
      if (wide() || focused() === "files") items.unshift(["↑↓", "Files", focusFiles])
      if (!wide() && focused() === "files" && width() >= 30) items.splice(1, 0, ["Enter", "Open"])
    }
    if (width() >= 62) items.push(["PgUp/PgDn", "Scroll"])
    return items
  }

  return (
    <box width="100%" height={height()} paddingX={dimensions().width >= 60 ? 3 : 1}
      paddingBottom={height() >= 16 ? 1 : 0} gap={height() >= 16 ? 1 : 0} overflow="hidden">
      <box flexShrink={0}>
        <box flexDirection="row" justifyContent="space-between">
          <text minWidth={0} flexShrink={1} wrapMode="none" truncate fg={theme().text.base}><b>Change history</b></text>
          <text flexShrink={0} fg={theme().text.muted} selectable={false} onMouseUp={leftClick(props.close)}>esc</text>
        </box>
        <Show when={history()}>
          {(summary) => <Summary context={props.context} stats={summary()} files={summary().files.length} width={width()} />}
        </Show>
        <HistoryStatus context={props.context} state={props.state} history={history()} compact />
      </box>
      <box flexGrow={1} minHeight={0} flexDirection="row" gap={2} overflow="hidden"
        onSizeChange={function () { setWidth(this.width) }}>
        {/* Keep both scrollboxes mounted when navigating the single-column view. */}
        <box position={wide() ? "relative" : "absolute"} left={0} top={0} overflow="hidden"
          width={wide() ? Math.floor(width() / 3) : "100%"} height="100%" flexShrink={0}
          visible={wide() || focused() === "files"}>
          <Explorer context={props.context} model={model} activePath={file()?.path}
            focused={focused() === "files"} focus={focusFiles} open={open} preview={preview} />
        </box>
        <box position={wide() ? "relative" : "absolute"} left={0} top={0} width={wide() ? undefined : "100%"}
          height="100%" flexGrow={1} minWidth={0} overflow="hidden" visible={wide() || focused() !== "files"}
          onSizeChange={function () { setDetailWidth(this.width) }}>
          <Show when={file()}>
            {(current) => (
              <box flexShrink={0} overflow="hidden">
                <box flexDirection="row" justifyContent="space-between" height={1} gap={1}>
                  <text flexGrow={1} minWidth={0} wrapMode="none" fg={theme().text.base}>
                    <b>{pathTail(pathLabel(current().path, directory()), detailWidth() - (wide() ? 0 : 8))}</b>
                  </text>
                  <Show when={!wide()}>
                    <text flexShrink={0} wrapMode="none" selectable={false} fg={theme().text.feedback.info.base}
                      onMouseUp={leftClick(focusFiles)}>‹ Files</text>
                  </Show>
                </box>
                <Summary context={props.context} stats={current()} width={detailWidth()} />
              </box>
            )}
          </Show>
          <Show when={change()}>
            {(record) => (
              <>
                <HistoryNav context={props.context} change={record()} selected={selected()} count={file()!.changes.length}
                  select={selectEdit} page={(delta) => diffScroll?.scrollBy(delta, "viewport")}
                  focused={focused() === "history"} focus={focusHistory} />
                <box flexGrow={1} minHeight={0} overflow="hidden" border={["top"]}
                  borderColor={focused() === "diff" ? theme().text.feedback.info.base : theme().border.base}>
                  <DiffView context={props.context} change={record()} directory={directory()}
                    focused={focused() === "diff"} focus={focusDiff} scrollRef={(node) => { diffScroll = node }} />
                </box>
              </>
            )}
          </Show>
        </box>
      </box>
      <Show when={height() >= 9}>
        <KeyHints context={props.context} items={hints()} singleLine />
      </Show>
    </box>
  )
}
