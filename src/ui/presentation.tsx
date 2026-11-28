import { MouseButton, type MouseEvent, type ScrollBoxRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, For, Match, on, Show, Switch } from "solid-js"
import { relativeLabel } from "../core/paths"
import type { History, Statistics } from "../core/types"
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

function formatCount(sign: "+" | "-", known: number, unknown: number) {
  if (!unknown) return known ? `${sign}${known}` : ""
  return known ? `${sign}${known}+?` : `${sign}?`
}

export function countLabels(stats: CountsProps) {
  return {
    added: formatCount("+", stats.additions, stats.unknownAdditions),
    removed: formatCount("-", stats.deletions, stats.unknownDeletions),
  }
}

export function countColumns(stats: readonly CountsProps[], width: number): CountColumns {
  const limit = Math.max(3, Math.floor(width / 4))
  const columns = { added: 3, removed: 3 }
  for (const entry of stats) {
    const counts = countLabels(entry)
    columns.added = Math.min(limit, Math.max(columns.added, counts.added.length))
    columns.removed = Math.min(limit, Math.max(columns.removed, counts.removed.length))
  }
  return columns
}

export function Counts(props: { context: Context; stats: CountsProps; columns?: CountColumns }) {
  const labels = createMemo(() => countLabels(props.stats))
  const fitted = (kind: keyof CountColumns) => {
    const label = labels()[kind]
    const width = props.columns?.[kind]
    return width && label.length > width ? label[0] + pathTail(label.slice(1), width - 1) : label
  }
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <Show when={props.columns || labels().added}>
        <text fg={props.context.theme.diff.highlight.added} width={props.columns?.added}
          wrapMode="none" textAlign="right">{fitted("added")}</text>
      </Show>
      <Show when={props.columns || labels().removed}>
        <text fg={props.context.theme.diff.highlight.removed} width={props.columns?.removed}
          wrapMode="none" textAlign="right">{fitted("removed")}</text>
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

export function HistoryStatus(props: HistoryProps & { history?: History; incomplete?: number }) {
  const theme = () => props.context.theme
  const incomplete = () => props.incomplete ?? props.history?.incomplete
  return (
    <>
      <Switch>
        <Match when={props.state.status === "error" ? props.state.message : undefined}>
          {(message) => <text fg={theme().text.feedback.error.base}>{message()}</text>}
        </Match>
        <Match when={props.state.status === "loading" && !props.history}>
          <text fg={theme().text.muted}>Loading changes…</text>
        </Match>
        <Match when={props.history?.files.length === 0}>
          <text fg={theme().text.muted}>No recorded file changes.</text>
        </Match>
      </Switch>
      <Show when={incomplete() || props.history?.staged}>
        <box flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Show when={incomplete()}>
            {(count) => <text fg={theme().text.muted}>{count()} incomplete · ? unknown</text>}
          </Show>
          <Show when={props.history?.staged}>
            <text fg={theme().text.muted}>Staged undo hides later edits</text>
          </Show>
        </box>
      </Show>
    </>
  )
}

export type Hint = readonly [key: string, label: string, action?: () => void]

export function KeyHints(props: { context: Context; items: readonly Hint[] }) {
  const theme = () => props.context.theme
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={0}>
      <For each={props.items}>
        {([key, label, action]) => (
          <text wrapMode="none" selectable={false} onMouseUp={action && leftClick(action)} fg={theme().text.muted}>
            <span style={{ fg: theme().text.base }}>{key}</span>{` ${label}`}
          </text>
        )}
      </For>
    </box>
  )
}
