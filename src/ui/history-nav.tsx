import { createMemo, createSignal, For, Show } from "solid-js"
import type { RecordedChange } from "../core/types"
import { Counts, countLabels, countsWidth, hasHunks, leftClick, type PaneProps } from "./presentation"

const gap = "…" as const
type HistoryItem = number | typeof gap

/** The width includes the arrows, spaces and the brackets around the selected edit. */
export function historyWindow(count: number, selected: number, width: number): HistoryItem[] {
  if (count < 1) return []

  const itemsFor = (first: number, last: number) => {
    const items: HistoryItem[] = []
    if (first > 1) items.push(1)
    if (first > 2) items.push(gap)
    for (let item = first; item <= last; item++) items.push(item)
    if (last < count - 1) items.push(gap)
    if (last < count) items.push(count)
    return items
  }
  const fits = (items: HistoryItem[]) =>
    items.reduce<number>((cells, item) => cells + String(item).length + 1, 5) <= width

  let first = selected
  let last = selected
  let items = itemsFor(first, last)
  if (!fits(items)) return []
  while (first > 1 || last < count) {
    const preferLeft = selected - first <= last - selected
    const left = first > 1 && (preferLeft || last === count) ? itemsFor(first - 1, last) : undefined
    const right = last < count ? itemsFor(first, last + 1) : undefined
    if (left && fits(left)) {
      first--
      items = left
    } else if (right && fits(right)) {
      last++
      items = right
    } else if (!left && first > 1) {
      const remaining = itemsFor(first - 1, last)
      if (!fits(remaining)) break
      first--
      items = remaining
    } else {
      break
    }
  }
  return last - first < 2 && items.includes(gap) ? [] : items
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })

function recordStatus(change: RecordedChange) {
  const status: string[] = []
  if (change.kind === "added") status.push("Created")
  if (change.kind === "deleted") status.push("Deleted")
  if (change.kind === "moved") status.push("Moved")
  if (change.diffQuality === "partial") status.push("Partial preview")
  else if (change.diffQuality === "missing") status.push(change.diff ? "Incomplete Diff" : "No Diff")
  else if (!hasHunks(change)) status.push("No textual Diff")
  if (change.additions === undefined || change.deletions === undefined) {
    status.push(change.additions === undefined && change.deletions === undefined ? "Counts unknown" : "Known lines")
  }
  return status.join(" · ")
}

export function HistoryNav(props: PaneProps & {
  change: RecordedChange
  selected: number
  count: number
  select: (index: number) => void
  page: (delta: number) => void
}) {
  const theme = () => props.context.theme
  const [width, setWidth] = createSignal(0)
  const items = createMemo(() => historyWindow(props.count, props.selected + 1, width()))
  const stats = () => ({
    operations: 1,
    additions: props.change.additions ?? 0,
    deletions: props.change.deletions ?? 0,
    unknownAdditions: Number(props.change.additions === undefined),
    unknownDeletions: Number(props.change.deletions === undefined),
  })

  function select(index: number) {
    props.select(Math.max(0, Math.min(props.count - 1, index)))
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    enabled: () => props.focused,
    priority: 10,
    commands: [
      { bind: "left", run: () => select(props.selected - 1) },
      { bind: "right", run: () => select(props.selected + 1) },
      { bind: "home", run: () => select(0) },
      { bind: "end", run: () => select(props.count - 1) },
      { bind: "pageup", run: () => props.page(-1) },
      { bind: "pagedown", run: () => props.page(1) },
    ],
  }))

  const arrow = (symbol: string, delta: number) => (
    <text flexShrink={0} wrapMode="none" selectable={false}
      fg={props.selected + delta < 0 || props.selected + delta >= props.count
        ? theme().text.muted : props.focused ? theme().text.feedback.info.base : theme().text.base}
      onMouseUp={leftClick(() => select(props.selected + delta))}>{symbol}</text>
  )
  const fraction = () => `${props.selected + 1} / ${props.count}`
  const compact = () => width() >= fraction().length + 9 ? `Edit ${fraction()}` : fraction()
  const metadata = createMemo(() => {
    const time = clock.format(props.change.time)
    const turn = props.change.turn ?? "?"
    const started = props.change.timeSource === "start" ? "Started " : ""
    const status = recordStatus(props.change)
    const counts = countsWidth(countLabels(stats()))
    const full = `${started}${time} · Turn ${turn}`
    const compact = `${started ? "~" : ""}${time} T${turn}`
    const reserved = (counts ? counts + 1 : 0) + (status ? status.length + 1 : 0)
    const stamp = full.length + reserved <= width() ? full : compact
    return { stamp, status, counts: stamp.length + 1 + counts <= width() ? counts : 0 }
  })

  return (
    <box height={2} flexShrink={0} overflow="hidden" onMouseDown={leftClick(props.focus)}>
      <box flexDirection="row" height={1} flexShrink={0} gap={1} overflow="hidden"
        onSizeChange={function () { setWidth(this.width) }}>
        {arrow("‹", -1)}
        <Show when={items().length} fallback={
          <text minWidth={0} flexShrink={1} wrapMode="none" truncate selectable={false}
            fg={props.focused ? theme().text.feedback.info.base : theme().text.base}>{compact()}</text>
        }>
          <For each={items()}>
            {(item) => item === gap
              ? <text fg={theme().text.muted} selectable={false}>{gap}</text>
              : <text wrapMode="none" flexShrink={0} selectable={false}
                fg={item === props.selected + 1
                  ? props.focused ? theme().text.feedback.info.base : theme().text.base : theme().text.muted}
                bg={item === props.selected + 1 ? theme().background.raised.high : undefined}
                onMouseUp={leftClick(() => select(item - 1))}>
                {item === props.selected + 1 ? `[${item}]` : item}
              </text>}
          </For>
        </Show>
        {arrow("›", 1)}
      </box>
      <box flexDirection="row" height={1} flexShrink={0} gap={1} overflow="hidden">
        <text flexShrink={0} wrapMode="none" fg={theme().text.muted}>
          {metadata().stamp}
        </text>
        <Show when={metadata().counts}>
          <Counts context={props.context} stats={stats()} />
        </Show>
        <Show when={metadata().status}>
          {(status) => <text minWidth={0} flexShrink={1} wrapMode="none" truncate
            fg={props.change.incomplete ? theme().text.feedback.warning.base : theme().text.muted}>
            {status()}
          </text>}
        </Show>
      </box>
    </box>
  )
}
