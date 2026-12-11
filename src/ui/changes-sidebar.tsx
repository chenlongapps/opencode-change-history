import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { sumStatistics } from "../core/history"
import type { History, Statistics } from "../core/types"
import { externalID, fileTree, sortFiles, visibleTree, type Folder, type Row } from "./file-tree"
import { createMotionClock, createRollingStats, createRollingValue, type MotionClock } from "./motion"
import { FlashTween } from "./tween"
import {
  ChangeMark, changeMarkWidth, Counts, countColumns, countsWidth, createHover, fitCountColumns, HistoryStatus,
  hoverBackground, inline, latestChangeKind, leftClick, pathTail, plural, tint, Totals, useHistory,
  type Context, type CountColumns, type HistoryProps,
} from "./presentation"

const countFormat = { hideZero: true, showUnknown: true }

function Ratio(props: { context: Context; history: History; width: number }) {
  const theme = () => props.context.theme
  // Include submitted-write estimates and reconstructed diffs so the ratio follows the displayed counts.
  const added = () => props.history.additions + props.history.estimatedAdditions + props.history.reconstructedAdditions
  const known = () => added() + props.history.deletions + props.history.estimatedDeletions + props.history.reconstructedDeletions
  const addedCells = () => {
    const additions = added()
    const deletions = props.history.deletions + props.history.estimatedDeletions + props.history.reconstructedDeletions
    if (!additions) return 0
    if (!deletions) return props.width
    const rounded = Math.round(props.width * additions / known())
    return props.width < 2 ? rounded : Math.max(1, Math.min(props.width - 1, rounded))
  }
  return (
    <text height={1} wrapMode="none" selectable={false} fg={theme().border.base}>
      <Show when={known()} fallback={"─".repeat(props.width)}>
        <span style={{ fg: theme().diff.highlight.added }}>{"━".repeat(addedCells())}</span>
        <span style={{ fg: theme().diff.highlight.removed }}>{"━".repeat(props.width - addedCells())}</span>
      </Show>
    </text>
  )
}

function treeLabel(row: Row, collapsed: boolean, width: number) {
  const path = row.kind === "folder" && !row.name.endsWith("/") ? `${row.name}/` : row.name
  const name = inline(row.id === externalID ? "Other files" : path)
  const marker = row.kind === "folder" && width > 0 ? `${collapsed ? "›" : "⌄"}${width > 2 ? " " : ""}` : ""
  const budget = width - Bun.stringWidth(marker)
  const branches: string[] = []
  for (let item = row; item.parent; item = item.parent) {
    branches.push(item === row ? (item.last ? "└─ " : "├─ ") : (item.last ? "   " : "│  "))
  }
  // Prefer room for the name over indentation when the terminal is narrow.
  const indent = budget - Math.min(Bun.stringWidth(name), Math.ceil(budget / 2))
  const prefix = branches.slice(0, Math.floor(indent / 3)).reverse().join("")
  return { prefix, marker, name: pathTail(name, budget - Bun.stringWidth(prefix)) }
}

function flashBackground(theme: Context["theme"], tone: "added" | "removed", level: number) {
  if (level <= 0.01) return undefined
  const surface = hoverBackground(theme) ?? theme.background.raised?.base ?? theme.background.base
  const color = tone === "removed" ? theme.diff.highlight.removed : theme.diff.highlight.added
  return surface ? tint(surface, color, 0.45 * level) : color
}

function SidebarRow(props: {
  context: Context
  row: Row
  stats?: Statistics
  columns: CountColumns
  width: number
  collapsed: boolean
  clock: MotionClock
  activate: () => void
}) {
  const theme = () => props.context.theme
  const [hover, setHover] = createSignal(false)
  const flash = new FlashTween()
  const [flashLevel, setFlashLevel] = createSignal(0)
  const [tone, setTone] = createSignal<"added" | "removed">("added")
  const flashTicker = {
    step(time: number) {
      const moving = flash.step(time)
      setFlashLevel(flash.level)
      return moving
    },
  }
  // Flash and roll a row whenever its recorded change counts move, including
  // when a collapsed folder starts or stops contributing to the totals.
  const rolling = createRollingStats(() => props.stats, props.clock, (next, previous) => {
    const added = (value: typeof next) =>
      value.additions + value.estimatedAdditions + value.reconstructedAdditions
    const removed = (value: typeof next) =>
      value.deletions + value.estimatedDeletions + value.reconstructedDeletions
    setTone(removed(next) - removed(previous) > added(next) - added(previous) ? "removed" : "added")
    flash.reset()
    props.clock.follow(flashTicker)
  })
  onCleanup(() => props.clock.release(flashTicker))
  const background = () => flashBackground(theme(), tone(), flashLevel()) ??
    (hover() ? hoverBackground(theme()) : undefined)
  const file = () => props.row.kind === "file" ? props.row.file : undefined
  const markWidth = () => Math.min(props.width, changeMarkWidth)
  const countWidth = () => props.stats ? countsWidth(props.columns) : 0
  const stacked = () => countWidth() > 0 && props.width <= countWidth() + markWidth()
  const inlineCounts = () => stacked() ? 0 : countWidth()
  const markSpace = () => markWidth() + Number(props.width - markWidth() - inlineCounts() > 1)
  const columns = () => fitCountColumns(props.columns, props.width)
  const label = createMemo(() => {
    const available = props.width - markSpace() - inlineCounts()
    return treeLabel(props.row, props.collapsed, available - Number(inlineCounts() > 0 && available > 1))
  })
  return (
    <box flexDirection={stacked() ? "column" : "row"} justifyContent="space-between" flexShrink={0}
      height={stacked() ? 2 : 1} paddingRight={stacked() ? 0 : markSpace()} overflow="hidden"
      backgroundColor={background()}
      onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)} onMouseUp={leftClick(props.activate)}>
      <text height={1} flexShrink={1} minWidth={0} wrapMode="none" selectable={false}
        fg={props.row.kind === "file" ? theme().text.base : theme().text.muted}>
        <span style={{ fg: theme().border.base }}>{label().prefix}</span>{label().marker}{label().name}
      </text>
      <Show when={countsWidth(columns()) ? props.stats : undefined}>
        {(_stats) => <Counts context={props.context} stats={rolling()} columns={columns()} format={countFormat} />}
      </Show>
      <Show when={markWidth() ? file() : undefined}>
        {(item) => <box position="absolute" top={0} right={0} width={changeMarkWidth} height={1}>
          <ChangeMark theme={theme()} kind={latestChangeKind(item())} />
        </box>}
      </Show>
    </box>
  )
}

export function ChangesSidebar(props: HistoryProps & { open: (path?: string) => void }) {
  const theme = () => props.context.theme
  const ready = useHistory(() => props.state)
  const summary = () => ready()?.history
  const history = () => {
    const value = summary()
    return value?.files.length ? value : undefined
  }
  const [collapsed, setCollapsed] = createSignal(new Set<string>())
  const clock = createMotionClock()
  const fileCount = createRollingValue(() => history()?.files.length ?? 0, clock)
  const hierarchy = createMemo(() => {
    const value = ready()
    const directory = value?.directory ?? ""
    return fileTree(sortFiles(value?.history.files ?? [], "Path", directory), directory, { foldersFirst: true })
  })
  const statistics = createMemo(() => {
    const stats = new Map<string, Statistics>()
    function collect(row: Row): Statistics {
      const total = row.kind === "file" ? row.file : sumStatistics(Array.from(row.children.values(), collect))
      stats.set(row.id, total)
      return total
    }
    for (const row of hierarchy().roots.values()) collect(row)
    return stats
  })
  // Size both columns before blanking known zeroes, even in a one-sided session.
  const columns = createMemo(() => countColumns(statistics().values(), { showUnknown: true }))
  const isCollapsed = (folder: Folder) => folder.chain.some((id) => collapsed().has(id))
  const rows = createMemo(() => visibleTree(hierarchy().roots, isCollapsed))
  const entries = createMemo(() => new Map(rows().map((row) => [row.id, row])))
  const ids = createMemo(() => [...entries().keys()])

  function toggle(folder: Folder) {
    const next = new Set(collapsed())
    // Use the full compacted path; if a refresh splits the chain, leave new siblings visible.
    if (isCollapsed(folder)) {
      for (const id of folder.chain) next.delete(id)
    } else {
      next.add(folder.chain.at(-1)!)
    }
    setCollapsed(next)
  }

  const header = createHover()
  const [width, setWidth] = createSignal(0)

  return (
    // The host scrolls sidebar.content; this section contributes its full height.
    <box width="100%" flexShrink={0} onSizeChange={function () { setWidth(this.width) }}>
      <box flexDirection="row" justifyContent="space-between" columnGap={1}
        backgroundColor={header.hovered() ? hoverBackground(theme()) : undefined}
        onMouseOver={header.onMouseOver} onMouseOut={header.onMouseOut}
        onMouseUp={leftClick(() => props.open())}>
        <text wrapMode="none" truncate minWidth={0} selectable={false} fg={theme().text.base}><b>Changes</b></text>
        <Show when={summary()}>
          <text wrapMode="none" truncate minWidth={0} selectable={false} fg={theme().text.muted}>
            {plural(fileCount(), "file")}
          </text>
        </Show>
      </box>
      <Show when={history()}>
        {(value) => (
          <>
            <Totals context={props.context} stats={value()} clock={clock} />
            <Ratio context={props.context} history={value()} width={width()} />
          </>
        )}
      </Show>
      <HistoryStatus context={props.context} state={props.state} history={history()} />
      <For each={ids()}>
        {(id) => {
          const initial = entries().get(id)!
          const row = () => entries().get(id) ?? initial
          const closed = () => {
            const item = row()
            return item.kind === "folder" && isCollapsed(item)
          }
          return (
            <SidebarRow context={props.context} row={row()} collapsed={closed()} width={width()} columns={columns()}
              clock={clock}
              stats={row().kind === "file" || closed() ? statistics().get(id) : undefined}
              activate={() => {
                const item = row()
                if (item.kind === "folder") toggle(item)
                else props.open(item.file.path)
              }} />
          )
        }}
      </For>
    </box>
  )
}
