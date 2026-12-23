import { expect, test } from "bun:test"
import type { KeymapLayer, SlotClaim } from "@opencode/plugin/tui/context"
import { RGBA, type ScrollBoxRenderable } from "@opentui/core"
import { ManualClock } from "@opentui/core/testing"
import { testRender, useRenderer } from "@opentui/solid"
import { createSignal, Show, type JSX } from "solid-js"
import { aggregate, sumStatistics } from "../src/core/history"
import { parseMessage } from "../src/core/parser"
import type { FileHistory } from "../src/core/types"
import type { HistoryState } from "../src/session-history"
import plugin from "../src/tui"
import { ChangesSidebar } from "../src/ui/changes-sidebar"
import type { Context } from "../src/ui/presentation"
import { assistant, changed, completed, edit, user } from "./fixtures/messages"

const base = RGBA.fromHex("#eeeeee")
const muted = RGBA.fromHex("#aaaaaa")
const border = RGBA.fromHex("#555555")
const added = RGBA.fromHex("#a0d070")
const removed = RGBA.fromHex("#f07090")
const theme = {
  text: { base, muted, action: { secondary: { hovered: base } } },
  border: { base: border },
  background: { raised: { base: border, high: border } },
  diff: { highlight: { added, removed } },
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

async function sidebar(files: FileHistory[], width = 36, height = 24, initial?: HistoryState) {
  const [state, setState] = createSignal(initial ?? ready(files))
  const opened: (string | undefined)[] = []
  const clock = new ManualClock()
  clock.setTime(performance.now())
  let scroll!: ScrollBoxRenderable
  const ui = await testRender(() => (
    <scrollbox height="100%" horizontalScrollbarOptions={{ visible: false }}
      verticalScrollbarOptions={{ visible: false }} ref={(node) => { scroll = node }}>
      <box flexShrink={0}>
        <ChangesSidebar context={{ theme } as Context} state={state()} open={(path) => opened.push(path)} />
      </box>
    </scrollbox>
  ), { width, height, clock })
  // A manual clock means the harness's real-time frame wait would never settle;
  // paint one frame directly instead.
  const flush = async () => {
    // Layout and newly mounted rows can need a second pass before they appear.
    await ui.renderOnce()
    await ui.renderOnce()
  }
  await flush()
  const rows = () => ui.captureCharFrame().split("\n").map((line) => line.trimEnd())
  const line = (label: string) => rows().find((row) => row.includes(label)) ?? ""
  // Advance the renderer's animation clock and paint the frame it produces.
  async function frame(ms = 40) {
    clock.advance(ms)
    await flush()
  }
  // Let count rolls and change highlights finish before asserting final values.
  async function settle(ms = 700) {
    for (let elapsed = 0; elapsed < ms; elapsed += 40) await frame()
  }
  async function click(label: string) {
    const y = rows().findIndex((row) => row.includes(label))
    expect(y).toBeGreaterThanOrEqual(0)
    await ui.mockMouse.click(0, y)
    await flush()
    await settle()
  }
  const at = (x: number, y: number) => {
    let start = 0
    return ui.captureSpans().lines[y].spans.find(({ width }) => {
      start += width
      return start > x
    })
  }
  return { ...ui, flush, rows, line, click, at, opened, setState, scroll, frame, settle }
}

test("keeps the sidebar visible with an empty state before any file changes", async () => {
  await using ui = await sidebar([])
  expect(ui.rows()[0]).toMatch(/^Changes\s+0 files$/)
  expect(ui.rows().filter(Boolean)).toHaveLength(1)
  expect(ui.captureCharFrame()).not.toContain("No recorded file changes.")
  expect(ui.captureCharFrame()).not.toContain("Session edits will appear here.")

  ui.setState({ status: "loading" })
  await ui.flush()
  // A reload keeps the last snapshot mounted instead of blanking the sidebar.
  expect(ui.rows()[0]).toMatch(/^Changes\s+0 files$/)
  expect(ui.line("Loading changes…")).toBe("Loading changes…")

  ui.setState(ready([file("/work/a.ts", { additions: 2 })]))
  await ui.flush()
  await ui.settle()
  expect(ui.rows()[0]).toMatch(/^Changes\s+1 file$/)
  expect(ui.line("a.ts")).toContain("+2")

  ui.setState(ready([]))
  await ui.flush()
  await ui.settle()
  expect(ui.rows()[0]).toMatch(/^Changes\s+0 files$/)
  expect(ui.rows().filter(Boolean)).toHaveLength(1)
})

test("shows the header and loading status before the first snapshot", async () => {
  await using ui = await sidebar([], 36, 24, { status: "loading" })
  expect(ui.line("Changes")).toBe("Changes")
  expect(ui.line("Loading changes…")).toBe("Loading changes…")
})

test("renders the compact tree, aligned count columns and distinct paths for same-named files", async () => {
  await using ui = await sidebar([
    file("/work/src/ui/deep/same.ts", { additions: 9 }),
    file("/work/src/core/same.ts", { deletions: 17 }),
    file("/work/README.md", { additions: 31, deletions: 2 }),
    file("/work/unknown.ts", { unknownAdditions: 1, unknownDeletions: 1, incomplete: 1 }),
    file("/work-backup/very/long/recognizable/external/write.ts", { additions: 8 }),
  ])
  expect(ui.rows()[0]).toMatch(/^Changes\s+5 files$/)
  expect(ui.rows()[1]).toMatch(/^\+48 -19\s+5 edits$/)
  expect(ui.line("src/")).toBe("⌄ src/")
  expect(ui.line("core/")).toBe("├─ ⌄ core/")
  expect(ui.line("ui/deep/")).toBe("└─ ⌄ ui/deep/")
  expect(ui.line("│  └─ same.ts")).toMatch(/-17 \?$/)
  expect(ui.line("   └─ same.ts")).toMatch(/\+9\s+\?$/)
  expect(ui.line("README.md")).toMatch(/^README\.md\s+\+31\s+-2 \?$/)
  expect(ui.line("unknown.ts")).toMatch(/^unknown\.ts\s+\?$/)
  const spans = ui.captureSpans().lines.flatMap((line) => line.spans)
  expect(spans.find((span) => span.text.includes("+31"))?.fg).toEqual(added)
  expect(spans.find((span) => span.text.includes("-17"))?.fg).toEqual(removed)
  expect(spans.find((span) => span.text.includes("5 edits"))?.fg).toEqual(muted)
  expect(ui.line("+9").indexOf("+9") + 2).toBe(ui.line("README.md").indexOf("+31") + 3)
  expect(ui.line("-17").length).toBe(ui.line("README.md").length)
  expect(ui.rows().indexOf(ui.line("Other files"))).toBeGreaterThan(ui.rows().indexOf(ui.line("README.md")))
  expect(ui.line("external/")).toMatch(/…\/.*external\/$/)
  expect(ui.rows().filter(Boolean).at(-1)).toBe(ui.line("write.ts"))
  expect(ui.captureCharFrame()).not.toMatch(/ctrl\+x|Full history/)

  await ui.click("│  └─ same.ts")
  await ui.click("   └─ same.ts")
  await ui.click("write.ts")
  expect(ui.opened).toEqual([
    "/work/src/core/same.ts", "/work/src/ui/deep/same.ts",
    "/work-backup/very/long/recognizable/external/write.ts",
  ])
})

test("sidebar markers follow recorded operations, including zero-line changes, live edits and staged undo", async () => {
  const patchText = [
    "*** Begin Patch", "*** Update File: src/old.ts", "*** Move to: src/moved.ts", "*** End Patch",
  ].join("\n")
  const message = assistant("msg_first",
    completed("empty", "write", { path: "src/empty.ts", content: "" }, "Created file successfully: src/empty.ts"),
    completed("move", "patch", { patchText }, "Success. Updated the following files:\nM src/moved.ts", {
      files: [{ ...changed("src/moved.ts"), patch: "--- src/old.ts\n+++ src/moved.ts\n", additions: 0, deletions: 0 }],
    }),
    completed("write", "write", { path: "src/write.ts", content: "one\n" }, "Done"),
    completed("unknown", "execute", {}, "Done", { files: [{ file: "src/unknown.ts", additions: 12, deletions: 0 }] }),
  )
  const first = parseMessage("ses_one", message)
  const boundary = parseMessage("ses_one", user("msg_boundary"))
  const modified = parseMessage("ses_one", assistant("msg_modified",
    completed("edit", "edit", { path: "src/empty.ts", oldString: "", newString: "line\n" }, "Edited src/empty.ts (1 replacement)", {
      files: [{
        file: "src/empty.ts", status: "modified", patch: "--- src/empty.ts\n+++ src/empty.ts\n@@ -0,0 +1,1 @@\n+line\n",
        additions: 1, deletions: 0,
      }],
    }),
  ))
  const deleted = parseMessage("ses_one", assistant("msg_deleted",
    completed("delete", "patch", { patchText: "*** Begin Patch\n*** Delete File: src/empty.ts\n*** End Patch" }, "Done"),
  ))
  const messages = [first, boundary, modified, deleted]
  const state = (length: number, stop?: string): HistoryState => ({
    status: "ready", directory: "/work", history: aggregate(messages.slice(0, length), "/work", stop),
  })
  await using ui = await sidebar([], 33, 16, state(1))
  expect(ui.line("empty.ts")).toMatch(/empty\.ts +A$/)
  expect(ui.line("moved.ts")).toMatch(/moved\.ts +R$/)
  expect(ui.line("old.ts")).toBe("")
  expect(ui.line("write.ts")).toEndWith(" W")
  expect(ui.line("unknown.ts")).toMatch(/\+12 +\?$/)
  expect(ui.line("src/")).toBe("⌄ src/")
  const column = (name: string) => Bun.stringWidth(ui.line(name))
  expect(["empty.ts", "moved.ts", "write.ts", "unknown.ts"].map(column)).toEqual([33, 33, 33, 33])

  for (const [next, mark] of [[state(3), "M"], [state(4), "D"], [state(4, boundary.id), "A"], [state(4), "D"]] as const) {
    ui.setState(next)
    await ui.flush()
    expect(ui.line("empty.ts")).toEndWith(` ${mark}`)
    expect(column("empty.ts")).toBe(33)
  }
})

test("hover highlights the clickable header", async () => {
  await using ui = await sidebar([file("/work/a.ts", { additions: 2 })])
  expect(ui.at(1, 0)?.bg).not.toEqual(border)

  await ui.mockMouse.moveTo(1, 0)
  await ui.flush()
  expect(ui.at(1, 0)?.bg).toEqual(border)

  await ui.mockMouse.moveTo(1, 1)
  await ui.flush()
  expect(ui.at(1, 0)?.bg).not.toEqual(border)
})

test("directory collapse aggregates descendants and survives a refresh that splits a compacted path", async () => {
  const files = [
    file("/work/src/ui/a.ts", { additions: 9, deletions: 2 }),
    file("/work/src/ui/deep/b.ts", { additions: 93, unknownDeletions: 1 }),
    file("/outside/c.ts", { deletions: 5 }),
  ]
  await using ui = await sidebar(files)

  await ui.click("src/ui/")
  expect(ui.line("src/ui/")).toMatch(/^› src\/ui\/\s+\+102\s+-2$/)
  expect(ui.line("a.ts")).toBe("")
  expect(ui.line("b.ts")).toBe("")
  await ui.click("Other files")
  expect(ui.line("Other files")).toMatch(/^› Other files\s+-5$/)
  expect(ui.line("c.ts")).toBe("")
  ui.setState({ status: "loading" })
  await ui.flush()
  expect(ui.line("src/ui/")).toContain("›")
  ui.setState(ready([...files, file("/work/src/core/d.ts", { deletions: 12 })]))
  await ui.flush()
  expect(ui.line("src/")).toBe("⌄ src/")
  expect(ui.line("ui/")).toMatch(/› ui\/\s+\+102\s+-2$/)
  expect(ui.line("a.ts")).toBe("")
  expect(ui.line("d.ts")).toContain("-12")
  expect(ui.line("Other files")).toContain("›")
  await ui.click("ui/")
  expect(ui.line("a.ts")).toContain("+9")
  expect(ui.line("b.ts")).toContain("?")
  await ui.click("Other files")
  await ui.click("/outside/")
  expect(ui.line("/outside/")).toMatch(/› \/outside\/\s+-5$/)
  expect(ui.line("c.ts")).toBe("")
  await ui.click("/outside/")
  expect(ui.line("c.ts")).toContain("-5")
  expect(ui.opened).toEqual([])
})

test("ratio fills the measured width using known lines and the theme's colors", async () => {
  await using ui = await sidebar([file("/work/a.ts", { additions: 12 })], 30)
  function segments() {
    return ui.captureSpans().lines.flatMap((line) => line.spans)
      .filter((span) => /^[━─]+$/.test(span.text)).map((span) => [span.width, span.fg])
  }
  expect(segments()).toEqual([[30, added]])
  expect(ui.line("a.ts")).toEndWith("+12 ?")
  ui.resize(20, 24)
  await ui.flush()
  expect(segments()).toEqual([[20, added]])
  ui.setState(ready([file("/work/a.ts", { deletions: 12 })]))
  await ui.flush()
  await ui.settle()
  expect(segments()).toEqual([[20, removed]])
  ui.setState(ready([file("/work/a.ts", { unknownAdditions: 1, unknownDeletions: 1 })]))
  await ui.flush()
  await ui.settle()
  expect(segments()).toEqual([[20, border]])
  expect(ui.rows()[1]).toMatch(/^\s*1 edit$/)
  ui.setState(ready([file("/work/a.ts", { estimatedAdditions: 8, unknownAdditions: 1 })]))
  await ui.flush()
  await ui.settle()
  expect(segments()).toEqual([[20, added]])
  expect(ui.rows()[1]).toMatch(/^\+~8\s+1 edit$/)
  ui.setState(ready([file("/work/a.ts", { additions: 8, deletions: 2, unknownAdditions: 1, operations: 2 })]))
  await ui.flush()
  await ui.settle()
  expect(segments()).toEqual([[16, added], [4, removed]])
  expect(ui.rows()[1]).toMatch(/^\+8 -2\s+2 edits$/)
  expect(ui.line("Other files")).toBe("")
  ui.setState(ready([file("/work/a.ts", { additions: 1_000, deletions: 1 })]))
  await ui.flush()
  await ui.settle()
  expect(segments()).toEqual([[19, added], [1, removed]])
  ui.resize(8, 24)
  await ui.flush()
  expect(segments()).toEqual([[7, added], [1, removed]])
  const fileRow = ui.rows().findIndex((row) => row.startsWith("a.ts"))
  expect(fileRow).toBeGreaterThan(2)
  expect(ui.rows()[fileRow]).toMatch(/^a\.ts +\?$/)
  expect(ui.rows()[fileRow].length).toBe(8)
  expect(ui.rows()[fileRow + 1]).toBe("+1000 -1")
})

test("a narrow, short sidebar scrolls to every file without clipping Unicode graphemes or counts", async () => {
  const files = Array.from({ length: 128 }, (_, index) => {
    const name = `项目/文件${String(index).padStart(3, "0")}-👩‍💻e\u0301.ts`
    return file(`/work/${name}`, { additions: 12, deletions: 9 })
  })
  await using ui = await sidebar(files, 28, 10)
  expect(ui.line("128 files")).toContain("128 files")
  expect(ui.scroll.scrollHeight).toBeGreaterThan(128)
  expect(ui.line("127-")).toBe("")
  const first = ui.line("000-")
  expect(first).toMatch(/…000-👩‍💻e\u0301\.ts\s+\+12\s+-9 \?$/)
  expect(Bun.stringWidth(first)).toBe(28)
  await ui.mockMouse.scroll(4, 4, "down")
  await ui.flush()
  expect(ui.scroll.scrollTop).toBeGreaterThan(0)
  ui.scroll.scrollTo(ui.scroll.scrollHeight)
  await ui.flush()
  expect(ui.line("127-")).toMatch(/…127-👩‍💻e\u0301\.ts\s+\+12\s+-9 \?$/)
  await ui.click("127-")
  expect(ui.opened).toEqual([files.at(-1)?.path])
  expect(ui.captureCharFrame()).not.toContain("more files")
})

test("a changed file flashes and then settles back to its normal row", async () => {
  await using ui = await sidebar([file("/work/a.ts", { additions: 2 })])
  const row = ui.rows().findIndex((line) => line.includes("a.ts"))
  expect(row).toBeGreaterThan(0)
  const normal = ui.at(0, row)?.bg

  ui.setState(ready([file("/work/a.ts", { additions: 8 })]))
  await ui.frame(40)
  expect(ui.at(0, row)?.bg).not.toEqual(normal)

  await ui.settle()
  expect(ui.line("a.ts")).toContain("+8")
  expect(ui.at(0, row)?.bg).toEqual(normal)
})

test("counts roll from the displayed value toward a new total", async () => {
  await using ui = await sidebar([file("/work/a.ts", { additions: 2 })])
  expect(ui.rows()[1]).toMatch(/^\+2\s+1 edit$/)
  const addedOf = () => Number(ui.rows()[1].match(/\+(\d+)/)?.[1] ?? NaN)

  ui.setState(ready([file("/work/a.ts", { additions: 12, operations: 2 })]))
  await ui.flush()
  // The first painted frame still shows the previous value; the roll starts there.
  expect(addedOf()).toBe(2)

  await ui.frame(40)
  await ui.frame(90)
  const mid = addedOf()
  expect(mid).toBeGreaterThan(2)
  expect(mid).toBeLessThan(12)
  const rowMid = Number(ui.line("a.ts").match(/\+(\d+)/)?.[1] ?? NaN)
  expect(rowMid).toBeGreaterThan(2)
  expect(rowMid).toBeLessThan(12)

  await ui.settle()
  expect(ui.rows()[1]).toMatch(/^\+12\s+2 edits$/)
  expect(ui.line("a.ts")).toContain("+12")
})

test("sidebar clicks and the leader command open history; switching sessions refreshes a same-path marker", async () => {
  const sessionID = "ses_one"
  const [session, setSession] = createSignal(sessionID)
  const target = changed("target.txt")
  const message = assistant("msg_one", edit("first", "default.txt"),
    completed("second", "edit", { path: "target.txt" }, "Edited target.txt (1 replacement)", {
      files: [{ ...target, patch: target.patch.replace("5000", "7777") }],
    }))
  const other = assistant("msg_other",
    completed("create", "write", { path: "target.txt", content: "" }, "Created file successfully: target.txt"))
  const black = RGBA.fromHex("#000000")
  const feedback = { base }
  const dialogTheme = {
    ...theme,
    text: { ...theme.text, faint: border, feedback: { info: feedback, error: feedback, success: feedback, warning: feedback } },
    background: { base: black, raised: { base: black, high: border } },
    diff: {
      ...theme.diff,
      text: { added, removed, context: base, hunkHeader: muted },
      background: { added: black, removed: black, context: black },
      lineNumber: { text: muted, background: { added: black, removed: black } },
    },
    scrollbar: { base: border },
    syntax: {},
    markdown: {},
    hue: { accent: { 200: base } },
    categorical: [{ 200: base }],
    surface: () => dialogTheme,
  }
  const [dialog, setDialog] = createSignal<{ render: () => JSX.Element; onClose?: () => void }>()
  const clear = () => {
    dialog()?.onClose?.()
    setDialog(undefined)
  }
  let global: KeymapLayer | undefined
  await using ui = await testRender(() => {
    let app: SlotClaim<"app"> | undefined
    let slot: SlotClaim<"sidebar.content"> | undefined
    plugin.setup({
      renderer: useRenderer(),
      theme: dialogTheme,
      ui: {
        router: { current: () => ({ type: "session", sessionID: session() }) },
        slot(claim: SlotClaim<"app"> | SlotClaim<"sidebar.content">) {
          if (claim.append === "app") app = claim
          if (claim.append === "sidebar.content") slot = claim
        },
        dialog: { show: (render: () => JSX.Element, onClose?: () => void) => setDialog({ render, onClose }),
          set: () => {}, clear },
      },
      keymap: { layer(factory: () => KeymapLayer) {
        const layer = factory()
        if (layer.mode === "global") global = layer
      } },
      client: {
        session: {
          get: async () => ({ location: { directory: "/work" }, time: { created: 0 } }),
          list: async () => ({ data: [], cursor: {} }),
        },
        message: { list: async ({ sessionID: id }: { sessionID: string }) =>
          ({ data: [id === sessionID ? message : other], cursor: {} }) },
      },
      data: { listen: () => () => {} },
    } as unknown as Context)
    return (
      <>
        {app?.render({})}
        <Show when={dialog()} fallback={<box width={38}>{slot?.render({ get sessionID() { return session() } })}</box>}>
          {(opened) => opened().render()}
        </Show>
      </>
    )
  }, { width: 106, height: 28 })

  async function click(label: string) {
    const frame = await ui.waitForFrame((text) => text.includes(label))
    const y = frame.split("\n").findIndex((row) => row.includes(label))
    await ui.mockMouse.click(2, y)
  }
  await ui.waitForFrame((text) => /target\.txt.+ M/m.test(text))
  await click("target.txt")
  const selected = await ui.waitForFrame((text) => text.includes("7777"))
  expect(selected).toContain("Change history")
  expect(selected).not.toContain("5000")
  clear()
  await click("Changes")
  const full = await ui.waitForFrame((text) => text.includes("5000") && text.includes("2 files"))
  expect(full).toContain("Change history")
  clear()

  const command = global?.commands?.find((item) => item.id === "opencode-change-history.open")
  expect(global?.bindings).toContain(command?.id)
  expect(command?.bind).toBe("<leader>h")
  expect(command?.slash?.name).toBe("changes")
  await command?.run()
  await ui.waitForFrame((text) => text.includes("Change history"))
  setSession("ses_two")
  const switched = await ui.waitForFrame((text) => /target\.txt +A/m.test(text))
  expect(switched).not.toContain("default.txt")
  expect(switched).not.toContain("Change history")
})

test("inferred lines share the sidebar totals, ratio and aligned columns with no duplicate warnings", async () => {
  const stats = aggregate([parseMessage("s", assistant("m",
    completed("w", "write", { path: "a.txt", content: "a\n".repeat(10) }, "Created file successfully: a.txt"),
    completed("rm", "shell", { command: "rm a.txt" }, "", { exit: 0 })))], "/work")
  await using ui = await sidebar(stats.files, 36)
  expect(ui.rows()[1]).toMatch(/^\+10 -10\s+2 edits$/)
  expect(ui.line("a.txt")).toMatch(/\+10\s+-10 D$/)
  const spans = ui.captureSpans().lines.flatMap((line) => line.spans)
  expect(spans.filter((span) => /^━+$/.test(span.text)).map((span) => span.width)).toEqual([18, 18])
  expect(spans.find((span) => span.text.includes("1 inferred change"))?.fg).toEqual(muted)
  expect(ui.captureCharFrame()).not.toMatch(/\?|Partial|incomplete|partial Diff/)
  const mixed = aggregate([parseMessage("s", assistant("more",
    completed("w", "write", { path: "a.txt", content: "a\n" }, "Created file successfully: a.txt"),
    completed("rm", "shell", { command: "rm a.txt missing.txt" }, "", { exit: 0 })))], "/work")
  ui.setState(ready(mixed.files))
  await ui.flush()
  await ui.settle()
  expect(ui.line("missing.txt")).toMatch(/^missing.txt\s+D$/)
  expect(ui.rows()[1]).toMatch(/^\+1 -1\s+3 edits$/)
  expect(ui.captureCharFrame()).toContain("2 inferred · 1 uncounted")
  expect(ui.captureCharFrame()).not.toMatch(/\?|incomplete|partial Diff/)
})
