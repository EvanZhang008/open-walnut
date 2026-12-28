/**
 * A hidden page moves itself to the build the server serves, and checks where it came back
 * (web/src/utils/self-move.ts). 2026-12-28: a window ran one old build through 46 deploys of a day.
 * 2026-12-24: the reload of a hidden page before this one ran 54 times a day and put the reader's
 * list at its top each time. So each condition is held here alone, with every other one met, on a
 * clock the test moves: in view it never moves, however long nobody touches it.
 */
import { describe, expect, it } from 'vitest'
import {
  AWAY_MS, CHECK_MS, GAP_MS, NEVER_LEFT_MS, RETRY_MS, SELF_MOVE_LAST_KEY, SELF_MOVE_NOTE_KEY, SELF_MOVE_OFF_KEY, SETTLE_MS, WOKE_MS,
  checkSelfMove, createSelfMove, selfMoveOff,
} from '../../web/src/utils/self-move'

function storage(refuses = false) {
  const held = new Map<string, string>()
  return {
    held,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => { if (refuses) throw new Error('quota'); held.set(k, v) },
    removeItem: (k: string) => { held.delete(k) },
  }
}

/** A page over a clock: `pass` runs each timer at its time, letting what it starts settle. */
function page() {
  const at = {
    t: 1_700_000_000_000, hidden: false, served: 'NEW' as string | null | Error, holds: null as string | null,
    look: 'card 7' as string, budget: 'reload' as 'reload' | 'give-up' | 'uncounted', reloads: 0,
    asked: 0, whileAsked: () => {}, running: 'NEW', gone: false,
  }
  const session = storage(), local = storage()
  const lines: Array<{ level: string; line: string; data?: Record<string, unknown> }> = []
  const timers = new Map<number, { fn: () => void; due: number }>()
  const visibility = new Set<() => void>(), inputs = new Set<() => void>()
  let next = 1
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  const deps = {
    hidden: () => at.hidden,
    onVisibility: (cb: () => void) => { visibility.add(cb); return () => { visibility.delete(cb) } },
    onInput: (cb: () => void) => { inputs.add(cb); return () => { inputs.delete(cb) } },
    now: () => at.t,
    setTimeout: (fn: () => void, ms: number) => { timers.set(next, { fn, due: at.t + ms }); return next++ },
    clearTimeout: (id: unknown) => { timers.delete(id as number) },
    session: () => session, local: () => local,
    served: async () => { at.asked++; at.whileAsked(); if (at.served instanceof Error) throw at.served; return at.served },
    page: { holds: () => at.holds, look: () => at.look, moved: (was: unknown) => (was === at.look ? null : { part: 'thread card', lost: !at.gone }) },
    running: () => at.running,
    count: () => at.budget,
    reload: () => { at.reloads++ },
    say: (level: string, line: string, data?: Record<string, unknown>) => { lines.push({ level, line, data }) },
  }
  return {
    at, session, local, lines, timers, visibility, inputs, deps, settle,
    pass: async (ms: number) => {
      const end = at.t + ms
      for (;;) {
        const due = [...timers].filter(([, x]) => x.due <= end).sort((a, b) => a[1].due - b[1].due)[0]
        if (!due) break
        timers.delete(due[0])
        at.t = Math.max(at.t, due[1].due)
        due[1].fn()
        await settle()
      }
      at.t = end
      await settle()
    },
    show: (hidden: boolean) => { at.hidden = hidden; for (const cb of [...visibility]) cb() },
    input: () => { for (const cb of [...inputs]) cb() },
  }
}
type Page = ReturnType<typeof page>
/** Behind, then hidden: nothing but time is missing. */
function leaving(change: (p: Page) => void = () => {}): Page {
  const p = page()
  change(p)
  createSelfMove(p.deps).behind('OLD')
  p.show(true)
  return p
}

describe('a hidden page moves itself to the build served', () => {
  it('ten minutes hidden, with nothing in the way: once, and what was on screen is written down first', async () => {
    const p = leaving()
    await p.pass(AWAY_MS - 1)
    expect(p.at.reloads, 'not a moment sooner').toBe(0)
    await p.pass(1)
    expect(p.at.reloads).toBe(1)
    expect(p.at.asked, 'the server is asked right then').toBe(1)
    expect(JSON.parse(p.session.held.get(SELF_MOVE_NOTE_KEY)!)).toEqual({ at: p.at.t, from: 'OLD', to: 'NEW', look: 'card 7' })
    expect(p.session.held.get(SELF_MOVE_LAST_KEY)).toBe(String(p.at.t))
  })

  it('in view it never does: not after a day without an input, whatever was deployed', async () => {
    const p = page()
    const move = createSelfMove(p.deps)
    for (let i = 0; i < 46; i++) { move.behind('OLD'); await p.pass(30 * 60_000) }
    expect(p.at.reloads).toBe(0)
    expect(p.at.asked, 'it does not even ask').toBe(0)
  })

  it('hidden ten minutes in pieces is not ten minutes', async () => {
    const p = leaving()
    for (let i = 0; i < 5; i++) { await p.pass(AWAY_MS - 1_000); p.show(false); await p.pass(1_000); p.show(true) }
    expect(p.at.reloads).toBe(0)
  })

  it('hidden long before the deploy, it has waited already', async () => {
    const p = page()
    const move = createSelfMove(p.deps)
    p.show(true)
    await p.pass(AWAY_MS)
    expect(p.at.reloads, 'no newer build, no move').toBe(0)
    move.behind('OLD')
    await p.pass(0)
    expect(p.at.reloads).toBe(1)
  })

  it('five deploys while it is hidden are one move, to the build served then', async () => {
    const p = page()
    const move = createSelfMove(p.deps)
    move.behind('OLD')
    p.show(true)
    for (let i = 1; i <= 5; i++) { p.at.served = `NEW${i}`; move.behind('OLD'); await p.pass(60_000) }
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
    expect(JSON.parse(p.session.held.get(SELF_MOVE_NOTE_KEY) ?? '{"to":"NEW5"}').to).toBe('NEW5')
  })

  // Each alone, everything else met: it stays, and moves within a minute once the one is gone.
  it.each([
    ['words not sent', (p: Page) => { p.at.holds = 'words not sent or not saved' }, (p: Page) => { p.at.holds = null }],
    ['voice or a recording', (p: Page) => { p.at.holds = 'voice or a recording' }, (p: Page) => { p.at.holds = null }],
    ['a dialog or a menu open', (p: Page) => { p.at.holds = 'a dialog or a menu is open' }, (p: Page) => { p.at.holds = null }],
    ['a server that does not answer', (p: Page) => { p.at.served = null }, (p: Page) => { p.at.served = 'NEW' }],
    ['a server that fails', (p: Page) => { p.at.served = new Error('offline') }, (p: Page) => { p.at.served = 'NEW' }],
  ])('%s holds it while it lasts', async (_name, begin, end) => {
    const p = leaving(begin)
    await p.pass(AWAY_MS + 60 * 60_000)
    expect(p.at.reloads).toBe(0)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    expect(p.lines.filter((l) => l.level === 'info'), 'said once, not each minute').toHaveLength(1)
    end(p)
    await p.pass(RETRY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('the server serves what it runs after all (a rollback): no move', async () => {
    const p = leaving((x) => { x.at.served = 'OLD' })
    await p.pass(AWAY_MS + 60 * 60_000)
    expect(p.at.reloads).toBe(0)
  })

  it('told that it is current again, it waits for nothing', async () => {
    const p = page()
    const move = createSelfMove(p.deps)
    move.behind('OLD')
    p.show(true)
    move.current()
    await p.pass(AWAY_MS * 2)
    expect(p.at.asked).toBe(0)
  })

  it('at most once in two hours', async () => {
    const p = leaving((x) => { x.session.held.set(SELF_MOVE_LAST_KEY, String(x.at.t)) })
    await p.pass(GAP_MS - 1)
    expect(p.at.reloads).toBe(0)
    await p.pass(RETRY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('turned off in this browser it never moves; the key removed, it does', async () => {
    const p = leaving((x) => { x.local.held.set(SELF_MOVE_OFF_KEY, JSON.stringify({ at: '2026-12-28T00:00:00.000Z', why: 'thread card', build: 'OLD' })) })
    expect(selfMoveOff(p.deps.local, 'OLD')).toBe('thread card')
    await p.pass(AWAY_MS + 60 * 60_000)
    expect(p.at.reloads).toBe(0)
    p.local.removeItem(SELF_MOVE_OFF_KEY)
    p.show(false)
    p.show(true)
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('the reader back, or a dictation begun, while the server answers: it stays', async () => {
    const back = leaving((x) => { x.at.whileAsked = () => x.show(false) })
    await back.pass(AWAY_MS)
    expect(back.at.reloads).toBe(0)
    const speaking = leaving((x) => { x.at.whileAsked = () => { x.at.holds = 'voice or a recording' } })
    await speaking.pass(AWAY_MS)
    expect(speaking.at.reloads).toBe(0)
  })

  it('a timer that slept with the machine waits once more: the lid is just opening', async () => {
    const p = leaving()
    const [id, timer] = [...p.timers][0]!
    p.timers.delete(id)
    p.at.t += AWAY_MS + WOKE_MS + 1
    timer.fn()
    await p.settle()
    expect(p.at.reloads).toBe(0)
    await p.pass(RETRY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('storage that keeps nothing, or no reload left in the tab\'s budget: no move, and no note of one', async () => {
    const p = page()
    const refusing = storage(true)
    createSelfMove({ ...p.deps, session: () => refusing }).behind('OLD')
    p.show(true)
    await p.pass(AWAY_MS * 2)
    expect(p.at.reloads).toBe(0)
    // Chrome with site data blocked: reading window.sessionStorage itself throws.
    const blocked = page()
    createSelfMove({ ...blocked.deps, session: () => { throw new DOMException('The operation is insecure.', 'SecurityError') } }).behind('OLD')
    blocked.show(true)
    await blocked.pass(AWAY_MS * 2)
    expect(blocked.at.reloads).toBe(0)
    const spent = leaving((x) => { x.at.budget = 'give-up' })
    await spent.pass(AWAY_MS)
    expect(spent.at.reloads).toBe(0)
    expect(spent.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    expect(selfMoveOff(() => { throw new Error('storage is off') }, 'OLD'), 'a browser that cannot be turned off counts as off').toBe('storage')
  })

  it('a reload that never happened leaves no note to be checked', async () => {
    const p = leaving()
    await p.pass(AWAY_MS)
    await p.pass(NEVER_LEFT_MS)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
  })

  it('stopped, it holds no timer and hears nothing', () => {
    const p = page()
    const move = createSelfMove(p.deps)
    move.behind('OLD')
    p.show(true)
    move.stop()
    expect(p.timers.size).toBe(0)
    expect(p.visibility.size).toBe(0)
  })
})

describe('once it is looked at again, it checks that everything stands where it stood', () => {
  /** The page a move loaded, still hidden. */
  async function arrived(look = 'card 7'): Promise<Page> {
    const p = page()
    p.at.hidden = true
    p.session.held.set(SELF_MOVE_NOTE_KEY, JSON.stringify({ at: p.at.t, from: 'OLD', to: 'NEW', look: 'card 7' }))
    p.at.look = look
    checkSelfMove(p.deps)
    await p.settle()
    return p
  }

  it('hidden, it judges nothing, for as long as that is; in place once shown, it says so and stays on', async () => {
    const p = await arrived('still being read')
    await p.pass(8 * 60 * 60_000)
    expect(p.lines).toEqual([])
    p.show(false)
    await p.pass(SETTLE_MS + 1_000)
    p.at.look = 'card 7'
    await p.pass(1_000)
    expect(p.lines.map((l) => l.level)).toEqual(['info'])
    expect(p.lines[0]!.line).toContain('everything stands where it stood')
    expect(selfMoveOff(p.deps.local, 'NEW')).toBeNull()
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
  })

  // A hidden tab draws no frame: the list fills under him only once he is back.
  it('in place as it is shown, moved by what is drawn a moment later: that is what it judges', async () => {
    const p = await arrived('card 7')
    p.show(false)
    await p.pass(500)
    expect(p.lines).toEqual([])
    p.at.look = 'pushed down by the cards above it'
    await p.pass(CHECK_MS)
    expect(p.lines.map((l) => l.data?.moved)).toEqual(['thread card'])
    expect(selfMoveOff(p.deps.local, 'NEW')).toBe('thread card')
  })

  it('elsewhere when its time is up: turned off in this browser, with what moved, and one line that says which', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(CHECK_MS)
    expect(p.lines).toHaveLength(1)
    expect(p.lines[0]).toMatchObject({ level: 'error', data: { moved: 'thread card', kept: true, from: 'OLD', to: 'NEW', key: SELF_MOVE_OFF_KEY } })
    expect(JSON.parse(p.local.held.get(SELF_MOVE_OFF_KEY)!)).toMatchObject({ why: 'thread card', build: 'NEW', at: new Date(p.at.t).toISOString() })
    // And from then on it only tells.
    createSelfMove(p.deps).behind('NEW')
    p.show(true)
    p.at.served = 'NEWER'
    await p.pass(GAP_MS + AWAY_MS)
    expect(p.at.reloads).toBe(0)
  })

  it('off for the build that did it alone: the next one, loaded at his press, moves itself again', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(CHECK_MS)
    expect(selfMoveOff(p.deps.local, 'NEW')).toBe('thread card')
    expect(selfMoveOff(p.deps.local, 'NEWER')).toBeNull()
    p.at.served = 'NEWEST'
    createSelfMove(p.deps).behind('NEWER')
    p.show(true)
    await p.pass(GAP_MS + AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('what is gone or changed meanwhile is said as not known, and turns nothing off', async () => {
    const p = await arrived('the card is closed')
    p.at.gone = true
    p.show(false)
    await p.pass(CHECK_MS)
    expect(p.lines.map((l) => [l.level, l.data?.moved])).toEqual([['info', 'thread card']])
    expect(p.lines[0]!.line).toContain('cannot be said')
    expect(p.local.held.has(SELF_MOVE_OFF_KEY)).toBe(false)
  })

  it('the reader moves it himself before it was whole: nothing is known, nothing is turned off', async () => {
    const p = await arrived('still being read')
    p.show(false)
    await p.pass(SETTLE_MS - 1)
    p.input()
    expect(p.lines.map((l) => [l.level, l.data?.moved])).toEqual([['info', 'thread card']])
    expect(selfMoveOff(p.deps.local, 'NEW')).toBeNull()
    await p.pass(CHECK_MS)
    expect(p.lines).toHaveLength(1)
  })

  it('still elsewhere when he takes it in hand a while later: that is what he saw, so it is off', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(SETTLE_MS)
    p.input()
    expect(selfMoveOff(p.deps.local, 'NEW')).toBe('thread card')
  })

  it('a page no self-move loaded checks nothing', async () => {
    const p = page()
    checkSelfMove(p.deps)
    await p.pass(CHECK_MS)
    expect(p.lines).toEqual([])
    expect(p.timers.size + p.visibility.size + p.inputs.size).toBe(0)
  })
})
