import { changeMarkWidth, type CountColumns } from "./presentation"

/** The tree never gets narrower than this when the dialog has room. */
export const treeMinWidth = 18
/** The Diff pane never gets narrower than this when the dialog has room. */
export const detailMinWidth = 28
/** Cells taken by the vertical divider between both panes. */
export const splitterWidth = 1
/** Representative filename width used by the automatic layout. */
export const nameSampleWidth = 0.8
const minimumNameWidth = 6

export type TreeMetrics = {
  /** Display cell widths of every row name in the full, uncollapsed tree. */
  names: readonly number[]
  /** Nesting depth in levels; one level costs two indent cells. */
  depth: number
}

export type CountColumnsLike = Pick<CountColumns, "added" | "removed">

export function columnsWidth(columns: CountColumnsLike) {
  return columns.added + columns.removed + Number(columns.added > 0 && columns.removed > 0)
}

function sample(values: readonly number[], percentile: number) {
  if (!values.length) return 0
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * percentile))]!
}

function indentWidth(depth: number, content: number) {
  // Explorer caps indentation too; it must not crowd out the counts.
  return Math.min(Math.max(0, depth) * 2, Math.floor(content / 5))
}

export function splitBounds(width: number) {
  const content = Math.max(0, Math.floor(width))
  const available = Math.max(0, content - splitterWidth)
  if (!available) return { min: 0, max: 0 }
  const min = Math.min(treeMinWidth, available)
  const max = Math.max(min, Math.min(available, available - detailMinWidth))
  return { min, max }
}

export function clampTreeWidth(width: number, content: number, columns?: CountColumnsLike) {
  const bounds = splitBounds(content)
  const stats = columns ? columnsWidth(columns) : 0
  const min = Math.min(bounds.max, Math.max(bounds.min, stats ? stats + 4 + changeMarkWidth : 0))
  if (!Number.isFinite(width)) return min
  return Math.max(min, Math.min(bounds.max, Math.floor(width)))
}

export function autoTreeWidth(input: {
  width: number
  columns: CountColumnsLike
  metrics: TreeMetrics
}) {
  const content = Math.max(0, Math.floor(input.width))
  const bounds = splitBounds(content)
  if (!content) return 0
  const stats = columnsWidth(input.columns)
  const indent = indentWidth(input.metrics.depth, content)
  const structural = indent + 3 + changeMarkWidth + (stats ? stats + 1 : 0) + minimumNameWidth
  const desired = structural - minimumNameWidth +
    Math.max(minimumNameWidth, sample(input.metrics.names, nameSampleWidth))
  // Keep the suggested 25%-40% range, but never squeeze out the indentation,
  // the fixed count columns or a readable filename.
  const low = Math.min(bounds.max, Math.max(bounds.min, Math.ceil(content * 0.25), structural))
  const high = Math.max(low, Math.min(bounds.max, Math.max(Math.floor(content * 0.4), structural)))
  return Math.max(low, Math.min(high, desired))
}

export function splitLayout(input: {
  width: number
  columns: CountColumnsLike
  metrics: TreeMetrics
  preferred?: number
}) {
  const content = Math.max(0, Math.floor(input.width))
  if (!content) return { tree: 0, detail: 0, splitter: 0 }
  const tree = input.preferred && input.preferred > 0
    ? clampTreeWidth(input.preferred, content, input.columns)
    : autoTreeWidth(input)
  return {
    tree,
    splitter: splitterWidth,
    detail: Math.max(0, content - tree - splitterWidth),
  }
}
