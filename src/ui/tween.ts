import type { Statistics } from "../core/types"

/** The numeric sidebar fields that roll when a session changes. */
export const motionFields = [
  "operations", "additions", "deletions", "estimatedAdditions", "estimatedDeletions",
  "inferredAdditions", "inferredDeletions", "reconstructedAdditions", "reconstructedDeletions", "unknownAdditions", "unknownDeletions",
] as const

export type MotionField = (typeof motionFields)[number]
export type MotionValues = Record<MotionField, number>

/** Counts roll for roughly this long, independent of the terminal frame rate. */
export const motionDuration = 180

/** How long a changed row keeps its highlight before it fades out. */
export const flashDuration = 640

/** Snapshot the fields the sidebar displays, defaulting missing statistics to zero. */
export function motionValues(stats?: Partial<Statistics>): MotionValues {
  const values = {} as MotionValues
  for (const field of motionFields) values[field] = stats?.[field] ?? 0
  return values
}

/** Round every field so the displayed counts stay integers at each frame. */
export function roundedValues(values: MotionValues): MotionValues {
  const rounded = {} as MotionValues
  for (const field of motionFields) rounded[field] = Math.round(values[field])
  return rounded
}

/** Ease-out cubic; clamps out-of-range progress so a late frame snaps to the target. */
export function motionEase(progress: number) {
  const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress
  return 1 - (1 - clamped) ** 3
}

/** Anything the shared animation clock can advance. Returning false releases it. */
export interface Motion {
  step(time: number): boolean
}

/**
 * Eased, per-field tweens toward the latest target. A retarget starts from the
 * value that is currently on screen, so rapid updates never jump backwards.
 */
export class MotionTween<K extends string = MotionField> implements Motion {
  readonly values: Record<K, number>
  private readonly tweens = new Map<K, { from: number; to: number; start: number }>()

  constructor(
    private readonly keys: readonly K[],
    initial: Record<K, number>,
    readonly duration = motionDuration,
  ) {
    this.values = { ...initial }
  }

  get animating() {
    return this.tweens.size > 0
  }

  /** Point every field at a new target; returns true when something needs a frame. */
  retarget(next: Record<K, number>) {
    let changed = false
    for (const key of this.keys) {
      const to = next[key] ?? 0
      const tween = this.tweens.get(key)
      if (!tween && to === this.values[key]) continue
      // Already heading there, or retargeted to the same value mid-flight.
      if (tween && tween.to === to) continue
      this.tweens.set(key, { from: this.values[key], to, start: -1 })
      changed = true
    }
    return changed
  }

  /** Jump to a target without animating, used when no animation clock is available. */
  snap(next: Record<K, number>) {
    for (const key of this.keys) this.values[key] = next[key] ?? 0
    this.tweens.clear()
  }

  /** Advance to the clock's frame time. The first frame anchors the animation. */
  step(time: number) {
    for (const [key, tween] of this.tweens) {
      if (tween.start < 0) tween.start = time
      const progress = this.duration > 0 ? (time - tween.start) / this.duration : 1
      if (progress >= 1) {
        this.values[key] = tween.to
        this.tweens.delete(key)
      } else {
        this.values[key] = tween.from + (tween.to - tween.from) * motionEase(progress)
      }
    }
    return this.tweens.size > 0
  }
}

/** A one-shot highlight that starts at full strength and eases back to zero. */
export class FlashTween implements Motion {
  level = 0
  private start = -1

  constructor(readonly duration = flashDuration) {}

  reset() {
    this.level = 1
    this.start = -1
  }

  step(time: number) {
    if (this.start < 0) this.start = time
    const progress = this.duration > 0 ? (time - this.start) / this.duration : 1
    if (progress >= 1) {
      this.level = 0
      this.start = -1
      return false
    }
    this.level = 1 - motionEase(progress)
    return true
  }
}