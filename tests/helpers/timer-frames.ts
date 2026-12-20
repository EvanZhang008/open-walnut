/**
 * requestAnimationFrame for a test over linkedom: each frame runs on a later timer turn, and the
 * frames still owed are counted, so a test waits until none is left instead of sleeping a fixed
 * time. A 5 ms sleep let a frame chain (useBoxDictation's caret waits up to six frames in a row)
 * outlast it on a loaded host, and the test then read the box before the last frame ran.
 */
import { nextTimerTurn } from './phone-history.js'

export interface TimerFrames {
  request: (cb: (t: number) => void) => number
  cancel: (id: number) => void
  /** Frames asked for that have not run nor been cancelled. */
  readonly owed: number
}

export function timerFrames(): TimerFrames {
  const owed = new Set<ReturnType<typeof setTimeout>>()
  return {
    request: (cb) => {
      const t = setTimeout(() => { owed.delete(t); cb(performance.now()) }, 0)
      owed.add(t)
      return t as unknown as number
    },
    cancel: (id) => {
      const t = id as unknown as ReturnType<typeof setTimeout>
      clearTimeout(t)
      owed.delete(t)
    },
    get owed() { return owed.size },
  }
}

/** At least one timer turn under `act`, then more until no frame is owed (a frame may ask for the next). */
export async function framesDone(act: (cb: () => Promise<void>) => Promise<unknown>, frames: TimerFrames): Promise<void> {
  do await act(async () => { await nextTimerTurn() })
  while (frames.owed > 0)
}
