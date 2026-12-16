/**
 * The seen mark of holding words (threads_card_boxes, web/src/components/org/thread-seen-write.ts;
 * review round 1, M4, S1, S2): never under automation unless a spec opts in (one rule with the time
 * tracker, test-run.ts passiveWritesAllowed); sent once, when the box is no longer in front of him
 * after a stretch there of at least the reading time, never while he reads it; a failed write is
 * logged, never shown, and tried at most once more.
 *
 * Fails when the write fires under automation, fires while the box is still in front of him, fires
 * after a stretch shorter than the reading time, fires twice, or is tried a third time; and when a
 * box under a cover (`[inert]`: the list while its search's found cards stand over it) counts as in
 * front of him.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { passiveWritesAllowed } from '../../web/src/api/test-run'
import { SEEN_AUTOMATION_OPT_IN, SEEN_CLOCK, SEEN_TRIES, _resetSeenWrites, inFrontOfHim, seenMayTry, seenStep, writeSeen, type SeenClock } from '../../web/src/components/org/thread-seen-write'

afterEach(() => { vi.unstubAllGlobals(); _resetSeenWrites() })

const store = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null })

describe('never under automation unless a spec opts in', () => {
  it('a person\'s window writes; an automated one only with the opt-in set', () => {
    vi.stubGlobal('navigator', { webdriver: false })
    expect(passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)).toBe(true)
    vi.stubGlobal('navigator', { webdriver: true })
    vi.stubGlobal('localStorage', store({}))
    expect(passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)).toBe(false)
    vi.stubGlobal('localStorage', store({ [SEEN_AUTOMATION_OPT_IN]: '1' }))
    expect(passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)).toBe(true)
    // The time tracker's opt-in is its own: it never opens this write.
    vi.stubGlobal('localStorage', store({ 'walnut.time.allowAutomation': '1' }))
    expect(passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)).toBe(false)
  })

  it('storage that cannot be read is no opt-in', () => {
    vi.stubGlobal('navigator', { webdriver: true })
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') } })
    expect(passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)).toBe(false)
  })
})

describe('sent when the box is no longer in front of him, after the reading time', () => {
  const MS = 4000
  const run = (steps: Array<{ shown: boolean; leave?: boolean; now: number }>) => {
    let c: SeenClock = SEEN_CLOCK
    const sent: number[] = []
    for (const s of steps) {
      const r = seenStep(c, MS, s)
      c = r.clock
      if (r.send) sent.push(s.now)
    }
    return sent
  }

  it('never while he still has it in front of him, however long', () => {
    expect(run([{ shown: true, now: 0 }, { shown: true, now: 60_000 }, { shown: true, now: 600_000 }])).toEqual([])
  })

  it('once it leaves the screen after the reading time: one write', () => {
    expect(run([{ shown: true, now: 0 }, { shown: false, now: MS + 1 }, { shown: true, now: MS + 2 }, { shown: false, now: 3 * MS }])).toEqual([MS + 1])
  })

  it('folded, closed or the page gone after the reading time: written as it goes', () => {
    expect(run([{ shown: true, now: 0 }, { shown: true, leave: true, now: MS }])).toEqual([MS])
  })

  it('a stretch shorter than the reading time is no read, and starts over', () => {
    expect(run([{ shown: true, now: 0 }, { shown: false, now: MS - 1 }, { shown: true, now: MS }, { shown: false, now: 2 * MS - 1 }])).toEqual([])
    expect(run([{ shown: true, now: 0 }, { shown: false, now: MS - 1 }, { shown: true, now: MS }, { shown: false, now: 2 * MS }])).toEqual([2 * MS])
  })

  it('never shown at all: nothing, even when it goes', () => {
    expect(run([{ shown: false, now: 0 }, { shown: false, leave: true, now: 60_000 }])).toEqual([])
  })
})

describe('a box under a cover is never in front of him', () => {
  const { document } = parseHTML('<!DOCTYPE html><html><body>'
    + '<div id="list" inert><ul><li><div id="covered"></div></li></ul></div>'
    + '<div id="layer"><ul><li><div id="found"></div></li></ul></div>'
    + '</body></html>')
  const page = (visibilityState: 'visible' | 'hidden', focused = true) => ({ visibilityState, hasFocus: () => focused })
  const covered = document.getElementById('covered')!
  const found = document.getElementById('found')!

  it('the same box on screen: in the list under the found cards no, in the layer over it yes', () => {
    expect(inFrontOfHim(covered, true, page('visible'))).toBe(false)
    expect(inFrontOfHim(found, true, page('visible'))).toBe(true)
  })

  it('the cover gone, the list\'s box counts again', () => {
    const list = document.getElementById('list')!
    list.removeAttribute('inert')
    expect(inFrontOfHim(covered, true, page('visible'))).toBe(true)
    list.setAttribute('inert', '')
    expect(inFrontOfHim(covered, true, page('visible'))).toBe(false)
  })

  it('off screen, a hidden tab or an unfocused window are still not in front of him', () => {
    expect(inFrontOfHim(found, false, page('visible'))).toBe(false)
    expect(inFrontOfHim(found, true, page('hidden'))).toBe(false)
    expect(inFrontOfHim(found, true, page('visible', false))).toBe(false)
  })

  it('a covered stretch is no reading time: the clock stops as the cover comes', () => {
    const MS = 4000
    // In view the whole time; covered from 1 s to 9 s; off screen at 10 s.
    let c: SeenClock = SEEN_CLOCK
    const sent: number[] = []
    for (const [el, now, inView] of [[found, 0, true], [covered, 1000, true], [found, 9000, true], [found, 10_000, false]] as const) {
      const r = seenStep(c, MS, { shown: inFrontOfHim(el, inView, page('visible')), now })
      c = r.clock
      if (r.send) sent.push(now)
    }
    expect(sent).toEqual([])
  })
})

describe('a failed write shows him nothing, and is tried at most once more', () => {
  it('logged, retried on a later view only, then given up', async () => {
    const key = 'th-barn\ntm-0000c1\n2026-11-10T11:51:00.000Z'
    const write = vi.fn(async () => false)
    const ids = { threadId: 'th-barn', messageId: 'tm-0000c1' }
    await writeSeen(key, write, ids)
    expect(seenMayTry(key)).toBe(true)
    await writeSeen(key, write, ids)
    expect(write).toHaveBeenCalledTimes(SEEN_TRIES)
    expect(seenMayTry(key)).toBe(false)
    await writeSeen(key, write, ids)
    expect(write).toHaveBeenCalledTimes(SEEN_TRIES)
  })

  it('a write that saved is never sent again (two surfaces of one card write once)', async () => {
    const key = 'th-barn\ntm-0000c2\n2026-11-10T11:51:00.000Z'
    const write = vi.fn(async () => true)
    await writeSeen(key, write, { threadId: 'th-barn', messageId: 'tm-0000c2' })
    await writeSeen(key, write, { threadId: 'th-barn', messageId: 'tm-0000c2' })
    expect(write).toHaveBeenCalledTimes(1)
    // A write that threw counts as a failed try, never an error for him.
    const k2 = `${key}-b`
    await writeSeen(k2, async () => { throw new Error('offline') }, { threadId: 'th-barn', messageId: 'tm-0000c2' })
    expect(seenMayTry(k2)).toBe(true)
  })
})
