import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { PanelInput } from "@opencode/plugin/tui/context"
import type { History } from "../core/types"
import { createExplorer, Explorer, sortFiles } from "./explorer"
import {
  Counts, countLabels, HistoryStatus, KeyHints, leftClick, pathLabel, pathTail, Totals, useHistory,
  type Context, type Hint, type HistoryProps,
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

export function ChangesPanel(props: HistoryProps & { panel: PanelInput; request?: { path?: string }; refresh: () => void }) {
  const ready = useHistory(() => props.state)
  const directory = () => ready()?.directory ?? ""
  const model = createExplorer(() => ready()?.history.files ?? [], directory)
  const [path, setPath] = createSignal<string>()
  const file = createMemo(() => ready()?.history.files.find((item) => item.path === path()))
  let explorerScroll = 0
  let revealSelection = false

  function open(path: string, scrollTop: number) {
    explorerScroll = scrollTop
    revealSelection = false
    setPath(path)
  }

  function back() {
    props.panel.focus()
    setPath(undefined)
  }

  createEffect(on(() => props.request, (request) => {
    if (request?.path !== undefined) {
      revealSelection = true
      setPath(request.path)
    } else setPath(undefined)
  }))
  createEffect(() => {
    if (file() && revealSelection) model.reveal(file()!.path)
    if (ready() && !file() && path() !== undefined) setPath(undefined)
  })

  props.context.keymap.layer(() => ({
    enabled: () => props.panel.focused,
    priority: 10,
    commands: [
      { bind: "f", run: () => props.panel.toggleFullscreen() },
      { bind: "r", run: () => props.refresh() },
    ],
  }))

  const actions = (): readonly Hint[] => [
    ["f", "Size", () => props.panel.toggleFullscreen()],
    ["r", props.state.status === "loading" && ready() ? "Refreshing…" : "Refresh", () => {
      props.panel.focus()
      props.refresh()
    }],
  ]
  return (
    <box alignItems="center" width="100%" height="100%" paddingX={1} paddingTop={1}
      onMouseDown={leftClick(props.panel.focus)}
      backgroundColor={props.context.theme.background.base}>
      <Show when={file()?.path} keyed fallback={
        <Explorer context={props.context} state={props.state} history={ready()?.history} panel={props.panel}
          model={model} scrollTop={explorerScroll} revealSelection={revealSelection} open={open} actions={actions()} />
      }>
        {(_path) => (
          <FileTimeline context={props.context} state={props.state} history={ready()!.history} panel={props.panel}
            file={file()!} directory={directory()} back={back} actions={actions()} />
        )}
      </Show>
    </box>
  )
}
