import { expect, test } from "bun:test"
import { motionFields, motionValues, MotionTween, FlashTween, motionEase, roundedValues } from "../src/ui/tween"

const counts = { operations: 2, additions: 10, deletions: 4, estimatedAdditions: 0, estimatedDeletions: 1,
  reconstructedAdditions: 0, reconstructedDeletions: 0, unknownAdditions: 0, unknownDeletions: 0 }

test("motion values default missing fields and round every displayed count", () => {
  for (const field of motionFields) expect(motionValues()[field]).toBe(0)
  expect(motionValues({})).toEqual(motionValues())
  expect(motionValues(counts)).toMatchObject({ operations: 2, additions: 10, deletions: 4, estimatedDeletions: 1 })
  expect(roundedValues({ ...motionValues(counts), additions: 10.4, deletions: 3.6 }))
    .toMatchObject({ additions: 10, deletions: 4 })
})

test("motion easing stays inside the frame budget", () => {
  expect(motionEase(0)).toBe(0)
  expect(motionEase(1)).toBe(1)
  expect(motionEase(0.5)).toBeGreaterThan(0.5)
  expect(motionEase(-1)).toBe(0)
  expect(motionEase(2)).toBe(1)
})

test("a tween ignores the initial value, rolls on change and lands exactly on its target", () => {
  const tween = new MotionTween(motionFields, motionValues(counts), 100)
  expect(tween.animating).toBe(false)
  expect(tween.retarget(motionValues(counts))).toBe(false)

  expect(tween.retarget(motionValues({ ...counts, additions: 30 }))).toBe(true)
  // The first frame anchors the roll at the value that was on screen.
  expect(tween.step(1000)).toBe(true)
  expect(tween.values.additions).toBe(10)
  tween.step(1050)
  expect(tween.values.additions).toBeGreaterThan(10)
  expect(tween.values.additions).toBeLessThan(30)
  expect(tween.step(1100)).toBe(false)
  expect(tween.values.additions).toBe(30)
  expect(tween.animating).toBe(false)
})

test("a retarget mid-roll starts from the currently displayed value", () => {
  const tween = new MotionTween(motionFields, motionValues(counts), 100)
  tween.retarget(motionValues({ ...counts, additions: 30 }))
  tween.step(0)
  tween.step(50)
  const displayed = tween.values.additions
  expect(displayed).toBeGreaterThan(10)
  expect(displayed).toBeLessThan(30)

  tween.retarget(motionValues({ ...counts, additions: 0 }))
  tween.step(60)
  expect(tween.values.additions).toBeLessThan(displayed + 0.001)
  expect(tween.values.additions).toBeGreaterThan(0)
  expect(tween.step(200)).toBe(false)
  expect(tween.values.additions).toBe(0)
})

test("a flash starts at full strength and fades to zero", () => {
  const flash = new FlashTween(100)
  expect(flash.level).toBe(0)
  flash.reset()
  expect(flash.step(0)).toBe(true)
  expect(flash.level).toBe(1)
  flash.step(50)
  expect(flash.level).toBeGreaterThan(0)
  expect(flash.level).toBeLessThan(1)
  expect(flash.step(100)).toBe(false)
  expect(flash.level).toBe(0)
})