import { expect, test } from "bun:test"
import {
  applyPatch, diffLines, generateDiff, invertPatch, lineCount, modelOf, unifiedCounts,
} from "../src/core/diff"

const roundtrip = (before: string, after: string) => {
  const generated = generateDiff("a.txt", before, after)
  expect(generated).toBeDefined()
  if (!generated) return
  expect(applyPatch(before, generated.patch)).toBe(after)
  expect(unifiedCounts(generated.patch)).toEqual({
    additions: generated.additions,
    deletions: generated.deletions,
  })
}

test("round-trips empty files, CRLF, repeated lines and trailing-newline changes", () => {
  roundtrip("", "first\nsecond\n")
  roundtrip("first\nsecond\n", "")
  roundtrip("", "\n")
  roundtrip("\n", "")
  roundtrip("a\r\nb\r\n", "a\r\nc\r\n")
  roundtrip("a\r\nb", "a\r\nb\r\nc\r\n")
  roundtrip("x\nx\nx\ny", "x\nx\nz\nx")
  roundtrip("a\nb\nc\n", "a\nb")
  roundtrip("a\nb", "a\nb\nc\n")
})

test("a trailing-newline difference on a context line becomes an explicit replacement", () => {
  const generated = generateDiff("a.txt", "a\nb", "a\nb\nc\n")
  expect(generated).toBeDefined()
  expect(generated?.additions).toBe(2)
  expect(generated?.deletions).toBe(1)
  expect(generated?.patch).toContain("-b")
  expect(generated?.patch).toContain("+b")
  expect(generated?.patch).toContain("+c")

  const removed = generateDiff("a.txt", "a\nb\nc\n", "a\nb")
  expect(removed).toBeDefined()
  expect(removed?.additions).toBe(1)
  expect(removed?.deletions).toBe(2)
  expect(removed?.patch).toContain("\\ No newline at end of file")
})

test("equal texts produce no Diff and lineCount matches unified counts", () => {
  expect(generateDiff("a.txt", "a\nb\n", "a\nb\n")).toBeUndefined()
  expect(lineCount("")).toBe(0)
  expect(lineCount("\n")).toBe(1)
  expect(lineCount("a")).toBe(1)
  expect(lineCount("a\n")).toBe(1)
  expect(lineCount("a\n\n")).toBe(2)
  expect(modelOf("a\r\nb\r\n").eol).toBe("\r\n")
})

test("large disjoint rewrites stay exact without a fixed edit-distance cap", () => {
  const before = Array.from({ length: 4000 }, (_, index) => `before ${index}`).join("\n")
  const after = Array.from({ length: 4000 }, (_, index) => `after ${index}`).join("\n")
  const generated = generateDiff("big.txt", before, after)
  expect(generated).toMatchObject({ additions: 4000, deletions: 4000, minimal: true })
})

test("a work-budget fallback is a valid coarse Diff, never an exact claim", () => {
  const first = Array.from({ length: 600 }, (_, index) => `line ${index}`)
  const swapped = [...first.slice(300), ...first.slice(0, 300)]
  const generated = generateDiff("big.txt", first.join("\n"), swapped.join("\n"), 10)
  expect(generated).toBeDefined()
  expect(generated?.minimal).toBe(false)
  expect(applyPatch(first.join("\n"), generated!.patch)).toBe(swapped.join("\n"))
  expect(unifiedCounts(generated!.patch)).toEqual({
    additions: generated!.additions,
    deletions: generated!.deletions,
  })
})

test("inverted Diffs restore the earlier state", () => {
  const before = "alpha\nbeta\ngamma\n"
  const after = "alpha\nBETA\ngamma\ndelta\n"
  const generated = generateDiff("a.txt", before, after)!
  const inverted = invertPatch(generated.patch)
  expect(inverted).toBeDefined()
  expect(applyPatch(after, inverted!)).toBe(before)
})

test("multi-hunk Diffs validate and count every hunk", () => {
  const before = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n") + "\n"
  const after = before.replace("line 2", "line two").replace("line 17", "line seventeen")
  const generated = generateDiff("a.txt", before, after)
  expect(generated).toBeDefined()
  expect(generated?.additions).toBe(2)
  expect(generated?.deletions).toBe(2)
  expect(generated!.patch.match(/^@@ /gm)?.length).toBe(2)
  expect(unifiedCounts(generated!.patch)).toEqual({ additions: 2, deletions: 2 })
  expect(applyPatch(before, generated!.patch)).toBe(after)
})

test("diffLines always rebuilds the after side and reports minimal scripts", () => {
  const cases: Array<[string[], string[]]> = [
    [["a"], ["b"]],
    [["a", "b", "c"], ["a", "c", "d"]],
    [["a", "a", "a"], ["a", "a"]],
    [["x", "y"], []],
  ]
  for (const [before, after] of cases) {
    const result = diffLines(before, after)
    expect(result.minimal).toBe(true)
    expect(result.edits.filter((edit) => edit.type !== "delete").map((edit) => edit.line)).toEqual(after)
  }
})