import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { FileHistory } from "../core/types"
import { externalID, fileID, fileTree, sortFiles, sortModes, visibleTree, type Folder, type Row, type SortMode } from "./file-tree"
import type { TreeMetrics } from "./layout"
import {
  ChangeMark, changeMarkWidth, Counts, countColumns, countsWidth, createHover, fitCountColumns, hoverColor,
  inline, keepScrollPosition, latestChangeKind, leftClick, middleEllipsis, type PaneProps,
} from "./presentation"

const countFormat = { hideZero: true, showUnknown: true } as const

export function createExplorer(files: () => readonly FileHistory[], directory: () => string) {
  const [mode, setMode] = createSignal<"Tree" | "List">("Tree")
  const [sort, setSort] = createSignal<SortMode>("Recent")
  const [selection, select] = createSignal<string>()
  const [collapsed, setCollapsed] = createSignal(new Set([externalID]))
  const sorted = createMemo(() => sortFiles(files(), sort(), directory()))
  const hierarchy = createMemo(() => fileTree(sorted(), directory()))
  const columns = createMemo(() => countColumns(sorted(), countFormat))
  const metrics = createMemo<TreeMetrics>(() => {
    const names: number[] = []
    let depth = 0
    function visit(children: ReadonlyMap<string, Row>, level: number) {
      for (const row of children.values()) {
        names.push(Bun.stringWidth(row.name))
        depth = Math.max(depth, level)
        if (row.kind === "folder") visit(row.children, level + 1)
      }
    }
    visit(hierarchy().roots, 0)
    return { names, depth }
  })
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
    return visibleTree(roots, (folder) => reduced.has(folder.id))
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
    columns, metrics,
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
  const modeHover = createHover()
  const sortHover = createHover()
  const [width, setWidth] = createSignal(0)
  const shortcut = (key: string) => width() >= 22 ? `${key} ` : ""
  const markWidth = () => Math.min(width(), changeMarkWidth)
  const prefixWidth = () => Math.min(2, Math.max(0, width() - markWidth() - 1))
  const gap = () => width() >= 5 ? 1 : 0
  // Fit both count columns together after reserving the marker and a cell for the name.
  const columns = createMemo(() => fitCountColumns(model.columns(), width() - prefixWidth() - markWidth() - 2 * gap() - 1))
  const statsWidth = createMemo(() => countsWidth(columns()))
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
            <text wrapMode="none" selectable={false}
              fg={modeHover.hovered() ? hoverColor(theme()) : theme().text.muted}
              onMouseOver={modeHover.onMouseOver} onMouseOut={modeHover.onMouseOut}
              onMouseUp={leftClick(() => changeView(model.toggleMode))}>{`${shortcut("v")}${model.mode()}`}</text>
            <text wrapMode="none" selectable={false}
              fg={sortHover.hovered() ? hoverColor(theme()) : theme().text.muted}
              onMouseOver={sortHover.onMouseOver} onMouseOut={sortHover.onMouseOut}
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
              return Math.min(depth * 2, Math.floor(width() / 5),
                Math.max(0, Math.floor((width() - statsWidth() - markWidth() - 8) / 2)))
            }
            const name = () => {
              const current = row()
              return inline(current.kind === "file" && model.mode() === "List" ? current.label : current.name)
            }
            const file = () => {
              const current = row()
              return current.kind === "file" ? current.file : undefined
            }
            const labelWidth = () => width() - indent() - prefixWidth() - markWidth() - gap() -
              (file() && statsWidth() ? statsWidth() + gap() : 0)
            return (
              <box id={id} width="100%" height={1} flexShrink={0} flexDirection="row" gap={gap()} overflow="hidden"
                onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                backgroundColor={selected() && props.focused ? theme().background.raised.high
                  : active() || hover() ? theme().background.raised.base : undefined}
                onMouseUp={leftClick(() => {
                  props.focus()
                  activate(row())
                })}>
                <box flexGrow={1} minWidth={0} flexDirection="row" paddingLeft={indent()}>
                  <text width={prefixWidth()} flexShrink={0} wrapMode="none" selectable={false}
                    fg={selected() && props.focused ? theme().text.feedback.info.base : theme().text.muted}>
                    {row().kind === "folder" ? (model.collapsed().has(id) ? "▸" : "▾") : " "}
                  </text>
                  <text flexShrink={1} minWidth={0} wrapMode="none" selectable={false}
                    fg={row().kind === "file" ? theme().text.base : theme().text.muted}>
                    {middleEllipsis(name(), labelWidth())}
                  </text>
                </box>
                <Show when={statsWidth() ? file() : undefined}>
                  {(item) => <Counts context={props.context} stats={item()} columns={columns()} format={countFormat} />}
                </Show>
                <Show when={markWidth() ? file() : undefined} fallback={<box width={markWidth()} flexShrink={0} />}>
                  {(item) => <ChangeMark theme={theme()} kind={latestChangeKind(item())} />}
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
    </box>
  )
}
