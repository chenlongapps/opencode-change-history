import { useTerminalDimensions } from "@opentui/solid"
import { MouseButton, type MouseEvent, type ScrollBoxRenderable } from "@opentui/core"
import { batch, createEffect, createMemo, createSignal, on, Show } from "solid-js"
import type { FileHistory } from "../core/types"
import { createExplorer, Explorer } from "./explorer"
import { DiffView } from "./diff-view"
import { HistoryNav } from "./history-nav"
import { clampTreeWidth, splitLayout } from "./layout"
import {
  Counts, countLabels, countsWidth, createHover, HistoryStatus, hoverColor, KeyHints, leftClick, middleEllipsis,
  pathLabel, plural, Summary, tint, useHistory, type Context, type Hint, type HistoryProps,
} from "./presentation"

const noFiles: readonly FileHistory[] = []
const panes = ["files", "history", "diff"] as const
type Pane = (typeof panes)[number]

const splitMemory = new WeakMap<object, number>()

function splitPreference(context: Context) {
  const memory = {
    get: () => splitMemory.get(context),
    set: (width: number) => { splitMemory.set(context, width) },
  }
  if (typeof context.storage?.store !== "function") return memory
  try {
    const [state, update] = context.storage.store<{ width: number }>("change-history.split", {
      initial: { width: 0 },
    })
    return {
      get: () => typeof state.width === "number" && state.width > 0 ? state.width : splitMemory.get(context),
      set: (width: number) => {
        splitMemory.set(context, width)
        void update((draft) => { draft.width = width }).catch(() => {})
      },
    }
  } catch {
    return memory
  }
}

function FileHeader(props: {
  context: Context; file: FileHistory; path: string; width: number; spaced: boolean; back?: () => void
}) {
  const theme = () => props.context.theme
  const backHover = createHover()
  const countsFormat = { hideZero: true, showUnknown: true } as const
  const layout = createMemo(() => {
    const { file, width } = props
    const label = plural(file.operations, "edit")
    const short = `${file.operations}e`
    const counts = countsWidth(countLabels(file, countsFormat))
    const partial = file.incomplete || file.partialDiffs ? "Partial" : file.reconstructed ? "Reconstructed" : ""
    const status = partial && width < short.length + partial.length + 7 ? "!" : partial
    const reserved = 1 + (status ? status.length + 1 : 0)
    const statsWidth = label.length + counts + reserved
    const back = props.back ? (width >= 14 ? "‹ Files" : "‹") : ""
    const backWidth = back ? back.length + 1 : 0
    const inline = Bun.stringWidth(props.path) + backWidth + statsWidth + 2 <= width
    const caption = inline || statsWidth <= width ? label : short
    return {
      inline, caption, status, back,
      pathWidth: width - backWidth - (inline ? statsWidth + 2 : 0),
      countWidth: Math.max(0, width - caption.length - reserved),
    }
  })

  return (
    <box flexShrink={0} flexDirection={layout().inline ? "row" : "column"} justifyContent="space-between"
      gap={layout().inline ? 2 : 0} marginBottom={props.spaced ? 1 : 0} overflow="hidden">
      <box flexDirection="row" justifyContent="space-between" height={1} minWidth={0} gap={1}>
        <text flexGrow={1} minWidth={0} wrapMode="none" fg={theme().text.base}>
          <b>{middleEllipsis(props.path, layout().pathWidth)}</b>
        </text>
        <Show when={props.back}>
          {(back) => <text flexShrink={0} wrapMode="none" selectable={false}
            fg={backHover.hovered() ? hoverColor(theme()) : theme().text.feedback.info.base}
            onMouseOver={backHover.onMouseOver} onMouseOut={backHover.onMouseOut}
            onMouseUp={leftClick(back())}>{layout().back}</text>}
        </Show>
      </box>
      <box flexDirection="row" height={1} gap={1} flexShrink={0} overflow="hidden">
        <text minWidth={0} wrapMode="none" truncate fg={theme().text.muted}>{layout().caption}</text>
        <Show when={layout().countWidth > 0}>
          <Counts context={props.context} stats={props.file} format={{ ...countsFormat, width: layout().countWidth }} />
        </Show>
        <Show when={layout().status}>
          <text flexShrink={0} wrapMode="none" fg={theme().text.feedback.warning.base}>{layout().status}</text>
        </Show>
      </box>
    </box>
  )
}

export function ChangesDialog(props: HistoryProps & { request?: { path: string }; close: () => void; refresh: () => void }) {
  const theme = () => props.context.theme
  const escHover = createHover()
  const divider = createMemo(() => {
    const { background, text } = theme().surface("dialog")
    return tint(background.base, text.base, 0.16)
  })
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
  const preference = splitPreference(props.context)
  const [manualWidth, setManualWidth] = createSignal<number>()
  const [draggingSplit, setDraggingSplit] = createSignal(false)
  const [hoveringSplit, setHoveringSplit] = createSignal(false)
  const split = createMemo(() => splitLayout({
    width: width(),
    columns: model.columns(),
    metrics: model.metrics(),
    preferred: manualWidth() ?? preference.get(),
  }))
  const splitColor = () => draggingSplit() || hoveringSplit() ? theme().text.feedback.info.base : divider()
  let splitDrag: { x: number; width: number } | undefined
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

  function startSplit(event: MouseEvent) {
    if (event.button !== MouseButton.LEFT) return
    event.preventDefault()
    event.stopPropagation()
    splitDrag = { x: event.x, width: split().tree }
    setDraggingSplit(true)
  }

  function moveSplit(event: MouseEvent) {
    if (!splitDrag) return
    event.preventDefault()
    event.stopPropagation()
    setManualWidth(clampTreeWidth(splitDrag.width + event.x - splitDrag.x, width(), model.columns()))
  }

  function endSplit() {
    if (!splitDrag) return
    splitDrag = undefined
    setDraggingSplit(false)
    const current = manualWidth()
    if (current !== undefined) preference.set(clampTreeWidth(current, width(), model.columns()))
  }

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
      if (wide() || focused() === "history") items.unshift(["←→", "History"])
      if (wide() || focused() === "files") items.unshift(["↑↓", "Files"])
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
          <text flexShrink={0} fg={escHover.hovered() ? hoverColor(theme()) : theme().text.muted} selectable={false}
            onMouseOver={escHover.onMouseOver} onMouseOut={escHover.onMouseOut}
            onMouseUp={leftClick(props.close)}>esc</text>
        </box>
        <Show when={history()}>
          {(summary) => <Summary context={props.context} stats={summary()} files={summary().files.length} width={width()} />}
        </Show>
        <HistoryStatus context={props.context} state={props.state} history={history()} compact />
      </box>
      <box flexGrow={1} minHeight={0} flexDirection="row" overflow="hidden"
        onSizeChange={function () { setWidth(this.width) }}>
        {/* Keep both scrollboxes mounted when navigating the single-column view. */}
        <box position={wide() ? "relative" : "absolute"} left={0} top={0} overflow="hidden"
          width={wide() ? split().tree : "100%"} height="100%" flexShrink={0}
          visible={wide() || focused() === "files"}>
          <Explorer context={props.context} model={model} activePath={file()?.path}
            focused={focused() === "files"} focus={focusFiles} open={open} preview={preview} />
        </box>
        <Show when={wide()}>
          <box width={split().splitter} height="100%" flexShrink={0}
            border={["left"]} borderColor={splitColor()}
            onMouseOver={() => setHoveringSplit(true)} onMouseOut={() => setHoveringSplit(false)}
            onMouseDown={startSplit} onMouseDrag={moveSplit}
            onMouseUp={endSplit} onMouseDragEnd={endSplit} />
        </Show>
        <box position={wide() ? "relative" : "absolute"} left={0} top={0} width={wide() ? undefined : "100%"}
          height="100%" flexGrow={1} minWidth={0} overflow="hidden" visible={wide() || focused() !== "files"}
          onSizeChange={function () { setDetailWidth(this.width) }}>
          <Show when={file()}>
            {(current) => <FileHeader context={props.context} file={current()} path={pathLabel(current().path, directory())}
              width={detailWidth()} spaced={height() >= 16} back={wide() ? undefined : focusFiles} />}
          </Show>
          <Show when={change()}>
            {(record) => (
              <>
                <HistoryNav context={props.context} changes={file()!.changes} selected={selected()} width={detailWidth()}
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
