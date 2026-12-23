import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender, useRenderer } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { aggregate, sumStatistics } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import type { FileHistory } from "../src/core/types"
import type { HistoryState } from "../src/session-history"
import { ChangesDialog } from "../src/ui/changes"
import { createExplorer, Explorer } from "../src/ui/explorer"
import type { Context } from "../src/ui/presentation"
import { assistant, completed, edit, user } from "./fixtures/messages"

const base = RGBA.fromHex("#eeeeee")
const muted = RGBA.fromHex("#aaaaaa")
const border = RGBA.fromHex("#555555")
const black = RGBA.fromHex("#000000")
const added = RGBA.fromHex("#a0d070")
const removed = RGBA.fromHex("#f07090")
const theme = {
  text: {
    base, muted, faint: border, action: { secondary: { hovered: base } },
    feedback: { info: { base }, warning: { base }, error: { base }, success: { base } },
  },
  border: { base: border },
  background: { base: black, raised: { base: border, high: border } },
  diff: { highlight: { added, removed } },
  scrollbar: { base: border },
  surface: () => theme,
}

function file(path: string, counts: Partial<FileHistory> = {}): FileHistory {
  return {
    path, changes: [], lastModified: 0, operations: 1, additions: 0, deletions: 0, estimatedAdditions: 0,
    estimatedDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, reconstructed: 0,
    unknownAdditions: 0, unknownDeletions: 0, incomplete: 0, partialDiffs: 0, inferred: 0, inferredAdditions: 0, inferredDeletions: 0, issues: 0, reasons: {}, ...counts,
  }
}

function ready(files: FileHistory[]): HistoryState {
  return { status: "ready", directory: "/work", history: { files, staged: false, ...sumStatistics(files) } }
}

const files = [
  file("/work/tests/history-nav.test.tsx", { additions: 160, deletions: 7 }),
  file("/work/tests/changes-sidebar.test.tsx", { additions: 2, deletions: 1 }),
  file("/work/src/ui/presentation.tsx", { additions: 51, deletions: 13 }),
  file("/work/src/ui/changes.tsx", { additions: 87, deletions: 43 }),
  file("/work/src/ui/history-nav.tsx", { additions: 244, deletions: 198 }),
  file("/work/src/ui/timeline.tsx", { deletions: 224 }),
  file("/work/unknown.ts", { unknownAdditions: 1, unknownDeletions: 1 }),
]

test("file rows reserve both count columns, hide known zeroes and ellipsize the name", async () => {
  const context = { theme, keymap: { layer: () => {} } } as unknown as Context
  const model = createExplorer(() => files, () => "/work")
  await using ui = await testRender(() => (
    <box width={30} height={20}>
      <Explorer context={context} model={model} focused={false} focus={() => {}} preview={() => {}} open={() => {}} />
    </box>
  ), { width: 30, height: 20 })
  await ui.flush()

  const rows = ui.captureCharFrame().split("\n").map((line) => line.trimEnd())
  const line = (label: string) => rows.find((row) => row.includes(label)) ?? ""
  const at = (x: number, y: number) => {
    let start = 0
    return ui.captureSpans().lines[y].spans.find(({ width }) => {
      start += width
      return start > x
    })
  }
  expect(line("changes-")).toContain("…")
  expect(line("changes-")).toMatch(/\+2\s+-1 \?$/)
  const testNav = rows.find((row) => row.includes("+160")) ?? ""
  expect(testNav).toMatch(/\+160\s+-7 \?$/)
  expect(line("timeline.tsx")).toMatch(/\s-224 \?$/)
  expect(line("timeline.tsx")).not.toContain("+0")
  expect(line("unknown.ts")).toMatch(/unknown\.ts\s+\?$/)
  expect(line("unknown.ts")).not.toContain("+0")

  const counted = [line("changes-"), testNav, line("timeline.tsx"), line("unknown.ts")]
  expect(new Set(counted.map((row) => Bun.stringWidth(row))).size).toBe(1)
  expect(line("timeline.tsx").indexOf("-224")).toBe(line("timeline.tsx").lastIndexOf("-224"))
  expect(line("timeline.tsx")).toEndWith("-224 ?")

  const treeY = rows.findIndex((row) => row.includes("v Tree"))
  expect(treeY).toBeGreaterThanOrEqual(0)
  const treeX = rows[treeY].indexOf("Tree")
  expect(at(treeX, treeY)?.fg).toEqual(muted)
  await ui.mockMouse.moveTo(treeX, treeY)
  await ui.flush()
  expect(at(treeX, treeY)?.fg).toEqual(base)
  await ui.mockMouse.moveTo(treeX, treeY + 1)
  await ui.flush()
  expect(at(treeX, treeY)?.fg).toEqual(muted)
})

test("deep paths, wide characters and large counts survive a terminal resize", async () => {
  const context = { theme, keymap: { layer: () => {} } } as unknown as Context
  const deep = [
    file("/work/a/b/c/d/e/very/deep/MainActivityViewModel.kt", { additions: 123_456, deletions: 987_654 }),
    file("/work/src/项目/中文文件名测试.tsx", { additions: 12, deletions: 3 }),
  ]
  const model = createExplorer(() => deep, () => "/work")
  const [width, setWidth] = createSignal(28)
  await using ui = await testRender(() => (
    <box width={width()} height={16}>
      <Explorer context={context} model={model} focused={false} focus={() => {}} preview={() => {}} open={() => {}} />
    </box>
  ), { width: 28, height: 16 })
  await ui.flush()
  expect(ui.captureCharFrame()).toContain("+123456")
  expect(ui.captureCharFrame()).toContain("-987654")

  setWidth(60)
  ui.resize(60, 16)
  await ui.flush()
  const frame = ui.captureCharFrame()
  expect(frame).toContain("+123456")
  expect(frame).toContain("-987654")
  expect(frame.split("\n").every((line) => Bun.stringWidth(line) <= 60)).toBe(true)
})

test("tree and flat lists keep aligned operation markers through updates and narrow resizes", async () => {
  const context = { theme, keymap: { layer: () => {} } } as unknown as Context
  const path = "src/中文文件.ts"
  const initial = parseMessage("ses_one", assistant("msg_write",
    completed("write", "write", { path, content: "const timeout = 3000\n" }, `Created file successfully: ${path}`),
    completed("other", "execute", {}, "Done", { files: [{ file: "other.ts", additions: 123_456, deletions: 56_789 }] }),
  ))
  const later = parseMessage("ses_one", assistant("msg_edit", edit("later", path)))
  const [current, setCurrent] = createSignal(aggregate([initial], "/work").files)
  const model = createExplorer(current, () => "/work")
  const [width, setWidth] = createSignal(34)
  await using ui = await testRender(() => (
    <box width={width()} height={10}>
      <Explorer context={context} model={model} focused={false} focus={() => {}} preview={() => {}} open={() => {}} />
    </box>
  ), { width: 34, height: 10 })
  await ui.flush()
  const rows = () => ui.captureCharFrame().split("\n").map((row) => row.trimEnd())
  const marks = () => rows().filter((row) => / [AM?]$/.test(row))
  expect(marks().map((row) => row.at(-1)).sort()).toEqual(["?", "A"])
  expect(rows().find((row) => row.includes("src"))?.trim()).toBe("▾ src")
  expect(new Set(marks().map((row) => Bun.stringWidth(row))).size).toBe(1)

  model.toggleMode()
  setCurrent(aggregate([initial, later], "/work").files)
  await ui.flush()
  expect(rows().some((row) => row.includes("src/") && row.endsWith(" M"))).toBe(true)
  expect(marks().map((row) => row.at(-1)).sort()).toEqual(["?", "M"])

  setWidth(12)
  ui.resize(12, 10)
  await ui.flush()
  const narrow = marks()
  expect(narrow.map((row) => row.at(-1)).sort()).toEqual(["?", "M"])
  expect(new Set(narrow.map((row) => Bun.stringWidth(row))).size).toBe(1)
  expect(narrow.every((row) => row.includes("…"))).toBe(true)
  expect(rows().every((row) => Bun.stringWidth(row) <= 12)).toBe(true)
})

test("hovers clickable key hints", async () => {
  const context = { theme, keymap: { layer: () => {} } } as unknown as Context
  await using ui = await testRender(() => (
    <ChangesDialog context={context} state={ready(files)} close={() => {}} refresh={() => {}} />
  ), { width: 100, height: 30 })
  await ui.flush()

  const rows = ui.captureCharFrame().split("\n")
  const y = rows.findIndex((row) => row.includes("Refresh"))
  expect(y).toBeGreaterThanOrEqual(0)
  const x = rows[y].indexOf("Refresh")
  const at = (x: number, y: number) => {
    let start = 0
    return ui.captureSpans().lines[y].spans.find(({ width }) => {
      start += width
      return start > x
    })
  }
  expect(at(x, y)?.fg).toEqual(muted)
  await ui.mockMouse.moveTo(x, y)
  await ui.flush()
  expect(at(x, y)?.fg).toEqual(base)
  await ui.mockMouse.moveTo(x, y - 1)
  await ui.flush()
  expect(at(x, y)?.fg).toEqual(muted)

  // Navigation reminders are keyboard hints, not clickable controls.
  const filesY = rows.findIndex((row) => row.includes("↑↓ Files") && row.includes("←→ History"))
  expect(filesY).toBeGreaterThanOrEqual(0)
  for (const label of ["Files", "History"]) {
    const hintX = rows[filesY].indexOf(label)
    expect(at(hintX, filesY)?.fg).toEqual(muted)
    await ui.mockMouse.moveTo(hintX, filesY)
    await ui.flush()
    expect(at(hintX, filesY)?.fg).toEqual(muted)
  }
})

test("the divider drags in both directions, keeps counts visible and restores the width", async () => {
  const context = { theme, keymap: { layer: () => {} } } as unknown as Context
  const [open, setOpen] = createSignal(true)
  await using ui = await testRender(() => (
    <Show when={open()}>
      <ChangesDialog context={context} state={ready(files)} close={() => setOpen(false)} refresh={() => {}} />
    </Show>
  ), { width: 100, height: 30 })
  await ui.flush()

  const divider = (frame: string) => frame.split("\n")[4].indexOf("│")
  const initial = divider(ui.captureCharFrame())
  expect(initial).toBeGreaterThan(0)

  await ui.mockMouse.drag(initial, 4, initial + 10, 4)
  await ui.flush()
  const widened = divider(ui.captureCharFrame())
  expect(widened).toBeGreaterThan(initial)
  expect(ui.captureCharFrame()).toContain("+2")
  expect(ui.captureCharFrame()).toContain("-1")

  await ui.mockMouse.drag(widened, 4, 0, 4)
  await ui.flush()
  const narrow = divider(ui.captureCharFrame())
  expect(narrow).toBeLessThan(widened)
  expect(ui.captureCharFrame()).toContain("+160")
  expect(ui.captureCharFrame()).toContain("-224")

  setOpen(false)
  await ui.flush()
  setOpen(true)
  await ui.flush()
  expect(divider(ui.captureCharFrame())).toBe(narrow)

  ui.resize(74, 30)
  await ui.flush()
  const resized = ui.captureCharFrame()
  expect(divider(resized)).toBeLessThanOrEqual(74 - 28)
  expect(resized.split("\n").every((line) => Bun.stringWidth(line) <= 74)).toBe(true)
})

test("dialog totals, file header, cards and Shell detail agree without redundant warnings", async () => {
  const deletion = completed("rm", "shell", { command: "rm a.txt" }, "", { exit: 0 })
  const create = completed("w", "write", { path: "a.txt", content: "line\n".repeat(10) }, "Created file successfully: a.txt")
  const view = (known: boolean) => ready(aggregate([
    parseMessage("s", user("user")), parseMessage("s", assistant("m", ...known ? [create, deletion] : [deletion])),
  ], "/work").files)
  const [state, setState] = createSignal(view(true))
  const tokens = new Proxy({}, { get: () => base })
  const colors = {
    ...theme, hue: { accent: { 200: base } }, categorical: [{ 200: base }], syntax: tokens, markdown: tokens,
    diff: { ...theme.diff, text: tokens, background: tokens, lineNumber: { text: base, background: tokens } },
  }
  await using ui = await testRender(() => {
    const context = { renderer: useRenderer(), theme: colors, keymap: { layer: () => {} } } as unknown as Context
    return <ChangesDialog context={context} state={state()} request={{ path: "/work/a.txt" }} close={() => {}} refresh={() => {}} />
  }, { width: 128, height: 36 })
  await ui.flush()
  const frame = ui.captureCharFrame()
  expect(frame).toContain("1 inferred change")
  expect(frame.match(/\+10\s+-10/g)?.length).toBeGreaterThanOrEqual(3)
  expect(frame).toContain("Deleted · Shell · Inferred")
  expect(frame).toContain("Preview based on previously recorded content.")
  expect(frame).not.toMatch(/\?|Partial|incomplete|Counts unknown/)
  setState(view(false))
  await ui.flush()
  expect(ui.captureCharFrame()).toContain("File content unavailable.")
  expect(ui.captureCharFrame()).not.toMatch(/\?|\+0|-0|Partial|incomplete|Counts unknown/)
  ui.resize(38, 24)
  await ui.flush()
  expect(ui.captureCharFrame()).toContain("Shell · Inferred")
  expect(ui.captureCharFrame().split("\n").every((row) => Bun.stringWidth(row) <= 38)).toBe(true)
})

test("the dialog header keeps the inferred and uncounted diagnostics the sidebar omits", async () => {
  const mixed = [file("/work/a.txt", {
    operations: 2, additions: 1, inferred: 2, inferredAdditions: 1,
    unknownAdditions: 1, incomplete: 1,
  })]
  const [state] = createSignal(ready(mixed))
  const tokens = new Proxy({}, { get: () => base })
  const colors = {
    ...theme, hue: { accent: { 200: base } }, categorical: [{ 200: base }], syntax: tokens, markdown: tokens,
    diff: { ...theme.diff, text: tokens, background: tokens, lineNumber: { text: base, background: tokens } },
  }
  await using ui = await testRender(() => {
    const context = { renderer: useRenderer(), theme: colors, keymap: { layer: () => {} } } as unknown as Context
    return <ChangesDialog context={context} state={state()} request={{ path: "/work/a.txt" }} close={() => {}} refresh={() => {}} />
  }, { width: 128, height: 36 })
  await ui.flush()
  expect(ui.captureCharFrame()).toContain("2 inferred changes")
  // The compact form is what a narrow dialog can fit; it used to live in the sidebar.
  ui.resize(48, 24)
  await ui.flush()
  expect(ui.captureCharFrame()).toContain("2 inferred · 1 uncounted")
})
