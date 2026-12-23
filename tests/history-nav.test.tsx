import { expect, test } from "bun:test"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { RecordedChange } from "../src/core/types"
import { HistoryNav } from "../src/ui/history-nav"
import type { Context } from "../src/ui/presentation"

const base = RGBA.fromHex("#eeeeee")
const muted = RGBA.fromHex("#a8a8a8")
const faint = RGBA.fromHex("#666666")
const accent = RGBA.fromHex("#aac9ff")
const background = RGBA.fromHex("#181818")
const hoverBackground = RGBA.fromHex("#2a2a2a")
const added = RGBA.fromHex("#a0d070")
const removed = RGBA.fromHex("#f07090")
const warning = RGBA.fromHex("#e6bc60")
const keyword = RGBA.fromHex("#d0a0f0")
const theme = {
  text: { base, muted, faint, feedback: { info: { base: accent }, warning: { base: warning } } },
  background: { base: background, raised: { base: background, high: hoverBackground } },
  diff: { highlight: { added, removed } },
  syntax: { keyword },
  surface: () => theme,
}

function change(index: number, overrides: Partial<RecordedChange> = {}): RecordedChange {
  return {
    path: "/work/changes.tsx", id: String(index), sessionID: "ses_one", messageID: "msg_one",
    toolCallID: String(index), tool: "edit", time: 1790000000000 + index * 1000, timeSource: "completion", turn: 1,
    kind: "modified", diffQuality: "recorded", diff: "@@ -1 +1 @@\n-old\n+new\n",
    source: "metadata", additions: index, deletions: 2, incomplete: false, ...overrides,
  }
}

async function history(changes: RecordedChange[], initialWidth: number) {
  const [width, setWidth] = createSignal(initialWidth)
  const [selected, select] = createSignal(changes.length - 1)
  const [focused, setFocused] = createSignal(false)
  const focus = () => setFocused(true)
  let layer!: () => KeymapLayer
  const context = { theme, keymap: { layer: (factory: () => KeymapLayer) => { layer = factory } } } as unknown as Context
  const ui = await testRender(() => (
    <box backgroundColor={background}>
      <HistoryNav context={context} changes={changes} selected={selected()} width={width()}
        select={select} page={() => {}} focused={focused()} focus={focus} />
      <text>Diff starts here</text>
    </box>
  ), { width: initialWidth, height: 8 })
  await ui.flush()
  return {
    ...ui, selected, focused,
    rows: () => ui.captureCharFrame().split("\n"),
    tabs: () => [...ui.captureCharFrame().split("\n")[0].matchAll(/#(\d+)/g)].map((match) => Number(match[1])),
    resize: async (next: number) => {
      setWidth(next)
      ui.resize(next, 8)
      await ui.flush()
    },
    press: async (key: string) => {
      const enabled = layer().enabled
      expect(typeof enabled === "function" ? enabled() : enabled).toBe(true)
      await layer().commands?.find((item) => item.bind === key)?.run()
      await ui.flush()
    },
    at: (x: number, y: number) => {
      let start = 0
      return ui.captureSpans().lines[y].spans.find(({ width }) => {
        start += width
        return start > x
      })
    },
  }
}

test.each([
  { count: 1, width: 60, slots: 1, tabWidth: 20 },
  { count: 4, width: 73, slots: 4, tabWidth: 16 },
  { count: 7, width: 94, slots: 7, tabWidth: 12 },
  { count: 20, width: 55, slots: 4, tabWidth: 12 },
  { count: 100, width: 30, slots: 2, tabWidth: 12 },
])("renders $count edits in $width columns as equal-width terminal tabs", async ({ count, width, slots, tabWidth }) => {
  await using ui = await history(Array.from({ length: count }, (_, index) => change(index + 1)), width)
  const [numbers, counts, underline, metadata, diff] = ui.rows()
  expect(ui.tabs()).toEqual(Array.from({ length: slots }, (_, index) => count - slots + index + 1))
  expect(underline.match(/[─━]+/g)?.map((line) => line.length)).toEqual(Array(slots).fill(tabWidth))
  expect(underline.match(/━+/g)).toEqual(["━".repeat(tabWidth)])
  expect(numbers).not.toContain("[")
  expect(counts[0]).toBe("‹")
  expect(counts[width - 1]).toBe("›")
  expect(ui.at(width - 1, 1)?.fg).toEqual(faint)
  const x = counts.indexOf(`+${count} -2`)
  expect(ui.at(x, 1)?.fg).toEqual(added)
  expect(ui.at(x + `+${count} `.length, 1)?.fg).toEqual(removed)
  expect(metadata).toMatch(new RegExp(`Turn 1\\s+${count} / ${count}$`))
  expect(diff).toStartWith("Diff starts here")
})

test("each timeline entry keeps its own themed operation marker in tabs and compact navigation", async () => {
  const kinds = [
    ["added", "A", added], ["modified", "M", warning], ["deleted", "D", removed],
    ["moved", "R", accent], ["write", "W", keyword], ["unknown", "?", muted],
  ] as const
  await using ui = await history(kinds.map(([kind], index) => change(index + 1, { kind })), 94)
  const row = ui.rows()[0]
  for (const [index, [, mark, color]] of kinds.entries()) {
    const label = `#${index + 1} ${mark}`
    expect(row).toContain(label)
    const x = row.indexOf(label) + label.length - 1
    expect(ui.at(x, 0)?.fg).toEqual(color)
    expect(ui.at(x, 0)?.bg).toEqual(ui.at(x - 1, 0)?.bg)
  }

  await ui.resize(10)
  expect(ui.rows()[0]).toContain("#6 ?")
  await ui.mockMouse.click(0, 0)
  for (const [, mark] of kinds.toReversed().slice(1)) {
    expect(ui.rows()[0]).toContain(`#${ui.selected() + 1} ${mark}`)
    if (ui.selected() > 0) await ui.press("left")
  }
  await ui.resize(1)
  expect(ui.rows()[0]).toBe("A")
})

test("slides only at the edges, keeps the tab visible on resize and clicks any tab cell", async () => {
  await using ui = await history(Array.from({ length: 100 }, (_, index) => change(index + 1)), 55)
  const x = ui.rows()[2].indexOf("─")
  const idle = ui.at(x, 0)?.bg
  expect(idle).not.toEqual(background)
  await ui.mockMouse.moveTo(x, 1)
  await ui.flush()
  expect(ui.at(x, 0)?.bg).not.toEqual(idle)
  await ui.mockMouse.moveTo(0, 4)
  await ui.flush()
  expect(ui.at(x, 0)?.bg).toEqual(idle)
  await ui.mockMouse.click(x, 2)
  await ui.flush()
  expect(ui.selected()).toBe(96)
  expect(ui.focused()).toBe(true)
  expect(ui.at(x, 0)?.bg).not.toEqual(idle)
  await ui.press("left")
  expect(ui.tabs()).toEqual([96, 97, 98, 99])
  await ui.press("right")
  expect(ui.tabs()).toEqual([96, 97, 98, 99])
  await ui.press("home")
  expect(ui.tabs()).toEqual([1, 2, 3, 4])
  expect(ui.at(0, 1)?.fg).toEqual(faint)
  await ui.mockMouse.click(0, 1)
  expect(ui.selected()).toBe(0)
  await ui.press("end")
  await ui.resize(19)
  expect(ui.rows()[3]).toMatch(/^\p{Nd}{2}.\p{Nd}{2}.\p{Nd}{2} T1 100\/100$/u)
  await ui.resize(17)
  expect(ui.tabs()).toEqual([100])
  await ui.resize(15)
  expect(ui.rows()[0]).toMatch(/^‹\s+#100\s+.*›$/)
  expect(ui.rows()[1]).toMatch(/^\p{Nd}{2}.\p{Nd}{2} 100 \/ 100$/u)
})

test("hovers only the enabled navigation arrow", async () => {
  await using ui = await history([change(1), change(2)], 60)
  expect(ui.at(0, 1)?.bg).not.toEqual(hoverBackground)
  expect(ui.at(59, 1)?.bg).not.toEqual(hoverBackground)

  await ui.mockMouse.moveTo(0, 1)
  await ui.flush()
  expect(ui.at(0, 1)?.bg).toEqual(hoverBackground)

  await ui.mockMouse.moveTo(59, 1)
  await ui.flush()
  expect(ui.at(59, 1)?.bg).not.toEqual(hoverBackground)
  expect(ui.at(0, 1)?.bg).not.toEqual(hoverBackground)
})

test("renders submitted-write estimates as approximate counts and status", async () => {
  await using ui = await history([
    change(1, {
      kind: "added", additions: undefined, deletions: 0, estimatedAdditions: 34,
      diffQuality: "partial", incomplete: true,
    }),
    change(2, { additions: 29, deletions: 2, estimatedAdditions: 34, incomplete: true }),
  ], 100)
  expect(ui.rows()[1]).toContain("+~34 -0")
  expect(ui.rows()[1]).toContain("+~63 -2")
  const x = ui.rows()[2].indexOf("─")
  await ui.mockMouse.click(x, 0)
  await ui.flush()
  const status = ui.rows().join("\n")
  expect(status).toContain("Added")
  expect(status).toContain("Partial preview")
  expect(status).toContain("Estimated counts")
})

test("marks reconstructed edits and confirmed no-change writes in the history status", async () => {
  await using ui = await history([
    change(1, { diffQuality: "reconstructed", countsQuality: "reconstructed", source: "reconstructed", additions: 2, deletions: 1, incomplete: false }),
    change(2, { diffQuality: "reconstructed", countsQuality: "reconstructed", source: "reconstructed", additions: 0, deletions: 0, noChanges: true, incomplete: false }),
  ], 100)
  expect(ui.rows()[1]).toContain("+2 -1")
  expect(ui.rows()[1]).not.toContain("~")
  const x = ui.rows()[2].indexOf("─")
  await ui.mockMouse.click(x, 0)
  await ui.flush()
  expect(ui.rows().join("\n")).toContain("Reconstructed")
  await ui.press("right")
  expect(ui.rows().join("\n")).toContain("Reconstructed · No Changes")
  expect(ui.rows().join("\n")).not.toContain("No Diff")
})

test("shows full writes as exact written volume without approximate markers", async () => {
  await using ui = await history([
    change(1, {
      tool: "write", kind: "modified", additions: 78, deletions: 0,
      countsQuality: "derived", diffQuality: "full",
      diff: "--- a.tsx\n+++ a.tsx\n@@ -0,0 +1,1 @@\n+line\n",
    }),
  ], 100)
  expect(ui.rows()[1]).toContain("+78")
  expect(ui.rows()[1]).not.toContain("~")
  const x = ui.rows()[2].indexOf("─")
  await ui.mockMouse.click(x, 0)
  await ui.flush()
  const status = ui.rows().join("\n")
  expect(status).toContain("Full write")
  expect(status).not.toContain("Counts unknown")
})

test("omits unknown counts and marks any abbreviated value as approximate", async () => {
  await using ui = await history([
    change(1, { additions: 0, deletions: undefined, diffQuality: "partial", incomplete: true }),
    change(2, { additions: 12_345_678, deletions: 98_765_432 }),
    change(3, { additions: undefined, deletions: undefined, diffQuality: "missing", incomplete: true }),
  ], 42)
  expect(ui.rows()[1]).toContain("+0")
  expect(ui.rows()[1]).toContain("+~12M -~99M")
  expect(ui.rows()[1]).not.toContain("?")
  expect(ui.rows()[4]).toContain("Counts unknown")
  const x = ui.rows()[2].indexOf("─")
  await ui.mockMouse.click(x, 0)
  await ui.flush()
  expect(ui.rows()[4]).toContain("Partial preview")
  expect(ui.rows()[4]).toContain("Some counts unknown")
  expect(ui.rows()[5]).toStartWith("Diff starts here")
  await ui.press("right")
  expect(ui.rows()[4].trim()).toBe("")
  expect(ui.rows()[5]).toStartWith("Diff starts here")
  await ui.press("home")
  await ui.resize(12)
  expect(ui.rows()[2]).toStartWith("Partial")
})

test("shows inferred copies with the existing operation marker and unknown counts", async () => {
  await using ui = await history([change(1, {
    tool: "shell", source: "inferred", diff: undefined, diffQuality: "missing",
    additions: undefined, deletions: undefined, countsQuality: "unknown", incomplete: true,
  })], 90)
  const frame = ui.rows().join("\n")
  expect(frame).toContain("Copy · Shell · Inferred")
  expect(ui.rows()[0]).toContain("M")
  expect(ui.rows()[1]).not.toMatch(/[?+-]/)
})
