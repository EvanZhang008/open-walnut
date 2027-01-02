/**
 * When a chat's scroll is at rest: the wait a browser spec takes between a scroll and what it reads or
 * presses there. In a file of its own, for a spec that takes it takes nothing else with it: the guards
 * that read a spec with the files it imports would count the full screen specs' own sends as its own
 * (2026-12-25, sent-row-time-guard.test.ts after page find took it).
 */
import { expect, type Locator } from '@playwright/test'
import { readingLine } from './reading-line'

/** The longest the spec waits on WebKit's passes: for one to run, or for the place after them. */
export const PASS_WAIT_MS = 20_000
/** The longest a settle waits in Chromium: the main thread's quiet it replaced (idle(), home-to-org-commit-reads.ts). */
export const IDLE_WAIT_MS = 10_000
/**
 * Frames in a row the watched quantity must stand the same: the line anchor's chase of a size change
 * (CHASE_FRAMES, 4, in useLineAnchor.ts) and the observer's frame before it, plus one, so the product
 * had the frames to move it.
 */
export const STILL_FRAMES = 6

export const gapOf = (history: Locator) => history.evaluate((h) => Math.round(h.scrollHeight - h.clientHeight - h.scrollTop))

/**
 * What a step asserts, so what its settle watches: the box's scroll (a wheel's, the reader's own), its
 * distance from the end (a step from the end), or the noted line's distance from the visible top
 * (a step from mid-history; reading-line.ts, noted first).
 */
export type Watched = 'top' | 'gap' | 'line'
/** What settleOn saw: whether the place settled, the frames and ms it took, why not, and the last moves. */
export interface Settled { ok: boolean; frames: number; ms: number; why: string; moves: string[] }

/**
 * Until the watched quantity stood the same STILL_FRAMES frames in a row and for at least the passes'
 * own delay (release-offscreen-layers.ts SETTLE_DELAY_MS, read from the page), with no layer release
 * pass running, planned or owed on the box (WebKit; none runs in Chromium). At most `waitMs`: by default
 * PASS_WAIT_MS in WebKit, IDLE_WAIT_MS in Chromium. A box still moving, or a pass still to come, is a
 * failed step, never a place read in the middle of it.
 *
 * The time counts from the last rows the chat drew. Full screen opens the review column, and the chat
 * then draws its rows back to the first question a few at a time (on the heavy Home 99 to 514 rows in
 * nine steps, each of which plans the passes anew): 11 to 13 s on a quiet machine, over 20 s on a busy
 * one with the line where it was all along. Only more rows than ever count, so it ends with the rows
 * the chat has; a pass that starts over, or a place that moves, gets no more time.
 */
export const settleOn = (history: Locator, watched: Watched, webkit: boolean, waitMs: number = webkit ? PASS_WAIT_MS : IDLE_WAIT_MS) => history.evaluate((h, [watched, webkit, frames, waitMs, lineSrc]) => new Promise<Settled>((done) => {
  type State = { running: boolean; due: boolean; owed: boolean }
  const hook = (window as unknown as { __walnutLayerRelease?: { settleMs: number; state: (box: HTMLElement) => State | null } }).__walnutLayerRelease
  const t0 = performance.now()
  if (!hook) { done({ ok: false, frames: 0, ms: 0, why: 'the build has no layer release handle (TEST_HOOKS)', moves: [] }); return }
  const line = watched === 'line' ? new Function(`return (${lineSrc})`)() as (box: Element, a: readonly [boolean, number]) => { dy: number } | null : null
  const read = (): number | null => watched === 'top' ? Math.round(h.scrollTop)
    : watched === 'gap' ? Math.round(h.scrollHeight - h.clientHeight - h.scrollTop)
    : line!(h, [false, 2])?.dy ?? null
  const rows = () => h.querySelectorAll('[data-message-id]').length
  let most = rows()
  let until = t0 + waitMs
  let last = read()
  let since = t0
  let same = 0
  let seen = 0
  let why = ''
  const moves: string[] = []
  const end = (ok: boolean) => done({ ok, frames: seen, ms: Math.round(performance.now() - t0), why, moves })
  const tick = () => {
    seen++
    const now = performance.now()
    const q = read()
    const drawn = rows()
    if (drawn > most) { most = drawn; until = now + waitMs }
    const s = hook.state(h as HTMLElement)
    if (webkit && !s) { why = 'no pass state for this box in WebKit'; end(false); return }
    const busy = s && (s.running || s.due || s.owed) ? `a pass ${s.running ? 'running' : s.due ? 'planned' : 'owed'}` : ''
    if (q !== last) {
      moves.push(`${Math.round(now - t0)}: ${last}->${q}`)
      if (moves.length > 12) moves.shift()
    }
    if (q !== last || busy) { why = busy || 'moving'; last = q; since = now; same = 0 } else same++
    if (same >= frames && now - since >= hook.settleMs) { why = 'settled'; end(true); return }
    if (now > until) { if (why === 'settled' || !why) why = `only ${seen} frames`; end(false); return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), [watched, webkit, STILL_FRAMES, waitMs, readingLine.toString()] as const)

/** Assert settleOn, its frames, time, reason and last moves in the message. */
export async function expectSettled(history: Locator, watched: Watched, webkit: boolean, what: string, waitMs?: number): Promise<void> {
  const s = await settleOn(history, watched, webkit, waitMs)
  expect(s.ok, `${what}: the ${watched} stood ${STILL_FRAMES} frames and the passes' delay with no pass running, planned or owed (${s.frames} frames in ${s.ms} ms; ${s.why}; last moves ${s.moves.join('; ') || 'none'})`).toBe(true)
}
