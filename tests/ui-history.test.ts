import { describe, expect, test } from "bun:test"
import type { FileHistory } from "../src/core/types"
import { createExplorer, fileTree } from "../src/ui/explorer"
import { historyWindow } from "../src/ui/history-nav"
import { countLabels } from "../src/ui/presentation"

const file = (path: string, lastModified = 0): FileHistory => ({
  path, lastModified, changes: [], operations: 1, additions: 0, deletions: 0,
  unknownAdditions: 0, unknownDeletions: 0, incomplete: 0,
})

describe("history navigation", () => {
  test("shows the complete history when it fits exactly", () => {
    expect(historyWindow(7, 7, Bun.stringWidth("‹ 1 2 3 4 5 6 [7] ›"))).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  test("keeps both endpoints and centers the window around a middle edit", () => {
    const width = Bun.stringWidth("‹ 1 … 63 64 [65] 66 67 … 128 ›")
    expect(historyWindow(128, 65, width)).toEqual([1, "…", 63, 64, 65, 66, 67, "…", 128])
    expect(historyWindow(128, 65, 18)).toEqual([])
    expect(historyWindow(128, 128, 18)).toEqual([])
  })

  test("visible numbers and ellipses fit and describe the hidden records at every position", () => {
    for (const selected of [1, 2, 9, 10, 65, 99, 100, 127, 128]) {
      for (const width of [8, 16, 19, 24, 32, 58, 110]) {
        const items = historyWindow(128, selected, width)
        if (!items.length) continue
        expect(items[0]).toBe(1)
        expect(items.at(-1)).toBe(128)
        expect(items).toContain(selected)
        const labels = items.map((item) => item === selected ? `[${item}]` : item)
        expect(Bun.stringWidth(`‹ ${labels.join(" ")} ›`)).toBeLessThanOrEqual(width)
        const visible = items.filter((item) => item !== "…")
        expect(visible).toEqual([...new Set(visible)].sort((a, b) => a - b))
        expect(items.filter((item) => item === "…")).toHaveLength(
          visible.slice(1).filter((item, index) => item - visible[index] > 1).length,
        )
      }
    }
  })
})

describe("file explorer", () => {
  test("compacts single-directory chains and preserves branches and reveal parents", () => {
    const files = [file("/work/src/ui/deep/view.tsx"), file("/work/src/ui/deep/extra/theme.ts"), file("/work/README.md")]
    const tree = fileTree(files, "/work")
    const view = tree.leaves.get(`file:${files[0].path}`)
    const theme = tree.leaves.get(`file:${files[1].path}`)
    expect([...tree.roots.values()].map((row) => row.name)).toEqual(["src/ui/deep", "README.md"])
    expect(view?.parent?.name).toBe("src/ui/deep")
    expect(view?.depth).toBe(1)
    expect(theme?.parent?.parent).toBe(view?.parent)
    expect(theme?.depth).toBe(2)
  })

  test("retains external paths across roots and keeps their group closed initially", () => {
    const files = [
      file("/work/pkg/main.ts"), file("/work-backup/pkg/main.ts", 3),
      file("C:/other/main.ts", 2), file("machine:/work/pkg/main.ts", 1), file("//host/share/main.ts"),
    ]
    const tree = fileTree(files, "/work")
    expect(tree.leaves.size).toBe(files.length)
    expect([...tree.leaves.values()].filter((row) => row.external)).toHaveLength(4)
    const model = createExplorer(() => files, () => "/work")
    expect(model.rows().map((row) => row.name)).toEqual(["pkg", "main.ts", "External files"])
    expect(model.defaultPath()).toBe("/work/pkg/main.ts")
  })
})

test("summary counts display only known values, including a confirmed zero", () => {
  expect(countLabels({
    operations: 3, additions: 57, deletions: 0, unknownAdditions: 1, unknownDeletions: 3,
  })).toEqual({ added: "+57", removed: "" })
  expect(countLabels({
    operations: 3, additions: 57, deletions: 0, unknownAdditions: 1, unknownDeletions: 2,
  })).toEqual({ added: "+57", removed: "-0" })
})
