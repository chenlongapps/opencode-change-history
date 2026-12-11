import { MouseButton, RGBA, type MouseEvent, type ScrollBoxRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { relativeLabel } from "../core/paths"
import type { ChangeKind, FileHistory, History, RecordedChange, Statistics } from "../core/types"
import type { HistoryState } from "../session-history"
import { createRollingStats, type MotionClock } from "./motion"

export type Context = Plugin.Context
export type HistoryProps = { context: Context; state: HistoryState }
export type PaneProps = { context: Context; focused: boolean; focus: () => void }
type CountsProps = Pick<Statistics,
  "additions" | "deletions" | "estimatedAdditions" | "estimatedDeletions" | "reconstructedAdditions" |
  "reconstructedDeletions" | "unknownAdditions" | "unknownDeletions">
type CountFormat = { hideZero?: boolean; showUnknown?: boolean; width?: number }
export type CountColumns = { added: number; removed: number }

export const visible = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "�")
export const inline = (text: string) => visible(text).replace(/[\r\n\t]/g, " ")
export const pathLabel = (path: string, directory: string) => inline(relativeLabel(path, directory))
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`
export const hasHunks = (change: RecordedChange) =>
  (change.diffQuality === "recorded" || change.diffQuality === "reconstructed" || change.diffQuality === "full") &&
  /^@@ /m.test(change.diff ?? "")

type Theme = Context["theme"]
export const changeKinds = {
  added: { mark: "A", name: "Added", color: (theme) => theme.diff.highlight.added },
  modified: { mark: "M", name: "Modified", color: (theme) => theme.text.feedback?.warning?.base },
  deleted: { mark: "D", name: "Deleted", color: (theme) => theme.diff.highlight.removed },
  moved: { mark: "R", name: "Renamed / Moved", color: (theme) => theme.text.feedback?.info?.base },
  write: { mark: "W", name: "Write", color: (theme) => theme.syntax?.keyword },
  unknown: { mark: "?", name: "Unknown", color: (theme) => theme.text.muted },
} satisfies Record<ChangeKind, { mark: string; name: string; color: (theme: Theme) => RGBA | undefined }>

export const changeMarkWidth = 1

export function latestChangeKind(file: FileHistory) {
  // Use the visible timeline order, including merged child sessions and undo boundaries.
  return file.changes.at(-1)?.kind ?? "unknown"
}

export function ChangeMark(props: { theme: Theme; kind: ChangeKind }) {
  const entry = () => changeKinds[props.kind]
  return (
    <text width={changeMarkWidth} height={1} flexShrink={0} wrapMode="none" selectable={false}
      fg={entry().color(props.theme) ?? props.theme.text.muted}>{entry().mark}</text>
  )
}

export function leftClick(action: () => void) {
  return (event: MouseEvent) => {
    if (event.button === MouseButton.LEFT) action()
  }
}

/** Mouse-over state for a clickable element, matching the official TUI's hover handling. */
export function createHover() {
  const [hovered, setHovered] = createSignal(false)
  return {
    hovered,
    onMouseOver: () => setHovered(true),
    onMouseOut: () => setHovered(false),
  }
}

/** Official inline-link hover color; falls back for partial test and preview themes. */
export function hoverColor(theme: Context["theme"]) {
  return theme.text.action?.secondary?.hovered ?? theme.text.base
}

/** Official row/button hover surface; partial themes simply skip the band. */
export function hoverBackground(theme: Context["theme"]) {
  return theme.background.raised?.high
}

export function tint(surface: RGBA, foreground: RGBA, amount: number) {
  const overlay = foreground.a * amount
  const base = surface.a * (1 - overlay)
  const alpha = base + overlay
  if (!alpha) return surface
  return RGBA.fromValues(
    (surface.r * base + foreground.r * overlay) / alpha,
    (surface.g * base + foreground.g * overlay) / alpha,
    (surface.b * base + foreground.b * overlay) / alpha,
    alpha,
  )
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function takeStart(text: string, width: number) {
  let used = 0
  let result = ""
  for (const { segment } of graphemes.segment(text)) {
    const cells = Bun.stringWidth(segment)
    if (used + cells > width) break
    result += segment
    used += cells
  }
  return result
}

function takeEnd(text: string, width: number) {
  const result: string[] = []
  let used = 0
  for (const { segment } of Array.from(graphemes.segment(text)).reverse()) {
    const cells = Bun.stringWidth(segment)
    if (used + cells > width) break
    result.push(segment)
    used += cells
  }
  return result.reverse().join("")
}

/** Fit the path into terminal cells, spending the available width on the filename first. */
export function pathTail(path: string, width: number): string {
  if (Bun.stringWidth(path) <= width) return path
  if (width < 2) return width === 1 ? "…" : ""
  const suffix = takeEnd(path, width - 1)
  const separator = suffix.indexOf("/")
  return `…${separator < 0 || separator === suffix.length - 1 ? suffix : suffix.slice(separator)}`
}

function extensionOf(text: string) {
  const separator = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"))
  const dot = text.lastIndexOf(".")
  return dot > separator + 1 && dot < text.length - 1 ? text.slice(dot) : ""
}

/**
 * Fit a name into terminal cells while keeping both ends readable. The suffix is
 * sized to keep the extension (and a little of the stem) visible.
 */
export function middleEllipsis(text: string, width: number): string {
  const available = Math.max(0, Math.floor(width))
  const cells = Bun.stringWidth(text)
  if (cells <= available) return text
  if (available <= 0) return ""
  if (available === 1) return "…"
  const extension = Bun.stringWidth(extensionOf(text))
  const tailWidth = Math.min(available - 2, Math.max(Math.floor(available * 0.4), extension))
  const tail = takeEnd(text, tailWidth)
  const head = takeStart(text, available - 1 - Bun.stringWidth(tail))
  return `${head}…${tail}`
}

// Keep the last successful view mounted during a reload.
export function useHistory(state: () => HistoryState, keepOnError = false) {
  return createMemo<Extract<HistoryState, { status: "ready" }> | undefined>((previous) => {
    const current = state()
    if (current.status === "loading" || (keepOnError && current.status === "error")) return previous
    return current.status === "ready" ? current : undefined
  })
}

// A live update can insert or move rows above the viewport. Keep the first
// surviving visible row in place while OpenTUI lays out the updated content.
export function keepScrollPosition(ids: () => readonly string[], getScroll: () => ScrollBoxRenderable | undefined) {
  createEffect(on(ids, (_current, previous) => {
    const scroll = getScroll()
    if (!scroll?.scrollTop || !previous) return
    const top = scroll.viewport.screenY
    const bottom = top + scroll.viewport.height
    const children = new Map(scroll.getChildren().map((child) => [child.id, child]))
    for (const id of previous) {
      const child = children.get(id)
      if (!child || child.y >= bottom || child.y + child.height <= top) continue
      scroll.afterLayout(scroll.anchor(child))
      break
    }
  }))
}

const compactCounts = [3, 2, 1].map((maximumSignificantDigits) =>
  new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits }))

function fitCount(label: string, width: number) {
  if (width < 1) return ""
  if (label.length <= width) return label
  // Keep the sign, the approximate marker and the unknown marker while replacing the value.
  const sign = label[0] === "?" ? "" : label[0] ?? ""
  const rest = label.slice(sign.length)
  const estimated = rest.startsWith("~")
  const suffix = rest.endsWith("?") ? "?" : ""
  const value = Number(rest.slice(estimated ? 1 : 0, suffix ? -1 : undefined))
  const budget = width - sign.length - suffix.length
  if (budget < 1) return suffix || "…"
  if (!Number.isFinite(value)) return suffix || "…"
  // Compact and scientific forms are rounded, so they are marked approximate as well.
  for (const formatter of compactCounts) {
    const compact = formatter.format(value)
    if (`~${compact}`.length <= budget) return `${sign}~${compact}${suffix}`
  }
  for (const precision of [2, 1, 0]) {
    const scientific = value.toExponential(precision).replace("e+", "e")
    if (`~${scientific}`.length <= budget) return `${sign}~${scientific}${suffix}`
  }
  return `${sign}…${suffix}`
}

export function countLabels(stats: CountsProps & Pick<Statistics, "operations">, format: CountFormat = {}) {
  function label(sign: string, exact: number, estimated: number, unknown: number) {
    const known = exact + estimated
    const approximate = estimated > 0
    const marker = approximate ? "~" : ""
    // Unknown counts are never hidden by an approximate value; both markers are shown.
    if (unknown > 0) return known > 0 ? `${sign}${marker}${known}?` : "?"
    if (known === 0) return format.hideZero ? "" : `${sign}${marker}${known}`
    return `${sign}${marker}${known}`
  }
  // Reconstructed counts are exact by construction and are never shown with `~`.
  const added = label("+", stats.additions + stats.reconstructedAdditions,
    stats.estimatedAdditions, stats.unknownAdditions)
  const removed = label("-", stats.deletions + stats.reconstructedDeletions,
    stats.estimatedDeletions, stats.unknownDeletions)
  if (format.width === undefined) return { added, removed }
  const columns = fitCountColumns({ added: added.length, removed: removed.length }, format.width)
  return { added: fitCount(added, columns.added), removed: fitCount(removed, columns.removed) }
}

export function countColumns(stats: Iterable<Statistics>, format?: CountFormat): CountColumns {
  const columns = { added: 0, removed: 0 }
  for (const entry of stats) {
    const counts = countLabels(entry, format)
    columns.added = Math.max(columns.added, counts.added.length)
    columns.removed = Math.max(columns.removed, counts.removed.length)
  }
  return columns
}

export function countsWidth(labels: CountColumns | { added: string; removed: string }) {
  const cells = (value: number | string) => typeof value === "string" ? value.length : value
  return cells(labels.added) + cells(labels.removed) + Number(!!labels.added && !!labels.removed)
}

export function fitCountColumns(columns: CountColumns, width: number): CountColumns {
  if (countsWidth(columns) <= width) return columns
  const cells = Math.max(0, width - Number(columns.added > 0 && columns.removed > 0))
  const added = Math.min(columns.added, Math.max(Math.floor(cells / 2), cells - columns.removed))
  return { added, removed: cells - added }
}

export function Counts(props: {
  context: Context
  stats: CountsProps & Pick<Statistics, "operations">
  columns?: CountColumns
  format?: CountFormat
  selectable?: boolean
}) {
  const labels = createMemo(() => {
    const { added, removed } = countLabels(props.stats, props.format)
    const columns = props.columns
    return columns ? { added: fitCount(added, columns.added), removed: fitCount(removed, columns.removed) } : { added, removed }
  })
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <Show when={props.columns?.added ?? labels().added}>
        <text fg={props.context.theme.diff.highlight.added} width={props.columns?.added} selectable={props.selectable ?? true}
          wrapMode="none" textAlign="right">{labels().added}</text>
      </Show>
      <Show when={props.columns?.removed ?? labels().removed}>
        <text fg={props.context.theme.diff.highlight.removed} width={props.columns?.removed} selectable={props.selectable ?? true}
          wrapMode="none" textAlign="right">{labels().removed}</text>
      </Show>
    </box>
  )
}

export function Totals(props: { context: Context; stats: Statistics; clock?: MotionClock }) {
  const values = createRollingStats(() => props.stats, props.clock)
  return (
    <box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1} minHeight={1} overflow="hidden">
      <Counts context={props.context} stats={values()} format={{ hideZero: true, showUnknown: true }} />
      <text wrapMode="none" truncate fg={props.context.theme.text.muted}>{plural(values().operations, "edit")}</text>
    </box>
  )
}

export function Summary(props: { context: Context; stats: Statistics; files?: number; width: number }) {
  const theme = () => props.context.theme
  const countsFormat = { hideZero: true } as const
  const layout = createMemo(() => {
    const { files, stats, width } = props
    const counts = countsWidth(countLabels(stats, countsFormat))
    const caption = `${files === undefined ? "" : `${plural(files, "file")} · `}${plural(stats.operations, "edit")}`
    const incomplete = stats.incomplete ? `Partial · ${stats.incomplete} incomplete` : ""
    const rebuiltCounts = stats.reconstructedAdditions || stats.reconstructedDeletions
      ? ` (+${stats.reconstructedAdditions}/-${stats.reconstructedDeletions})`
      : ""
    const rebuilt = stats.reconstructed ? `${stats.reconstructed} reconstructed${rebuiltCounts}` : ""
    const partial = [incomplete, rebuilt].filter(Boolean).join(" · ")
    const short = [stats.incomplete ? `Partial ${stats.incomplete}` : "", stats.reconstructed ? `${stats.reconstructed} reconstructed` : ""]
      .filter(Boolean).join(" · ")
    const needed = caption.length + (counts ? counts + 2 : 0)
    if (needed + (partial ? partial.length + 2 : 0) <= width) return { caption, status: partial, counts, gap: 2 }
    if (needed + (short ? short.length + 2 : 0) <= width) return { caption, status: short, counts, gap: 2 }
    const label = caption.length + (short ? short.length + 1 : 0) <= width
      ? caption : `${files === undefined ? "" : `${files}f `}${stats.operations}e`
    return { caption: label, status: short, counts: 0, gap: 1, below: counts <= width ? counts : 0 }
  })
  return (
    <box flexShrink={0} overflow="hidden">
      <box height={1} flexShrink={0} flexDirection="row" gap={layout().gap} overflow="hidden">
        <text wrapMode="none" truncate minWidth={0} flexShrink={1} fg={theme().text.muted}>{layout().caption}</text>
        <Show when={layout().counts}>
          <Counts context={props.context} stats={props.stats} format={countsFormat} />
        </Show>
        <Show when={layout().status}>
          {(label) => <text wrapMode="none" truncate minWidth={0} flexShrink={1}
            fg={theme().text.feedback.warning.base}>{label()}</text>}
        </Show>
      </box>
      <Show when={layout().below}>
        <Counts context={props.context} stats={props.stats} format={countsFormat} />
      </Show>
    </box>
  )
}

export function HistoryStatus(props: HistoryProps & { history?: History; compact?: boolean }) {
  const theme = () => props.context.theme
  const staged = () => props.history?.staged ? "Staged undo hides later edits" : ""
  const status = () => {
    if (props.state.status === "error") return inline(props.state.message)
    if (props.state.status === "loading" && !props.history) return "Loading changes…"
    if (props.history?.files.length === 0) return "No recorded file changes."
  }
  const message = () => props.compact ? [status(), staged()].filter(Boolean).join(" · ") : status()
  return (
    <>
      <Show when={message()}>
        {(value) => <text wrapMode={props.compact ? "none" : "word"} truncate={props.compact}
          fg={props.state.status === "error" ? theme().text.feedback.error.base : theme().text.muted}>
          {value()}
        </text>}
      </Show>
      <Show when={!props.compact && props.history?.incomplete}>
        {(count) => <text fg={theme().text.muted}>{`Partial · ${count()} incomplete`}</text>}
      </Show>
      <Show when={!props.compact && props.history?.partialDiffs}>
        {(count) => <text fg={theme().text.muted}>{plural(count(), "partial Diff")}</text>}
      </Show>
      <Show when={!props.compact && props.history?.reconstructed}>
        {(count) => <text fg={theme().text.muted}>{`${count()} reconstructed from session history${
          props.history!.reconstructedAdditions || props.history!.reconstructedDeletions
            ? ` (+${props.history!.reconstructedAdditions}/-${props.history!.reconstructedDeletions})`
            : ""
        }`}</text>}
      </Show>
      <Show when={!props.compact && staged()}>
        {(value) => <text fg={theme().text.muted}>{value()}</text>}
      </Show>
    </>
  )
}

export type Hint = readonly [key: string, label: string, action?: () => void]

export function KeyHints(props: { context: Context; items: readonly Hint[]; singleLine?: boolean }) {
  const theme = () => props.context.theme
  return (
    <box flexDirection="row" flexWrap={props.singleLine ? "no-wrap" : "wrap"}
      height={props.singleLine ? 1 : undefined} columnGap={2} flexShrink={0} overflow="hidden">
      <For each={props.items}>
        {([key, label, action]) => {
          const hover = createHover()
          return (
            <text wrapMode="none" selectable={false} flexShrink={0}
              onMouseOver={action && hover.onMouseOver} onMouseOut={action && hover.onMouseOut}
              onMouseUp={action && leftClick(action)}
              fg={action && hover.hovered() ? hoverColor(theme()) : theme().text.muted}>
              <span style={{ fg: theme().text.base }}>{key}</span>{label ? ` ${label}` : ""}
            </text>
          )
        }}
      </For>
    </box>
  )
}
