import { onAnimationTick } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import type { Statistics } from "../core/types"
import {
  motionFields, motionValues, MotionTween, roundedValues,
  type Motion, type MotionField, type MotionValues,
} from "./tween"

/** Frames per second while at least one count or highlight is moving. */
const motionFps = 60

export interface MotionClock {
  /** Keep advancing `motion` until its `step` returns false. */
  follow(motion: Motion): void
  release(motion: Motion): void
}

/**
 * One animation subscription per sidebar, shared by every rolling count and
 * highlight. The subscription stops as soon as everything has settled, so an
 * idle sidebar does not request frames.
 */
export function createMotionClock(): MotionClock {
  const [active, setActive] = createSignal(false)
  const motions = new Set<Motion>()
  onAnimationTick(() => active() ? motionFps : undefined, (_delta, _ticks, time) => {
    let moving = false
    for (const motion of [...motions]) {
      if (motion.step(time)) moving = true
      else motions.delete(motion)
    }
    if (!moving) setActive(false)
  })
  return {
    follow(motion) {
      motions.add(motion)
      if (!active()) setActive(true)
    },
    release(motion) {
      motions.delete(motion)
    },
  }
}

type Retarget = (next: MotionValues, previous: MotionValues) => void

/**
 * Rolling view of a statistics snapshot. The first value is shown as-is; later
 * changes roll from whatever is currently displayed. `onRetarget` runs before
 * the roll starts, which is where a row decides to flash.
 */
export function createRollingStats(
  source: Accessor<Statistics | undefined>,
  clock?: MotionClock,
  onRetarget?: Retarget,
): Accessor<MotionValues> {
  const tween = new MotionTween<MotionField>(motionFields, motionValues(source()))
  const [display, setDisplay] = createSignal<MotionValues>(roundedValues(tween.values))
  const ticker: Motion = {
    step(time) {
      const moving = tween.step(time)
      setDisplay(roundedValues(tween.values))
      return moving
    },
  }
  let mounted = false
  let previous = motionValues(source())
  createEffect(() => {
    const current = source()
    const next = current ? motionValues(current) : undefined
    if (!mounted) {
      mounted = true
      if (next) previous = next
      return
    }
    if (!next || !tween.retarget(next)) return
    onRetarget?.(next, previous)
    previous = next
    if (clock) clock.follow(ticker)
    else {
      tween.snap(next)
      setDisplay(roundedValues(next))
    }
  })
  onCleanup(() => clock?.release(ticker))
  return display
}

/** Rolling integer for standalone counters such as the header's file total. */
export function createRollingValue(source: Accessor<number>, clock?: MotionClock): Accessor<number> {
  const tween = new MotionTween<"value">(["value"], { value: source() })
  const [display, setDisplay] = createSignal(source())
  const ticker: Motion = {
    step(time) {
      const moving = tween.step(time)
      setDisplay(Math.round(tween.values.value))
      return moving
    },
  }
  let mounted = false
  createEffect(() => {
    const next = source()
    if (!mounted) {
      mounted = true
      return
    }
    if (!tween.retarget({ value: next })) return
    if (clock) clock.follow(ticker)
    else {
      tween.snap({ value: next })
      setDisplay(next)
    }
  })
  onCleanup(() => clock?.release(ticker))
  return display
}