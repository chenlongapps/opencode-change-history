import { describe, expect, test } from "bun:test"
import { autoTreeWidth, clampTreeWidth, splitBounds, splitLayout, type TreeMetrics } from "../src/ui/layout"
import { middleEllipsis } from "../src/ui/presentation"

const columns = { added: 4, removed: 4 }
const metrics: TreeMetrics = { names: [12, 16, 20, 24], depth: 2 }

describe("middle ellipsis", () => {
  test("keeps the filename head and its extension", () => {
    expect(middleEllipsis("changes-sidebar.test.tsx", 21)).toBe("changes-side…test.tsx")
    expect(middleEllipsis("application-config.json", 20)).toBe("application…fig.json")
    expect(middleEllipsis("MainActivityViewModel.kt", 21)).toBe("MainActivity…Model.kt")
  })

  test("returns the name unchanged when it fits and handles tiny widths", () => {
    expect(middleEllipsis("changes-sidebar.test.tsx", 24)).toBe("changes-sidebar.test.tsx")
    expect(middleEllipsis("abc.ts", 0)).toBe("")
    expect(middleEllipsis("abc.ts", 1)).toBe("…")
    expect(Bun.stringWidth(middleEllipsis("abc.ts", 4))).toBeLessThanOrEqual(4)
  })

  test("measures wide, combining and joined graphemes in terminal cells", () => {
    const name = "项目/文件000-👩‍💻e\u0301.ts"
    const result = middleEllipsis(name, 14)
    expect(Bun.stringWidth(result)).toBeLessThanOrEqual(14)
    expect(result.startsWith("项目")).toBe(true)
    expect(result.endsWith("e\u0301.ts")).toBe(true)
    expect(result).not.toMatch(/[\u200d\u0301]$/)

    const chinese = "这是一个非常长的中文文件名测试.tsx"
    const shortened = middleEllipsis(chinese, 12)
    expect(Bun.stringWidth(shortened)).toBeLessThanOrEqual(12)
    expect(shortened.endsWith(".tsx")).toBe(true)
    expect(shortened.includes("\u200d")).toBe(false)
  })
})

describe("split layout", () => {
  test("keeps automatic widths inside the suggested ratio and stable across content changes", () => {
    const initial = autoTreeWidth({ width: 100, columns, metrics })
    expect(initial).toBeGreaterThanOrEqual(25)
    expect(initial).toBeLessThanOrEqual(40)

    const longer = autoTreeWidth({
      width: 100,
      columns,
      metrics: { names: [12, 16, 20, 200], depth: 2 },
    })
    expect(longer).toBe(initial)

    const deeper = autoTreeWidth({
      width: 100,
      columns: { added: 7, removed: 7 },
      metrics: { names: [12, 16], depth: 5 },
    })
    expect(deeper).toBeGreaterThanOrEqual(initial)
    expect(deeper).toBeLessThanOrEqual(40)
  })

  test("reserves space for deep indentation and the fixed count columns", () => {
    const width = 68
    const tree = autoTreeWidth({
      width,
      columns: { added: 7, removed: 7 },
      metrics: { names: [24], depth: 6 },
    })
    expect(tree).toBeGreaterThanOrEqual(25)
    expect(tree).toBeLessThanOrEqual(39)
    expect(splitLayout({ width, columns, metrics, preferred: undefined }).detail).toBeGreaterThanOrEqual(28)
  })

  test("lets a manual width override the automatic ratio but clamps it on resize", () => {
    expect(splitLayout({ width: 100, columns, metrics, preferred: 20 }).tree).toBe(20)
    expect(splitLayout({ width: 100, columns, metrics, preferred: 90 }).tree).toBe(71)
    expect(clampTreeWidth(90, 60)).toBe(31)
    expect(clampTreeWidth(1, 100)).toBe(splitBounds(100).min)
    expect(clampTreeWidth(1, 100, { added: 7, removed: 7 })).toBe(20)
    expect(splitLayout({ width: 100, columns, metrics, preferred: 40 }).detail).toBe(59)
  })
})
