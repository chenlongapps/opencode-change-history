import { useTerminalDimensions } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { FileHistory, History } from "../core/types"
import { createExplorer, Explorer, sortFiles } from "./explorer"
import {
  Counts, countLabels, HistoryStatus, KeyHints, leftClick, pathLabel, pathTail, plural, Totals, useHistory,
  type Context, type HistoryProps,
} from "./presentation"
import { FileTimeline } from "./timeline"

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
                const budget = width() - (counts.added.length + counts.removed.length)
                  - Number(!!counts.added && !!counts.removed) - Number(!!counts.added || !!counts.removed)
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
                  <Counts context={props.context} stats={file} />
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

export function ChangesDialog(props: HistoryProps & { request?: { path: string }; close: () => void; refresh: () => void }) {
  const theme = () => props.context.theme
  const dimensions = useTerminalDimensions()
  const height = () => Math.max(1, Math.min(40, dimensions().height - Math.max(2, Math.floor(dimensions().height / 6))))
  const [width, setWidth] = createSignal(0)
  const wide = () => width() >= 74
  const ready = useHistory(() => props.state, true)
  const history = () => ready()?.history
  const files = () => history()?.files ?? noFiles
  const directory = () => ready()?.directory ?? ""
  const model = createExplorer(files, directory)
  const [path, setPath] = createSignal<string>()
  const [pane, setPane] = createSignal<"files" | "history">("files")
  const [reveal, setReveal] = createSignal<{ path: string }>()
  const file = createMemo(() => files().find((item) => item.path === path()))
  const focused = () => file() ? pane() : "files"
  const focusFiles = () => setPane("files")
  const focusHistory = () => setPane("history")

  function open(path: string, fromKeyboard: boolean) {
    setPath(path)
    if (!wide() || fromKeyboard) focusHistory()
  }

  createEffect(on(files, (current) => {
    if (current.some((file) => file.path === path())) return
    const next = model.sorted()[0]?.path
    batch(() => {
      if (next && path() === undefined) model.reveal(next)
      setPath(next)
      focusFiles()
    })
  }))

  createEffect(on([() => props.request, files], ([request, current]) => {
    if (!request || reveal() === request || !current.some((file) => file.path === request.path)) return
    batch(() => {
      model.reveal(request.path)
      setReveal(request)
      setPath(request.path)
      focusHistory()
    })
  }))

  function switchPane() {
    if (focused() === "history") focusFiles()
    else if (file()) focusHistory()
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 10,
    commands: [
      { bind: "tab", run: switchPane },
      { bind: "shift+tab", run: switchPane },
      { bind: "r", run: () => props.refresh() },
    ],
  }))

  return (
    <box width="100%" height={height()} paddingX={3} paddingBottom={1} gap={1} overflow="hidden">
      <box flexShrink={0}>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme().text.base}><b>Change history</b></text>
          <text fg={theme().text.muted} selectable={false} onMouseUp={leftClick(props.close)}>esc</text>
        </box>
        <Show when={history()}>
          {(summary) => (
            <box flexDirection="row" flexWrap="wrap" columnGap={2}>
              <text fg={theme().text.muted}>{plural(summary().files.length, "file")}</text>
              <Totals context={props.context} stats={summary()} />
              <Ratio context={props.context} history={summary()} />
            </box>
          )}
        </Show>
        <HistoryStatus context={props.context} state={props.state} history={history()} />
      </box>
      <box flexGrow={1} minHeight={0} flexDirection="row" gap={2} overflow="hidden"
        onSizeChange={function () { setWidth(this.width) }}>
        {/* Keep both scrollboxes mounted when navigating the single-column view. */}
        <box position={wide() ? "relative" : "absolute"} left={0} top={0}
          width={wide() ? 27 : "100%"} height="100%" flexShrink={0} visible={wide() || focused() === "files"}>
          <Explorer context={props.context} model={model} request={reveal()} activePath={file()?.path}
            focused={focused() === "files"} focus={focusFiles} open={open}
            preview={(path) => { if (wide()) setPath(path) }} />
        </box>
        <box position={wide() ? "relative" : "absolute"} left={0} top={0} width={wide() ? undefined : "100%"}
          height="100%" flexGrow={1} minWidth={0} visible={wide() || focused() === "history"}>
          <Show when={file()?.path} keyed fallback={
            <Show when={files().length}>
              <text fg={theme().text.muted}>Select a file to view its history.</text>
            </Show>
          }>
            {(_path) => (
              <FileTimeline context={props.context} file={file()!} directory={directory()} showBack={!wide()}
                focused={focused() === "history"} focus={focusHistory} back={focusFiles} />
            )}
          </Show>
        </box>
      </box>
      <Show when={height() >= 9}>
        <KeyHints context={props.context} items={[
          ...(files().length ? [
            ["↑↓", "Select"],
            ["Enter", focused() === "history" ? "Diff" : "Open"],
            ["Tab", wide() ? "Focus" : focused() === "history" ? "Files" : "History", switchPane],
            ["PgUp/PgDn", "Scroll"],
          ] as const : []),
          ["r", props.state.status === "loading" && history() ? "Refreshing…" : "Refresh", props.refresh],
        ]} />
      </Show>
    </box>
  )
}
