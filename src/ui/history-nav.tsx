import { createMemo, createSignal, For, Show } from "solid-js"
import type { RecordedChange } from "../core/types"
import {
  ChangeMark, changeKinds, changeMarkWidth, Counts, createHover, hasHunks, hoverBackground, leftClick, tint, type PaneProps,
} from "./presentation"

const minTabWidth = 12
const maxTabWidth = 20
const tabGap = 1
const arrowWidth = 2
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
const shortClock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

function recordMetadata(change: RecordedChange) {
  const time = clock.format(change.time)
  const minutes = `${change.timeSource === "start" ? "~" : ""}${shortClock.format(change.time)}`
  const turn = `T${change.turn ?? "?"}`
  const started = change.timeSource === "start"
  const kind = change.kind === "added" || change.kind === "deleted" || change.kind === "moved"
    ? changeKinds[change.kind].name : ""
  const unknown = Number(change.additions === undefined && change.estimatedAdditions === undefined) +
    Number(change.deletions === undefined && change.estimatedDeletions === undefined)
  const estimated = change.estimatedAdditions !== undefined || change.estimatedDeletions !== undefined
  const counts = estimated
    ? (unknown > 0 ? "Estimated · Some counts unknown" : "Estimated counts")
    : unknown === 2 ? "Counts unknown" : unknown ? "Some counts unknown" : ""
  let diff = ""
  if (change.noChanges) diff = change.diffQuality === "full" ? "Empty file write"
    : change.diffQuality === "reconstructed" ? "Reconstructed · No Changes" : "No Changes"
  else if (change.diffQuality === "full") diff = change.kind === "added" ? "New file" : "Full write"
  else if (change.diffQuality === "partial") diff = "Partial preview"
  else if (change.diffQuality === "missing") diff = change.diff ? "Incomplete Diff" : "No Diff"
  else if (change.diffQuality === "reconstructed") diff = "Reconstructed"
  else if (!hasHunks(change)) diff = "No textual Diff"
  else if (change.incomplete) diff = "Partial"
  return {
    stamps: [
      `${started ? "Started " : ""}${time} · Turn ${change.turn ?? "?"}`,
      `${started ? "~" : ""}${time} ${turn}`, `${minutes} ${turn}`, minutes, turn,
    ],
    status: [kind, diff, counts].filter(Boolean).join(" · "),
    shortStatus: [change.incomplete ? "Partial"
      : change.diffQuality === "full" ? (change.noChanges ? "Empty write" : change.kind === "added" ? "New file" : "Full write")
        : kind || diff,
      unknown ? (estimated ? "Estimated" : "Unknown") : ""].filter(Boolean).join(" · "),
  }
}

function editStats(change: RecordedChange) {
  const reconstructed = change.countsQuality === "reconstructed"
  return {
    operations: 1,
    additions: reconstructed ? 0 : change.additions ?? 0,
    deletions: reconstructed ? 0 : change.deletions ?? 0,
    estimatedAdditions: change.estimatedAdditions ?? 0,
    estimatedDeletions: change.estimatedDeletions ?? 0,
    reconstructedAdditions: reconstructed ? change.additions ?? 0 : 0,
    reconstructedDeletions: reconstructed ? change.deletions ?? 0 : 0,
    unknownAdditions: Number(change.additions === undefined && change.estimatedAdditions === undefined),
    unknownDeletions: Number(change.deletions === undefined && change.estimatedDeletions === undefined),
  }
}

export function HistoryNav(props: PaneProps & {
  changes: readonly RecordedChange[]
  selected: number
  width: number
  select: (index: number) => void
  page: (delta: number) => void
}) {
  const theme = () => props.context.theme.surface("dialog")
  const count = () => props.changes.length
  const arrowCells = () => props.width >= 6 ? arrowWidth : Number(props.width >= 3)
  const available = () => props.width - 2 * arrowCells()
  const slots = () => Math.max(0, Math.min(count(), Math.floor((available() + tabGap) / (minTabWidth + tabGap))))
  const tabWidth = () => slots() ? Math.min(maxTabWidth, Math.floor((available() + tabGap) / slots()) - tabGap) : 0
  const first = createMemo<{ path: string; index: number }>((previous) => {
    const path = props.changes[0].path
    const size = slots()
    const selected = props.selected
    if (!size) return { path, index: selected }
    // Keep the window still until selection crosses an edge; clamp again when it resizes.
    const start = previous?.path === path ? previous.index : selected - Math.floor(size / 2)
    const index = Math.max(0, selected - size + 1, Math.min(start, selected, count() - size))
    return { path, index }
  })
  const indices = createMemo(() => Array.from({ length: slots() }, (_, offset) => first().index + offset))
  const colors = createMemo(() => {
    const { background, text } = theme()
    const accent = text.feedback.info.base
    const normal = tint(background.base, text.base, 0.055)
    return {
      normal,
      hover: tint(background.base, text.base, 0.105),
      selected: tint(background.base, accent, 0.22),
      selectedHover: tint(background.base, accent, 0.30),
      line: tint(normal, text.base, 0.13),
      accent,
    }
  })

  function select(index: number) {
    if (index >= 0 && index < count()) props.select(index)
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    enabled: () => props.focused,
    priority: 10,
    commands: [
      { bind: "left", run: () => select(props.selected - 1) },
      { bind: "right", run: () => select(props.selected + 1) },
      { bind: "home", run: () => select(0) },
      { bind: "end", run: () => select(count() - 1) },
      { bind: "pageup", run: () => props.page(-1) },
      { bind: "pagedown", run: () => props.page(1) },
    ],
  }))

  const arrow = (symbol: string, delta: number) => {
    const enabled = () => props.selected + delta >= 0 && props.selected + delta < count()
    const hover = createHover()
    return (
      <box width={arrowCells()} height="100%" flexShrink={0} justifyContent="center" overflow="hidden"
        alignItems={delta < 0 ? "flex-start" : "flex-end"}
        backgroundColor={hover.hovered() && enabled() ? hoverBackground(theme()) : undefined}
        onMouseOver={hover.onMouseOver} onMouseOut={hover.onMouseOut}
        onMouseUp={leftClick(() => {
          if (!enabled()) return
          props.focus()
          select(props.selected + delta)
        })}>
        <text wrapMode="none" selectable={false}
          fg={!enabled() ? theme().text.faint : props.focused ? colors().accent : theme().text.base}>{symbol}</text>
      </box>
    )
  }
  const metadata = createMemo(() => props.changes.map(recordMetadata))
  const record = () => metadata()[props.selected]
  const warning = () => props.changes[props.selected].incomplete ? theme().text.feedback.warning.base : theme().text.muted
  const statusRow = createMemo(() => {
    const fractionWidth = String(count()).length * 2 + 3
    return metadata().some(({ stamps, status }) =>
      status && Bun.stringWidth(stamps[0]) + status.length + fractionWidth + 2 > props.width)
  })
  const metadataLine = createMemo(() => {
    const { stamps, status } = record()
    const full = `${props.selected + 1} / ${count()}`
    const short = `${props.selected + 1}/${count()}`
    const available = props.width - (!statusRow() && status ? status.length + 1 : 0)
    for (const stamp of stamps) {
      const remaining = available - Bun.stringWidth(stamp) - 1
      if (remaining >= full.length) return { stamp, fraction: full }
      if (remaining >= short.length) return { stamp, fraction: short }
    }
    return { stamp: "", fraction: short }
  })
  const statusLabel = () => {
    const { status, shortStatus } = record()
    if (status.length <= props.width) return status
    return shortStatus.length <= props.width ? shortStatus : shortStatus.replace(" · Unknown", " ?")
  }
  const compactLabel = () => `#${props.selected + 1}`
  const compactGap = () => available() >= 3 ? tabGap : 0
  const compactCountsWidth = () => available() - compactLabel().length - changeMarkWidth - 2 * compactGap()

  return (
    <box flexShrink={0} overflow="hidden">
      <box flexDirection="row" height={slots() ? 3 : 1} flexShrink={0} overflow="hidden">
        {arrow("‹", -1)}
        <box flexGrow={1} minWidth={0} flexDirection="row" justifyContent="center" alignItems="center"
          gap={slots() ? tabGap : compactGap()} overflow="hidden" onMouseDown={leftClick(props.focus)}>
          <Show when={slots()} fallback={
            <>
              <Show when={available() > changeMarkWidth}>
                <text minWidth={0} flexShrink={1} wrapMode="none" truncate selectable={false} fg={colors().accent}>
                  {compactLabel()}
                </text>
              </Show>
              <Show when={available() >= changeMarkWidth}>
                <ChangeMark theme={theme()} kind={props.changes[props.selected].kind} />
              </Show>
              <Show when={compactCountsWidth() >= 5}>
                <Counts context={props.context} stats={editStats(props.changes[props.selected])} selectable={false}
                  format={{ showUnknown: true, width: compactCountsWidth() }} />
              </Show>
            </>
          }>
            <For each={indices()}>
              {(index) => {
                const [hover, setHover] = createSignal(false)
                const active = () => index === props.selected
                return (
                  <box width={tabWidth()} height={3} flexShrink={0} alignItems="center" overflow="hidden"
                    backgroundColor={active() ? (hover() ? colors().selectedHover : colors().selected)
                      : (hover() ? colors().hover : colors().normal)}
                    onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}
                    onMouseUp={leftClick(() => {
                      props.focus()
                      select(index)
                    })}>
                    <box flexDirection="row" height={1} maxWidth="100%" gap={tabGap}>
                      <text minWidth={0} flexShrink={1} wrapMode="none" truncate selectable={false}
                        fg={active() ? colors().accent : theme().text.muted}>{`#${index + 1}`}</text>
                      <ChangeMark theme={theme()} kind={props.changes[index].kind} />
                    </box>
                    <Counts context={props.context} stats={editStats(props.changes[index])} selectable={false}
                      format={{ showUnknown: true, width: tabWidth() }} />
                    <text height={1} wrapMode="none" selectable={false} fg={active() ? colors().accent : colors().line}>
                      {(active() ? "━" : "─").repeat(tabWidth())}
                    </text>
                  </box>
                )
              }}
            </For>
          </Show>
        </box>
        {arrow("›", 1)}
      </box>
      <box flexDirection="row" height={1} flexShrink={0} gap={1} justifyContent="space-between"
        overflow="hidden" onMouseDown={leftClick(props.focus)}>
        <box flexDirection="row" minWidth={0} flexShrink={1} gap={1}>
          <text minWidth={0} flexShrink={1} wrapMode="none" fg={theme().text.muted}>{metadataLine().stamp}</text>
          <Show when={!statusRow() && record().status}>
            <text wrapMode="none" flexShrink={0} fg={warning()}>{record().status}</text>
          </Show>
        </box>
        <text wrapMode="none" flexShrink={0} fg={theme().text.muted}>{metadataLine().fraction}</text>
      </box>
      <Show when={statusRow()}>
        <text height={1} wrapMode="none" truncate fg={warning()} onMouseDown={leftClick(props.focus)}>
          {statusLabel()}
        </text>
      </Show>
    </box>
  )
}
