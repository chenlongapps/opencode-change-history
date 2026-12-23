import { describe, expect, test } from "bun:test"
import type { FileHistory } from "../src/core/types"
import { createExplorer } from "../src/ui/explorer"
import { fileTree } from "../src/ui/file-tree"
import { countLabels } from "../src/ui/presentation"

const file = (path: string, lastModified = 0): FileHistory => ({
  path, lastModified, changes: [], operations: 1, additions: 0, deletions: 0, estimatedAdditions: 0,
  estimatedDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, reconstructed: 0,
  unknownAdditions: 0, unknownDeletions: 0, incomplete: 0, partialDiffs: 0, inferred: 0, inferredAdditions: 0, inferredDeletions: 0, issues: 0, reasons: {},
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

  test("checks directory boundaries across POSIX, Windows and remote roots", () => {
    for (const [directory, internal, external] of [
      ["/", "/main.ts", "//host/share/main.ts"],
      ["C:/Work", "C:/work/main.ts", "C:/Work-backup/main.ts"],
      ["//host/share", "//HOST/SHARE/main.ts", "//host/share2/main.ts"],
      ["gpu:/work", "gpu:/work/main.ts", "other:/work/main.ts"],
    ]) {
      const tree = fileTree([file(internal), file(external)], directory)
      expect(tree.leaves.get(`file:${internal}`)?.label).toBe("main.ts")
      expect(tree.leaves.get(`file:${internal}`)?.external).toBe(false)
      expect(tree.leaves.get(`file:${external}`)?.external).toBe(true)
    }
  })
})

test("summary counts display every known value and leave missing counts blank", () => {
  expect(countLabels({
    operations: 3, additions: 57, deletions: 0, estimatedAdditions: 0, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 1, unknownDeletions: 3,
  })).toEqual({ added: "+57", removed: "" })
  expect(countLabels({
    operations: 3, additions: 57, deletions: 0, estimatedAdditions: 0, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 0, unknownDeletions: 2,
  })).toEqual({ added: "+57", removed: "" })
})

test("estimates and exact reconstructed counts are distinguishable, with missing counts omitted", () => {
  const format = { hideZero: true } as const
  expect(countLabels({
    operations: 2, additions: 29, deletions: 2, estimatedAdditions: 34, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 1, unknownDeletions: 0,
  }, format)).toEqual({ added: "+~63", removed: "-2" })
  expect(countLabels({
    operations: 1, additions: 0, deletions: 0, estimatedAdditions: 34, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 1, unknownDeletions: 0,
  }, format)).toEqual({ added: "+~34", removed: "" })
  expect(countLabels({
    operations: 1, additions: 0, deletions: 0, estimatedAdditions: 0, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 1, unknownDeletions: 1,
  }, format)).toEqual({ added: "", removed: "" })
  expect(countLabels({
    operations: 1, additions: 0, deletions: 0, estimatedAdditions: 12_345, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 1, unknownDeletions: 0,
  }, { ...format, width: 5 })).toEqual({ added: "+~12K", removed: "" })
  // Reconstructed counts are exact and must not carry the approximate marker.
  expect(countLabels({
    operations: 2, additions: 1, deletions: 2, estimatedAdditions: 0, estimatedDeletions: 0,
    inferredAdditions: 0, inferredDeletions: 0, reconstructedAdditions: 12, reconstructedDeletions: 6, unknownAdditions: 0, unknownDeletions: 0,
  }, format)).toEqual({ added: "+13", removed: "-8" })
})
