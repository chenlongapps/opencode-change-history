import { MouseButton, type MouseEvent, type ScrollBoxRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, For, on, Show } from "solid-js"
import { relativeLabel } from "../core/paths"
import type { History, RecordedChange, Statistics } from "../core/types"
import type { HistoryState } from "../session-history"

export type Context = Plugin.Context
export type HistoryProps = { context: Context; state: HistoryState }
export type PaneProps = { context: Context; focused: boolean; focus: () => void }
type CountsProps = Pick<Statistics, "additions" | "deletions" | "unknownAdditions" | "unknownDeletions">
export type CountColumns = { added: number; removed: number }

export const visible = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "�")
export const inline = (text: string) => visible(text).replace(/[\r\n\t]/g, " ")
export const pathLabel = (path: string, directory: string) => inline(relativeLabel(path, directory))
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`
export const hasHunks = (change: RecordedChange) => change.diffQuality === "recorded" && /^@@ /m.test(change.diff ?? "")

export function leftClick(action: () => void) {
  return (event: MouseEvent) => {
    if (event.button === MouseButton.LEFT) action()
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Fit the path into terminal cells, spending the available width on the filename first. */
export function pathTail(path: string, width: number): string {
  if (Bun.stringWidth(path) <= width) return path
  if (width < 2) return width === 1 ? "…" : ""
  const tail = []
  let available = width - 1
  for (const { segment } of Array.from(graphemes.segment(path)).reverse()) {
    const cells = Bun.stringWidth(segment)
    if (cells > available) break
    tail.push(segment)
    available -= cells
  }
  const suffix = tail.reverse().join("")
  const separator = suffix.indexOf("/")
  return `…${separator < 0 ? suffix : suffix.slice(separator)}`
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

export function countLabels(stats: CountsProps & Pick<Statistics, "operations">) {
  return {
    added: stats.operations > stats.unknownAdditions ? `+${stats.additions}` : "",
    removed: stats.operations > stats.unknownDeletions ? `-${stats.deletions}` : "",
  }
}

export function countColumns(stats: readonly Statistics[]): CountColumns {
  const columns = { added: 0, removed: 0 }
  for (const entry of stats) {
    const counts = countLabels(entry)
    columns.added = Math.max(columns.added, counts.added.length)
    columns.removed = Math.max(columns.removed, counts.removed.length)
  }
  return columns
}

export function countsWidth(labels: CountColumns | { added: string; removed: string }) {
  const cells = (value: number | string) => typeof value === "string" ? value.length : value
  return cells(labels.added) + cells(labels.removed) + Number(!!labels.added && !!labels.removed)
}

export function Counts(props: {
  context: Context
  stats: CountsProps & Pick<Statistics, "operations">
  columns?: CountColumns
}) {
  const labels = createMemo(() => countLabels(props.stats))
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <Show when={props.columns?.added || labels().added}>
        <text fg={props.context.theme.diff.highlight.added} width={props.columns?.added}
          wrapMode="none" textAlign="right">{labels().added}</text>
      </Show>
      <Show when={props.columns?.removed || labels().removed}>
        <text fg={props.context.theme.diff.highlight.removed} width={props.columns?.removed}
          wrapMode="none" textAlign="right">{labels().removed}</text>
      </Show>
    </box>
  )
}

export function Totals(props: { context: Context; stats: Statistics }) {
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={2} minHeight={1}>
      <Counts context={props.context} stats={props.stats} />
      <text fg={props.context.theme.text.muted}>{plural(props.stats.operations, "edit")}</text>
    </box>
  )
}

export function Summary(props: { context: Context; stats: Statistics; files?: number; width: number }) {
  const theme = () => props.context.theme
  const layout = createMemo(() => {
    const { files, stats, width } = props
    const counts = countsWidth(countLabels(stats))
    const caption = `${files === undefined ? "" : `${plural(files, "file")} · `}${plural(stats.operations, "edit")}`
    const partial = stats.incomplete ? `Partial · ${stats.incomplete} incomplete` : ""
    const short = stats.incomplete ? `Partial ${stats.incomplete}` : ""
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
          <Counts context={props.context} stats={props.stats} />
        </Show>
        <Show when={layout().status}>
          {(label) => <text wrapMode="none" truncate minWidth={0} flexShrink={1}
            fg={theme().text.feedback.warning.base}>{label()}</text>}
        </Show>
      </box>
      <Show when={layout().below}>
        <Counts context={props.context} stats={props.stats} />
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
        {([key, label, action]) => (
          <text wrapMode="none" selectable={false} flexShrink={0}
            onMouseUp={action && leftClick(action)} fg={theme().text.muted}>
            <span style={{ fg: theme().text.base }}>{key}</span>{label ? ` ${label}` : ""}
          </text>
        )}
      </For>
    </box>
  )
}
