import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import { relativeLabel } from "../core/paths"
import type { FileHistory } from "../core/types"
import {
  Counts, countColumns, countLabels, countsWidth, inline, keepScrollPosition, leftClick, pathTail, type PaneProps,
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
type File = Entry & { kind: "file"; label: string; file: FileHistory; external: boolean }
type Row = Folder | File

const fileID = (path: string) => `file:${path}`
const externalID = "external"

export function fileTree(files: readonly FileHistory[], directory: string) {
  const roots = new Map<string, Row>()
  const leaves = new Map<string, File>()
  const external: Folder = { id: externalID, kind: "folder", name: "External files", depth: 0, children: new Map() }
  for (const file of files) {
    const label = relativeLabel(file.path, directory)
    const outside = label === file.path && /^(?:\/|[^/\\:]+:|\.\.\/)/.test(label)
    const segments = label.split("/")
    const name = segments.pop() || label
    // Keep absolute and UNC roots distinct from relative paths in the same session.
    const root = /^\/+/.exec(label)?.[0]
    const folders = root ? [root, ...segments.filter(Boolean)] : segments
    let parent = outside ? external : undefined
    let children = parent?.children ?? roots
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
      id: fileID(file.path), kind: "file", name, label, file,
      depth: (parent?.depth ?? -1) + 1, parent, external: outside,
    }
    children.set(node.id, node)
    leaves.set(node.id, node)
  }
  if (external.children.size) roots.set(external.id, external)

  function compact(children: Map<string, Row>, parent?: Folder) {
    for (const row of children.values()) {
      row.parent = parent
      row.depth = (parent?.depth ?? -1) + 1
      if (row.kind === "file") continue
      while (row !== external && row.children.size === 1) {
        const child = row.children.values().next().value
        if (child?.kind !== "folder") break
        row.name += (row.name.endsWith("/") ? "" : "/") + child.name
        row.children = child.children
      }
      compact(row.children, row)
    }
  }
  compact(roots)
  return { roots, leaves, external }
}

export function createExplorer(files: () => readonly FileHistory[], directory: () => string) {
  const [mode, setMode] = createSignal<"Tree" | "List">("Tree")
  const [sort, setSort] = createSignal<SortMode>("Recent")
  const [selection, select] = createSignal<string>()
  const [collapsed, setCollapsed] = createSignal(new Set([externalID]))
  const sorted = createMemo(() => sortFiles(files(), sort(), directory()))
  const hierarchy = createMemo(() => fileTree(sorted(), directory()))
  const defaultPath = () => {
    const leaves = [...hierarchy().leaves.values()]
    return (leaves.find((file) => !file.external) ?? leaves[0])?.file.path
  }
  const rows = createMemo(() => {
    const reduced = collapsed()
    const { roots, leaves, external } = hierarchy()
    if (mode() === "List") {
      const files = [...leaves.values()]
      const visible: Row[] = files.filter((file) => !file.external)
      if (external.children.size) {
        visible.push(external)
        if (!reduced.has(externalID)) visible.push(...files.filter((file) => file.external))
      }
      return visible
    }
    const visible: Row[] = []
    function append(children: Map<string, Row>) {
      for (const row of children.values()) {
        visible.push(row)
        if (row.kind === "folder" && !reduced.has(row.id)) append(row.children)
      }
    }
    append(roots)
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

  function reveal(path: string, expandExternal = true) {
    const id = fileID(path)
    if (hierarchy().leaves.get(id)?.external && !expandExternal && collapsed().has(externalID)) {
      select(externalID)
      return
    }
    select(id)
    const next = new Set(collapsed())
    let changed = false
    const leaf = hierarchy().leaves.get(id)
    for (let folder = leaf?.parent; folder; folder = folder.parent) {
      if (next.delete(folder.id)) changed = true
    }
    if (changed) setCollapsed(next)
  }

  function toggleMode() {
    const row = selected()
    if (mode() === "Tree") {
      let item = row
      while (item?.kind === "folder" && item.id !== externalID) item = item.children.values().next().value
      if (item?.kind === "file" && item.external && collapsed().has(externalID)) select(externalID)
      else select(item?.id)
      setMode("List")
      return
    }
    if (row?.kind === "file") reveal(row.file.path)
    setMode("Tree")
  }

  return {
    mode, sort, sorted, entries, rows, selected, select, reveal, defaultPath, collapsed, toggleFolder, toggleMode,
    cycleSort: () => setSort((current) => sortModes[(sortModes.indexOf(current) + 1) % sortModes.length]),
  }
}

export function Explorer(props: PaneProps & {
  model: ReturnType<typeof createExplorer>
  activePath?: string
  preview: (path: string) => void
  open: (path: string) => void
}) {
  const model = props.model
  const theme = () => props.context.theme
  const [width, setWidth] = createSignal(0)
  const shortcut = (key: string) => width() >= 22 ? `${key} ` : ""
  const columns = createMemo(() => countColumns(model.sorted()))
  const ids = createMemo(() => [...model.entries().keys()])
  const activeID = createMemo(() => props.activePath === undefined ? undefined : fileID(props.activePath))
  let scroll: ScrollBoxRenderable | undefined
  keepScrollPosition(ids, () => scroll)
  createEffect(on(activeID, (id) => {
    if (id) scroll?.scrollChildIntoView(id)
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

  function activate(row = model.selected()) {
    if (!row) return
    select(row)
    if (row.kind === "folder") model.toggleFolder(row)
    else props.open(row.file.path)
  }

  function left() {
    const row = model.selected()
    if (!row) return
    if (row.kind === "folder" && !model.collapsed().has(row.id)) model.toggleFolder(row)
    else if (model.mode() === "Tree") select(row.parent)
    else if (row.kind === "file" && row.external) select(model.entries().get(externalID))
  }

  function right() {
    const row = model.selected()
    if (row?.kind !== "folder") return
    if (model.collapsed().has(row.id)) model.toggleFolder(row)
    else move(1)
  }

  function changeView(action: () => void) {
    props.focus()
    action()
    revealSelection()
    const row = model.selected()
    if (row?.kind === "file") props.preview(row.file.path)
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    enabled: () => props.focused,
    priority: 10,
    commands: [
      { bind: "up", run: () => move(-1) },
      { bind: "down", run: () => move(1) },
      { bind: "enter", run: () => activate() },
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
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0} overflow="hidden">
        <text wrapMode="none" flexShrink={0}
          fg={props.focused ? theme().text.feedback.info.base : theme().text.muted}><b>Files</b></text>
        <Show when={model.rows().length}>
          <box flexDirection="row" gap={1} overflow="hidden">
            <text wrapMode="none" selectable={false} fg={theme().text.muted}
              onMouseUp={leftClick(() => changeView(model.toggleMode))}>{`${shortcut("v")}${model.mode()}`}</text>
            <text wrapMode="none" selectable={false} fg={theme().text.muted}
              onMouseUp={leftClick(() => changeView(model.cycleSort))}>
              {`${shortcut("s")}${width() < 25 && model.sort() === "Known lines" ? "Lines" : model.sort()}`}
            </text>
          </box>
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
            const active = () => id === activeID()
            const [hover, setHover] = createSignal(false)
            const indent = () => {
              const current = row()
              const depth = model.mode() === "Tree" ? current.depth : Number(current.kind === "file" && current.external)
              return Math.min(depth * 2, Math.floor(width() / 5))
            }
            const name = () => {
              const current = row()
              return inline(current.kind === "file" && model.mode() === "List" ? current.label : current.name)
            }
            const file = () => {
              const current = row()
              return current.kind === "file" ? current.file : undefined
            }
            const labelWidth = () => width() - indent() - 3
            const rowCounts = createMemo(() => {
              const item = file()
              if (!item) return 0
              const natural = countsWidth(countLabels(item))
              if (!natural) return 0
              const filename = inline(item.path.split("/").at(-1) ?? item.path)
              const budget = labelWidth() - Bun.stringWidth(filename) - 1
              const fixed = countsWidth(columns())
              if (fixed <= budget) return fixed
              return natural <= budget ? natural : 0
            })
            return (
              <box id={id} height={1} flexShrink={0} flexDirection="row" gap={1} paddingRight={1} overflow="hidden"
                onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                backgroundColor={selected() && props.focused ? theme().background.raised.high
                  : active() || hover() ? theme().background.raised.base : undefined}
                onMouseUp={leftClick(() => {
                  props.focus()
                  activate(row())
                })}>
                <box flexGrow={1} minWidth={0} flexDirection="row" paddingLeft={indent()}>
                  <text width={2} flexShrink={0} selectable={false}
                    fg={selected() && props.focused ? theme().text.feedback.info.base : theme().text.muted}>
                    {row().kind === "folder" ? (model.collapsed().has(id) ? "▸" : "▾") : " "}
                  </text>
                  <text flexShrink={1} minWidth={0} wrapMode="none" selectable={false}
                    fg={row().kind === "file" ? theme().text.base : theme().text.muted}>
                    {pathTail(name(), labelWidth() - rowCounts() - Number(rowCounts() > 0))}
                  </text>
                </box>
                <Show when={rowCounts() > 0 ? file() : undefined}>
                  {(item) => <Counts context={props.context} stats={item()}
                    columns={rowCounts() === countsWidth(columns()) ? columns() : undefined} />}
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
    </box>
  )
}
