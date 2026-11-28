import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { relativeLabel } from "../core/paths"
import type { FileHistory, History } from "../core/types"
import {
  Counts, countColumns, HistoryStatus, inline, KeyHints, leftClick, pathTail, plural, Totals,
  type Hint, type HistoryProps,
} from "./presentation"

const sortModes = ["Recent", "Path", "Known lines"] as const
type SortMode = (typeof sortModes)[number]

export function sortFiles(files: readonly FileHistory[], mode: SortMode, directory: string) {
  const pathOrder = (a: FileHistory, b: FileHistory) =>
    relativeLabel(a.path, directory).localeCompare(relativeLabel(b.path, directory))
  if (mode === "Recent") return files.toSorted((a, b) => b.lastModified - a.lastModified || pathOrder(a, b))
  if (mode === "Known lines") {
    // A partial count is a lower bound; files with no known counts have no comparable volume.
    const unknown = (file: FileHistory) =>
      Number(file.unknownAdditions === file.operations && file.unknownDeletions === file.operations)
    return files.toSorted((a, b) => unknown(a) - unknown(b) ||
      (b.additions + b.deletions) - (a.additions + a.deletions) || pathOrder(a, b))
  }
  return files.toSorted(pathOrder)
}

type Entry = {
  id: string
  name: string
  depth: number
  parent?: Folder
}
type Folder = Entry & { kind: "folder"; children: Map<string, Row> }
type File = Entry & { kind: "file"; label: string; file: FileHistory }
type Row = Folder | File

const fileID = (path: string) => `file:${path}`

function tree(files: readonly FileHistory[], directory: string) {
  const roots = new Map<string, Row>()
  const leaves = new Map<string, File>()
  for (const file of files) {
    const label = relativeLabel(file.path, directory)
    const segments = label.split("/")
    const name = segments.pop() || label
    // Keep absolute and UNC roots distinct from relative paths in the same session.
    const root = /^\/+/.exec(label)?.[0]
    const folders = root ? [root, ...segments.filter(Boolean)] : segments
    let children = roots
    let parent: Folder | undefined
    for (const segment of folders) {
      const id: string = `${parent?.id ?? "dir:"}${segment.length}:${segment}`
      const existing = children.get(id)
      const folder: Folder = existing?.kind === "folder" ? existing : {
        id, kind: "folder", name: segment, depth: (parent?.depth ?? -1) + 1, parent, children: new Map(),
      }
      children.set(id, folder)
      children = folder.children
      parent = folder
    }
    const node: File = {
      id: fileID(file.path), kind: "file", name, label, file, depth: (parent?.depth ?? -1) + 1, parent,
    }
    children.set(node.id, node)
    leaves.set(node.id, node)
  }
  return { roots, leaves }
}

export function createExplorer(files: () => readonly FileHistory[], directory: () => string) {
  const [mode, setMode] = createSignal<"Tree" | "List">("Tree")
  const [sort, setSort] = createSignal<SortMode>("Recent")
  const [selection, select] = createSignal<string>()
  const [collapsed, setCollapsed] = createSignal(new Set<string>())
  const sorted = createMemo(() => sortFiles(files(), sort(), directory()))
  const hierarchy = createMemo(() => tree(sorted(), directory()))
  const rows = createMemo(() => {
    if (mode() === "List") return [...hierarchy().leaves.values()]
    const visible: Row[] = []
    const reduced = collapsed()
    function append(children: Map<string, Row>) {
      for (const row of children.values()) {
        visible.push(row)
        if (row.kind === "folder" && !reduced.has(row.id)) append(row.children)
      }
    }
    append(hierarchy().roots)
    return visible
  })
  const entries = createMemo(() => new Map(rows().map((row) => [row.id, row])))
  const selected = (): Row | undefined => entries().get(selection() ?? "") ?? rows()[0]
  createEffect(() => {
    if (selection() === undefined && rows()[0]) select(rows()[0].id)
  })

  function toggleFolder(folder: Folder) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(folder.id)) next.add(folder.id)
      return next
    })
  }

  function reveal(path: string) {
    const id = fileID(path)
    select(id)
    const next = new Set(collapsed())
    let changed = false
    for (let folder = hierarchy().leaves.get(id)?.parent; folder; folder = folder.parent) {
      if (next.delete(folder.id)) changed = true
    }
    if (changed) setCollapsed(next)
  }

  function toggleMode() {
    let row = selected()
    if (mode() === "Tree") {
      while (row?.kind === "folder") row = row.children.values().next().value
      select(row?.id)
      setMode("List")
      return
    }
    if (row?.kind === "file") reveal(row.file.path)
    setMode("Tree")
  }

  return {
    mode, sort, entries, rows, selected, select, reveal, collapsed, toggleFolder, toggleMode,
    cycleSort: () => setSort((current) => sortModes[(sortModes.indexOf(current) + 1) % sortModes.length]),
  }
}

export function Explorer(props: HistoryProps & {
  panel: PanelInput
  model: ReturnType<typeof createExplorer>
  history?: History
  scrollTop: number
  revealSelection: boolean
  open: (path: string, scrollTop: number) => void
  actions: readonly Hint[]
}) {
  const model = props.model
  const theme = () => props.context.theme
  const maxWidth = () => model.mode() === "Tree" ? 56 : 68
  const [viewportWidth, setViewportWidth] = createSignal<number>()
  const width = () => viewportWidth() ?? Math.max(1, Math.min(maxWidth(), props.panel.width - 3))
  const columns = createMemo(() => countColumns(props.history?.files ?? [], width()))
  let scroll: ScrollBoxRenderable | undefined

  function revealSelection() {
    const row = model.selected()
    if (row) scroll?.scrollChildIntoView(row.id)
  }

  function select(row?: Row) {
    if (!row) return
    model.select(row.id)
    revealSelection()
  }

  function move(delta: number) {
    const rows = model.rows()
    const index = rows.findIndex((row) => row.id === model.selected()?.id)
    select(rows[Math.max(0, Math.min(rows.length - 1, index + delta))])
  }

  function activate(row = model.selected()) {
    if (!row) return
    select(row)
    if (row.kind === "folder") model.toggleFolder(row)
    else props.open(row.file.path, scroll?.scrollTop ?? 0)
  }

  function left() {
    const row = model.selected()
    if (model.mode() === "List" || !row) return
    if (row.kind === "folder" && !model.collapsed().has(row.id)) model.toggleFolder(row)
    else select(row.parent)
  }

  function right() {
    const row = model.selected()
    if (row?.kind !== "folder") return
    if (model.collapsed().has(row.id)) model.toggleFolder(row)
    else select(row.children.values().next().value)
  }

  function changeView(action: () => void) {
    props.panel.focus()
    action()
    revealSelection()
  }

  props.context.keymap.layer(() => ({
    enabled: () => props.panel.focused,
    priority: 10,
    commands: [
      { bind: "up", run: () => move(-1) },
      { bind: "down", run: () => move(1) },
      { bind: "enter", run: () => activate() },
      { bind: "escape", run: () => props.panel.close() },
      { bind: "left", run: left },
      { bind: "right", run: right },
      { bind: "pageup", run: () => scroll?.scrollBy(-1, "viewport") },
      { bind: "pagedown", run: () => scroll?.scrollBy(1, "viewport") },
      { bind: "v", run: () => changeView(model.toggleMode) },
      { bind: "s", run: () => changeView(model.cycleSort) },
    ],
  }))

  return (
    <box width="100%" maxWidth={maxWidth()} flexGrow={1} minHeight={0}>
      <box flexShrink={0} paddingBottom={1}>
        <box flexDirection="row" gap={2} alignItems="center">
          <text fg={theme().text.base}><b>Changes</b></text>
          <Show when={props.history}>
            {(history) => <text fg={theme().text.muted}>{plural(history().files.length, "file")}</text>}
          </Show>
        </box>
        <Show when={props.history?.files.length ? props.history : undefined}>
          {(history) => <Totals context={props.context} stats={history()} />}
        </Show>
        <HistoryStatus context={props.context} state={props.state} history={props.history} />
      </box>
      <scrollbox flexGrow={1} minHeight={0} scrollX={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ trackOptions: { foregroundColor: theme().scrollbar.base } }}
        ref={(node) => {
          scroll = node
          node.viewport.onSizeChange = () => setViewportWidth(node.viewport.width)
          node.afterLayout(() => {
            if (props.scrollTop) node.scrollTop = props.scrollTop
            if (props.revealSelection) revealSelection()
          })
        }}>
        <For each={[...model.entries().keys()]}>
          {(id) => {
            const initial = model.entries().get(id)!
            const row = () => model.entries().get(id) ?? initial
            const selected = () => model.selected()?.id === id
            const [hover, setHover] = createSignal(false)
            const indent = () => model.mode() === "Tree" ? Math.min(row().depth * 2, Math.floor(width() / 5)) : 0
            const name = () => {
              const current = row()
              return inline(current.kind === "file" && model.mode() === "List" ? current.label : current.name)
            }
            const nameWidth = () => width() - indent() - 7 - columns().added - columns().removed
            const file = () => {
              const current = row()
              return current.kind === "file" ? current.file : undefined
            }
            return (
              <box id={id} height={1} flexShrink={0} flexDirection="row" gap={1} paddingRight={1}
                onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                backgroundColor={selected() ? theme().background.raised.base : hover() ? theme().background.raised.high : undefined}
                onMouseUp={leftClick(() => {
                  props.panel.focus()
                  activate(row())
                })}>
                <text width={1} flexShrink={0} selectable={false} fg={props.panel.focused ? theme().text.feedback.info.base : theme().text.muted}>
                  {selected() ? "▏" : " "}
                </text>
                <box flexGrow={1} minWidth={0} flexDirection="row" paddingLeft={indent()}>
                  <text width={2} flexShrink={0} selectable={false} fg={theme().text.muted}>
                    {row().kind === "folder" ? (model.collapsed().has(id) ? "▸" : "▾") : "·"}
                  </text>
                  <text flexShrink={1} minWidth={0} wrapMode="none" selectable={false}
                    fg={row().kind === "file" ? theme().text.base : theme().text.muted}>
                    {pathTail(name(), row().kind === "file" ? nameWidth() : width() - indent() - 5)}
                  </text>
                </box>
                <Show when={file()}>
                  {(item) => <Counts context={props.context} stats={item()} columns={columns()} />}
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
      <box paddingTop={1} flexShrink={0}>
        <Show when={model.rows().length}>
          <KeyHints context={props.context} items={[
            ["v", `View: ${model.mode()}`, () => changeView(model.toggleMode)],
            ["s", `Sort: ${model.sort()}`, () => changeView(model.cycleSort)],
          ]} />
        </Show>
        <KeyHints context={props.context} items={[
          ...(model.rows().length ? [
            ["↑↓", "Select"], ["Enter", "Open"],
            ...(model.mode() === "Tree" ? [["←→", "Folders"]] as const : []),
            ["PgUp/PgDn", "Scroll"],
          ] as const : []),
          ["Esc", "Close", props.panel.close], ...props.actions,
        ]} />
      </box>
    </box>
  )
}
