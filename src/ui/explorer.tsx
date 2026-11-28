import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import { relativeLabel } from "../core/paths"
import type { FileHistory } from "../core/types"
import {
  Counts, countColumns, countLabels, inline, keepScrollPosition, KeyHints, leftClick, pathTail, type PaneProps,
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
    mode, sort, sorted, entries, rows, selected, select, reveal, collapsed, toggleFolder, toggleMode,
    cycleSort: () => setSort((current) => sortModes[(sortModes.indexOf(current) + 1) % sortModes.length]),
  }
}

export function Explorer(props: PaneProps & {
  model: ReturnType<typeof createExplorer>
  activePath?: string
  request?: { path: string }
  preview: (path: string) => void
  open: (path: string, fromKeyboard: boolean) => void
}) {
  const model = props.model
  const theme = () => props.context.theme
  const [width, setWidth] = createSignal(0)
  const columns = createMemo(() => width() >= 40 ? countColumns(model.sorted(), width()) : undefined)
  const ids = createMemo(() => [...model.entries().keys()])
  let scroll: ScrollBoxRenderable | undefined
  keepScrollPosition(ids, () => scroll)
  createEffect(on(() => props.request, (request) => {
    if (request) scroll?.scrollChildIntoView(fileID(request.path))
  }))

  function revealSelection() {
    const row = model.selected()
    if (row) scroll?.scrollChildIntoView(row.id)
  }

  function select(row?: Row) {
    if (!row) return
    model.select(row.id)
    revealSelection()
    if (row.kind === "file") props.preview(row.file.path)
  }

  function move(delta: number) {
    const rows = model.rows()
    const index = rows.findIndex((row) => row.id === model.selected()?.id)
    select(rows[Math.max(0, Math.min(rows.length - 1, index + delta))])
  }

  function activate(row = model.selected(), fromKeyboard = false) {
    if (!row) return
    select(row)
    if (row.kind === "folder") model.toggleFolder(row)
    else props.open(row.file.path, fromKeyboard)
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
    props.focus()
    action()
    revealSelection()
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    enabled: () => props.focused,
    priority: 10,
    commands: [
      { bind: "up", run: () => move(-1) },
      { bind: "down", run: () => move(1) },
      { bind: "enter", run: () => activate(model.selected(), true) },
      { bind: "left", run: left },
      { bind: "right", run: right },
      { bind: "pageup", run: () => scroll?.scrollBy(-1, "viewport") },
      { bind: "pagedown", run: () => scroll?.scrollBy(1, "viewport") },
      { bind: "v", run: () => changeView(model.toggleMode) },
      { bind: "s", run: () => changeView(model.cycleSort) },
    ],
  }))

  return (
    <box flexGrow={1} minHeight={0} onMouseDown={leftClick(props.focus)}>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text fg={props.focused ? theme().text.feedback.info.base : theme().text.muted}><b>Files</b></text>
        <Show when={model.rows().length}>
          <KeyHints context={props.context} items={[
            ["v", model.mode(), () => changeView(model.toggleMode)],
            ["s", model.sort(), () => changeView(model.cycleSort)],
          ]} />
        </Show>
      </box>
      <scrollbox flexGrow={1} minHeight={0} scrollX={false} focusable={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ trackOptions: { foregroundColor: theme().scrollbar.base } }}
        ref={(node) => {
          scroll = node
          node.viewport.onSizeChange = () => setWidth(node.viewport.width)
        }}>
        <For each={ids()}>
          {(id) => {
            const initial = model.entries().get(id)!
            const row = () => model.entries().get(id) ?? initial
            const selected = () => model.selected()?.id === id
            const active = () => props.activePath !== undefined && id === fileID(props.activePath)
            const [hover, setHover] = createSignal(false)
            const indent = () => model.mode() === "Tree" ? Math.min(row().depth * 2, Math.floor(width() / 5)) : 0
            const name = () => {
              const current = row()
              return inline(current.kind === "file" && model.mode() === "List" ? current.label : current.name)
            }
            const file = () => {
              const current = row()
              return current.kind === "file" ? current.file : undefined
            }
            const labelWidth = () => width() - indent() - 5
            const countsWidth = createMemo(() => {
              const item = file()
              if (!item) return 0
              const fixed = columns()
              if (fixed) return fixed.added + fixed.removed + 2
              const { added, removed } = countLabels(item)
              if (!added && !removed) return 0
              const cells = added.length + removed.length + Number(!!added && !!removed) + 1
              return labelWidth() - cells >= Math.min(12, Bun.stringWidth(name())) ? cells : 0
            })
            return (
              <box id={id} height={1} flexShrink={0} flexDirection="row" gap={1} paddingRight={1}
                onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                backgroundColor={selected() || active() ? theme().background.raised.base : hover() ? theme().background.raised.high : undefined}
                onMouseUp={leftClick(() => {
                  props.focus()
                  activate(row())
                })}>
                <text width={1} flexShrink={0} selectable={false} fg={selected() && props.focused ? theme().text.feedback.info.base : theme().text.muted}>
                  {selected() ? "▏" : active() ? "·" : " "}
                </text>
                <box flexGrow={1} minWidth={0} flexDirection="row" paddingLeft={indent()}>
                  <text width={2} flexShrink={0} selectable={false} fg={theme().text.muted}>
                    {row().kind === "folder" ? (model.collapsed().has(id) ? "▸" : "▾") : "·"}
                  </text>
                  <text flexShrink={1} minWidth={0} wrapMode="none" selectable={false}
                    fg={row().kind === "file" ? theme().text.base : theme().text.muted}>
                    {pathTail(name(), labelWidth() - countsWidth())}
                  </text>
                </box>
                <Show when={countsWidth() > 0 && file()}>
                  {(item) => <Counts context={props.context} stats={item()} columns={columns()} />}
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
    </box>
  )
}
