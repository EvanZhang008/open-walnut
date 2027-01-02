/**
 * A hidden page moves itself to the build the server serves, and checks where it came back
 * (web/src/utils/self-move.ts). 2026-12-28: a window ran one old build through 46 deploys of a day.
 * 2026-12-24: the reload of a hidden page before this one ran 54 times a day and put the reader's
 * list at its top each time. So each condition is held here alone, with every other one met, on a
 * clock the test moves: in view it moves only once nobody has touched it for an hour while it had the keyboard.
 */
import { describe, expect, it } from 'vitest'
import {
  AWAY_MS, CHECK_MS, IDLE_MS, NEVER_LEFT_MS, NOT_ON_ENGINE, RETRY_MS, SELF_MOVE_LAST_KEY, SELF_MOVE_NOTE_KEY, SELF_MOVE_DEFAULT, SELF_MOVE_OFF_KEY, SETTLE_MS, SPREAD_MS, WOKE_MS,
  checkSelfMove, createSelfMove, hearSwitch, movesItselfHere, onSelfMoveOff, selfMoveOff, switchSays, turnedOffHere, type CheckDeps, type SelfMove, type SelfMoveDeps,
} from '../../web/src/utils/self-move'

/** What the page's side writes down of this window (window-own.ts). */
const OWN = 'walnut.selfMove.window'
function storage(refuses = false) {
  const held = new Map<string, string>()
  return {
    held,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => { if (refuses) throw new Error('quota'); held.set(k, v) },
    removeItem: (k: string) => { held.delete(k) },
  }
}

/** A page over a clock: `pass` runs each timer at its time, letting what it starts settle. `before`: the page its tab showed until now, whose clock and storage it goes on with. */
function page(before?: Page): Page {
  const at = {
    t: before?.at.t ?? 1_700_000_000_000, hidden: before?.at.hidden ?? false, served: 'NEW' as string | null | Error, holds: null as string | null,
    look: 'card 7' as string, budget: 'reload' as 'reload' | 'give-up' | 'uncounted', reloads: 0,
    asked: 0, whileAsked: () => {}, running: 'NEW', gone: false, switched: 'on' as unknown,
    focused: true, engine: true, keepsNothing: false, came: true, chance: 0, stopped: 0,
  }
  const session = before?.session ?? storage(), local = before?.local ?? storage()
  const lines: Array<{ level: string; line: string; data?: Record<string, unknown> }> = []
  const timers = new Map<number, { fn: () => void; due: number }>()
  const visibility = new Set<() => void>(), inputs = new Set<() => void>(), activity = new Set<(hand: boolean) => void>()
  let next = 1
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  const deps = {
    hidden: () => at.hidden,
    onVisibility: (cb: () => void) => { visibility.add(cb); return () => { visibility.delete(cb) } },
    onInput: (cb: () => void) => { inputs.add(cb); return () => { inputs.delete(cb) } },
    focused: () => at.focused,
    engine: () => at.engine,
    onActivity: (cb: (hand: boolean) => void) => { activity.add(cb); return () => { activity.delete(cb) } },
    now: () => at.t,
    setTimeout: (fn: () => void, ms: number) => { timers.set(next, { fn, due: at.t + ms }); return next++ },
    clearTimeout: (id: unknown) => { timers.delete(id as number) },
    session: () => session, local: () => local,
    served: async () => { at.asked++; at.whileAsked(); if (at.served instanceof Error) throw at.served; return { bundle: at.served, selfMove: at.switched } },
    page: { leave: () => { if (at.keepsNothing) throw new Error('quota'); session.held.set(OWN, 'columns'); return () => { session.held.delete(OWN) } }, holds: () => at.holds, came: () => at.came, look: () => at.look, moved: (was: unknown): { part: string; lost: boolean; px?: number } | null => (was === at.look ? null : { part: 'thread card', lost: !at.gone }) },
    running: () => at.running,
    count: () => at.budget,
    reload: () => { at.reloads++ },
    stopReload: () => { at.stopped++ },
    random: () => at.chance,
    say: (level: string, line: string, data?: Record<string, unknown>) => { lines.push({ level, line, data }) },
  }
  return {
    at, session, local, lines, timers, visibility, inputs, activity, deps, settle,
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
    input: () => { for (const cb of [...inputs]) cb(); for (const cb of [...activity]) cb(true) },
  }
}
interface Page {
  at: {
    t: number; hidden: boolean; served: string | null | Error; holds: string | null; look: string
    budget: 'reload' | 'give-up' | 'uncounted'; reloads: number; asked: number; whileAsked: () => void; running: string; gone: boolean; switched: unknown; focused: boolean; engine: boolean; keepsNothing: boolean; came: boolean; chance: number; stopped: number
  }
  session: ReturnType<typeof storage>; local: ReturnType<typeof storage>
  lines: Array<{ level: string; line: string; data?: Record<string, unknown> }>
  timers: Map<number, { fn: () => void; due: number }>
  visibility: Set<() => void>; inputs: Set<() => void>; activity: Set<(hand: boolean) => void>
  deps: SelfMoveDeps & CheckDeps
  settle: () => Promise<void>; pass: (ms: number) => Promise<void>; show: (hidden: boolean) => void; input: () => void
}
/** Behind, then hidden: nothing but time is missing. */
function leaving(change: (p: Page) => void = () => {}): Page {
  const p = page()
  change(p)
  createSelfMove(p.deps).behind('OLD')
  p.show(true)
  return p
}
/** A page as the app starts it, running `runs`: it checks the move that loaded it and may make the next. `before`: the page that was in its tab. */
function load(runs: string, before?: Page): Page & { move: SelfMove } {
  const p = page(before)
  p.at.running = runs
  const move = createSelfMove(p.deps)
  checkSelfMove(p.deps)
  return Object.assign(p, { move })
}
/** The server serves `build`, and the page hears of it. */
function deploy(p: Page & { move: SelfMove }, build: string): void {
  p.at.served = build
  p.move.behind(p.at.running)
}
/** A page on OLD, hidden until it moved itself to NEW with `look` on its screen: the page that reload brought, running `runs`. */
async function moved(runs: string, look = 'card 7'): Promise<Page & { move: SelfMove }> {
  const first = load('OLD')
  first.at.look = look
  deploy(first, 'NEW')
  first.show(true)
  await first.pass(AWAY_MS)
  expect(first.at.reloads).toBe(1)
  return load(runs, first)
}
/** Minute by minute until it moves itself: a page that did not leave gives its reload up soon after. */
async function untilItMoves(p: Page): Promise<void> {
  for (let i = 0; i < 24 * 60 && p.at.reloads === 0; i++) await p.pass(60_000)
  expect(p.at.reloads).toBe(1)
}
const noteOf = (p: Page): unknown => JSON.parse(p.session.held.get(SELF_MOVE_NOTE_KEY) ?? 'null')
const DAY = 24 * 60 * 60_000

describe('a hidden page moves itself to the build served', () => {
  it('ten minutes hidden, with nothing in the way: once, and what was on screen is written down first', async () => {
    const p = leaving()
    await p.pass(AWAY_MS - 1)
    expect(p.at.reloads, 'not a moment sooner').toBe(0)
    await p.pass(1)
    expect(p.at.reloads).toBe(1)
    expect(p.at.asked, 'the server is asked right then').toBe(1)
    expect(JSON.parse(p.session.held.get(SELF_MOVE_NOTE_KEY)!)).toEqual({ at: p.at.t, from: 'OLD', to: 'NEW', look: 'card 7' })
    expect(p.session.held.get(SELF_MOVE_LAST_KEY)).toBe(JSON.stringify({ from: 'OLD', to: 'NEW' }))
  })

  it('in view without the keyboard it never does: it may stand beside the window he works in, or under it', async () => {
    const p = page()
    p.at.focused = false
    const move = createSelfMove(p.deps)
    for (let i = 0; i < 46; i++) { move.behind('OLD'); await p.pass(30 * 60_000) }
    expect(p.at.reloads).toBe(0)
    expect(p.at.asked, 'it does not even ask').toBe(0)
    // The keyboard back is his hand on it: the hour begins then.
    p.at.focused = true
    p.input()
    await p.pass(IDLE_MS - 1)
    expect(p.at.reloads).toBe(0)
  })

  it('in view with the keyboard, an hour without an input: he is away, and it moves once', async () => {
    const p = page()
    createSelfMove(p.deps).behind('OLD')
    await p.pass(IDLE_MS - 1)
    expect(p.at.reloads, 'not a moment sooner').toBe(0)
    await p.pass(1)
    expect(p.at.reloads).toBe(1)
  })

  it('any input in view begins the hour again, and one while the server answers stops the move', async () => {
    const p = page()
    createSelfMove(p.deps).behind('OLD')
    for (let i = 0; i < 48; i++) { await p.pass(30 * 60_000); p.input() }
    expect(p.at.reloads).toBe(0)
    expect(p.at.asked).toBe(0)
    p.at.whileAsked = () => p.input()
    await p.pass(IDLE_MS + RETRY_MS)
    expect(p.at.asked).toBe(1)
    expect(p.at.reloads).toBe(0)
  })

  it('shown after ten minutes hidden, he is back: in view it is the hour that counts', async () => {
    const p = leaving((x) => { x.at.holds = 'words not sent or not saved' })
    await p.pass(AWAY_MS)
    p.show(false)
    p.at.holds = null
    await p.pass(IDLE_MS - 1)
    expect(p.at.reloads).toBe(0)
  })

  it('a page that runs the build served hears no input at all', () => {
    const p = page()
    const move = createSelfMove(p.deps)
    expect(p.activity.size).toBe(0)
    move.behind('OLD')
    move.behind('OLD')
    expect(p.activity.size).toBe(1)
    move.current()
    expect(p.activity.size).toBe(0)
    move.behind('OLD')
    move.stop()
    expect(p.activity.size).toBe(0)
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

  it('hidden all along, it moves to each of three builds served half an hour apart', async () => {
    let tab = load('BUILD0')
    tab.show(true)
    for (const build of ['BUILD1', 'BUILD2', 'BUILD3']) {
      await tab.pass(30 * 60_000)
      deploy(tab, build)
      await tab.pass(RETRY_MS)
      expect(tab.at.reloads, build).toBe(1)
      tab = load(build, tab)
    }
  })

  it('the page a move loaded waits its own ten minutes before the next', async () => {
    const second = await moved('NEW')
    deploy(second, 'NEWER')
    await second.pass(AWAY_MS - 1)
    expect(second.at.reloads).toBe(0)
    await second.pass(1)
    expect(second.at.reloads).toBe(1)
  })

  it('a reload that brought the same old build is not made again for the build it was for, only for another', async () => {
    const second = await moved('OLD')
    deploy(second, 'NEW')
    await second.pass(DAY)
    expect(second.at.reloads, 'no loop').toBe(0)
    expect(second.lines.map((l) => l.data?.why), 'said once').toEqual(['the last move to it changed nothing'])
    deploy(second, 'NEWER')
    await second.pass(RETRY_MS)
    expect(second.at.reloads).toBe(1)
    const third = load('OLD', second)
    deploy(third, 'NEWER')
    await third.pass(DAY)
    expect(third.at.reloads, 'nor for that one').toBe(0)
  })

  it('a build tried already is not asked about each minute: the server is left alone until another one is served', async () => {
    const second = await moved('OLD')
    deploy(second, 'NEW')
    await second.pass(DAY)
    expect(second.at.asked, 'once, to learn that it is that build still').toBe(1)
    expect(second.timers.size, 'and nothing is waited for').toBe(0)
    // The reader back and away again: one more look, after the ten minutes.
    second.show(false)
    second.show(true)
    await second.pass(DAY)
    expect(second.at.asked).toBe(2)
    expect(second.at.reloads).toBe(0)
    deploy(second, 'NEWER')
    await second.pass(0)
    expect(second.at.reloads).toBe(1)
  })

  it('a move that brought its build is no reason later: taken back to the old one, the tab moves to it again', async () => {
    const second = await moved('NEW')
    // The build is taken back, the reader reloads onto the old one, and then it is served again.
    const third = load('OLD', second)
    deploy(third, 'NEW')
    await third.pass(AWAY_MS)
    expect(third.at.reloads).toBe(1)
  })

  it('what an older build kept as its last move, a time, stops nothing', async () => {
    const p = leaving((x) => { x.session.held.set(SELF_MOVE_LAST_KEY, String(x.at.t)) })
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  // The one switch, in the server's answer right before the move: 'off', a word nobody knows, and no word (a server older than the switch).
  it.each<[string, unknown]>([['turned off', 'off'], ['a word that says neither', 'yes'], ['a word that is no text', { on: true }], ['a server that does not know the switch', undefined], ['an empty one', null]])('%s: no window moves, and the server is asked nothing more', async (_name, switched) => {
    const p = leaving((x) => { x.at.switched = switched })
    await p.pass(AWAY_MS + 3 * 60 * 60_000)
    expect(p.at.reloads).toBe(0)
    expect(p.at.asked, 'once each time it is hidden').toBe(1)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    expect(p.lines.filter((l) => l.line.includes('does not move to it yet')).map((l) => l.data?.why)).toEqual(['switched off'])
    // On again, with no reload: the next time he is away.
    p.at.switched = 'on'
    p.show(false)
    p.show(true)
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  // Under the switch: on an engine where a page was not seen to come back as it was, 'on' moves nothing.
  it('an engine the move was not walked on: no window moves with the switch on, the server is not asked, and it is said once each time it is hidden', async () => {
    const p = leaving((x) => { x.at.engine = false })
    await p.pass(AWAY_MS + 3 * 60 * 60_000)
    expect(p.lines.filter((l) => l.line.includes('does not move to it yet')).map((l) => l.data?.why)).toEqual([NOT_ON_ENGINE])
    expect(p.timers.size, 'no timer left that asks again').toBe(0)
    p.show(false)
    p.show(true)
    await p.pass(AWAY_MS + IDLE_MS)
    expect(p.at.reloads).toBe(0)
    expect(p.at.asked).toBe(0)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    expect(p.lines.filter((l) => l.line.includes('does not move to it yet')).map((l) => l.data?.why)).toEqual([NOT_ON_ENGINE, NOT_ON_ENGINE])
    expect(p.timers.size).toBe(0)
  })

  it('which engines those are: WebKit under any name, on a Mac, an iPhone or an iPad, and no Chromium or Firefox', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
    const moves: Array<[string, string, boolean]> = [
      ['Safari on a Mac', `${mac} Version/17.4 Safari/605.1.15`, false],
      ['the Mac app, a web view with no browser name', mac, false],
      ['Chrome on an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/123.0.0.0 Mobile/15E148 Safari/604.1', false],
      ['Chrome on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36', true],
      ['Edge', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 Edg/123.0.0.0', true],
      ['Firefox', 'Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0', true],
    ]
    for (const [name, ua, want] of moves) expect(movesItselfHere(ua), name).toBe(want)
  })

  it('turned off after a window was opened and before it moves, it stops every window there is', async () => {
    const open = [leaving(), leaving(), leaving()]
    for (const p of open) { await p.pass(AWAY_MS - 1); p.at.switched = 'off'; await p.pass(DAY) }
    expect(open.map((p) => p.at.reloads)).toEqual([0, 0, 0])
  })

  // Turning it on for everyone is a decision: it is made here too, in plain sight.
  it('nobody set it: the default holds, and the default is off', async () => {
    expect(SELF_MOVE_DEFAULT).toBe(false)
    const p = leaving((x) => { x.at.switched = 'unset' })
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(0)
    expect(switchSays('unset', true), 'the one word that leaves it to the default').toBe(true)
    for (const word of ['off', '', 'yes', null, undefined, {}]) expect(switchSays(word, true), String(word)).toBe(false)
    expect(switchSays('on', false)).toBe(true)
  })

  it('the report says what the server said last, and reads both marks of a failed check', () => {
    const p = page(), off = (engine = true) => selfMoveOff(p.deps.local, p.deps.session, 'NEW', engine)
    let told = 0
    const stop = onSelfMoveOff(() => { told++ })
    expect(off(), 'not asked yet').toBe('switched off')
    hearSwitch('on')
    expect(off()).toBeNull()
    expect(off(false), 'on, and an engine it does not move on').toBe(NOT_ON_ENGINE)
    hearSwitch('on')
    expect(told, 'told at a change alone').toBe(1)
    hearSwitch('off')
    expect(off()).toBe('switched off')
    expect(told).toBe(2)
    hearSwitch('on')
    // The browser's mark is another window's by now, of another build; this tab's own still holds it.
    p.local.held.set(SELF_MOVE_OFF_KEY, JSON.stringify({ why: 'chat', build: 'OTHER' }))
    p.session.held.set(SELF_MOVE_OFF_KEY, JSON.stringify({ why: 'thread card', build: 'NEW' }))
    expect(off()).toBe('thread card')
    stop()
    hearSwitch(undefined)
  })

  it('windows hidden for long do not all load at once: each waits its own part of a few minutes after it hears of the build', async () => {
    const at = async (chance: number) => {
      const p = page()
      p.at.chance = chance
      const move = createSelfMove(p.deps)
      p.show(true)
      await p.pass(AWAY_MS * 3)
      move.behind('OLD')
      const from = p.at.t
      await untilItMoves(p)
      return p.at.t - from
    }
    const [first, half, last] = [await at(0), await at(0.5), await at(0.999)]
    expect(first).toBeLessThanOrEqual(60_000)
    expect(half).toBeGreaterThanOrEqual(SPREAD_MS / 2)
    expect(last).toBeGreaterThan(half)
    expect(last).toBeLessThanOrEqual(SPREAD_MS)
    // The machine's clock set back an hour meanwhile makes it no longer.
    const back = page()
    back.at.chance = 0.999
    createSelfMove(back.deps).behind('OLD')
    back.at.t -= 60 * 60_000
    back.show(true)
    await back.pass(AWAY_MS)
    expect(back.at.reloads).toBe(1)
    // Hidden after it heard, its ten minutes are longer than that wait: nothing is added to them.
    const p = page()
    p.at.chance = 0.999
    createSelfMove(p.deps).behind('OLD')
    p.show(true)
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('turned off in this browser it never moves; the key removed, it does', async () => {
    const p = leaving((x) => { x.local.held.set(SELF_MOVE_OFF_KEY, JSON.stringify({ at: '2026-12-28T00:00:00.000Z', why: 'thread card', build: 'OLD' })) })
    expect(turnedOffHere(p.deps.local, 'OLD')).toBe('thread card')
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

  /** The machine sleeps for `ms`: no timer runs, and the one that was due runs as it wakes. */
  const sleeps = async (p: Page, ms: number) => {
    p.at.t += ms
    for (const [id, timer] of [...p.timers]) if (timer.due <= p.at.t) { p.timers.delete(id); timer.fn() }
    await p.settle()
  }

  it.each([['in view', false, IDLE_MS], ['hidden', true, AWAY_MS]] as const)('%s, used until the machine slept for a night: what was counted begins again as it wakes', async (_name, hidden, away) => {
    const p = page()
    createSelfMove(p.deps).behind('OLD')
    if (hidden) p.show(true)
    await p.pass(away / 2)
    await sleeps(p, 8 * 60 * 60_000)
    expect(p.at.reloads, 'the lid is just opening').toBe(0)
    await p.pass(away - 1)
    expect(p.at.reloads, 'he reads, and touches nothing').toBe(0)
    expect(p.at.asked).toBe(0)
    await p.pass(1)
    expect(p.at.reloads).toBe(1)
  })

  it('a sleep that ends before the hour does is no time away either', async () => {
    const p = page()
    createSelfMove(p.deps).behind('OLD')
    await p.pass(10 * 60_000)
    await sleeps(p, 45 * 60_000)
    await p.pass(IDLE_MS - 1)
    expect(p.at.reloads).toBe(0)
  })

  it('a timer a little late is no sleep', async () => {
    const p = leaving()
    await p.pass(AWAY_MS - 60_000)
    await sleeps(p, 60_000 + WOKE_MS)
    expect(p.at.reloads).toBe(1)
    // Nor is it added to the wait: a hidden tab's timers run up to a minute late, each of them.
    const slow = leaving()
    for (let t = 0; t < AWAY_MS; t += 59_000) await sleeps(slow, 59_000)
    expect(slow.at.reloads).toBe(1)
  })

  describe('he is back after the reload began, before the newer build has loaded', () => {
    it.each<[string, boolean, (p: Page) => void]>([['shown', true, (p) => p.show(false)], ['a key or the pointer, in view', false, (p) => p.input()]])('%s: it ends there, and nothing of it is left', async (_name, hidden, back) => {
      const p = page()
      createSelfMove(p.deps).behind('OLD')
      if (hidden) p.show(true)
      await p.pass(hidden ? AWAY_MS : IDLE_MS)
      expect(p.at.reloads).toBe(1)
      back(p)
      expect(p.at.stopped).toBe(1)
      expect([...p.session.held.keys()]).toEqual([])
      p.input()
      await p.pass(NEVER_LEFT_MS)
      expect(p.at.stopped, 'once').toBe(1)
      // It was no try of that build: away again, he gets it.
      p.show(true)
      await p.pass(AWAY_MS)
      expect(p.at.reloads).toBe(2)
    })

    it('the window losing the keyboard as the page goes is no sign of him', async () => {
      const p = page()
      createSelfMove(p.deps).behind('OLD')
      await p.pass(IDLE_MS)
      for (const cb of p.activity) cb(false)
      expect(p.at.stopped).toBe(0)
      expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(true)
    })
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
    expect(turnedOffHere(() => { throw new Error('storage is off') }, 'OLD'), 'a browser that cannot be turned off counts as off').toBe('storage')
  })

  it('what this window shows of the shared stores goes with it, and not kept it stays', async () => {
    const p = leaving()
    await p.pass(AWAY_MS)
    expect(p.session.held.get(OWN)).toBe('columns')
    const full = leaving((x) => { x.at.keepsNothing = true })
    await full.pass(AWAY_MS)
    expect(full.at.reloads).toBe(0)
    expect(full.session.held.size, 'and leaves nothing behind').toBe(0)
  })

  it('a reload that never happened leaves no note to be checked', async () => {
    const p = leaving()
    await p.pass(AWAY_MS)
    await p.pass(NEVER_LEFT_MS)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    expect(p.session.held.has(OWN)).toBe(false)
    // Nor when he came back before it was given up: what he scrolls from then on is his.
    const back = leaving()
    await back.pass(AWAY_MS)
    back.show(false)
    await back.pass(NEVER_LEFT_MS)
    expect(back.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
  })

  // A server slow to answer: forgotten but still on its way, the reload took the page from under a reader who was back by then.
  it('a reload with no answer yet is ended when it is given up, so none comes under a reader who is back later', async () => {
    const p = leaving()
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
    await p.pass(NEVER_LEFT_MS - 1)
    expect(p.at.stopped, 'it has its time first').toBe(0)
    await p.pass(5_001)
    expect(p.at.stopped).toBe(1)
    p.show(false)
    expect(p.at.stopped, 'nothing is left to end').toBe(1)
    expect(p.at.reloads).toBe(1)
  })

  it('a build served while a reload is still under way is moved to once that one is given up', async () => {
    const p = load('OLD')
    deploy(p, 'NEW')
    p.show(true)
    await p.pass(AWAY_MS)
    deploy(p, 'NEWER')
    await p.pass(NEVER_LEFT_MS)
    expect(p.at.reloads, 'one reload at a time').toBe(1)
    await p.pass(RETRY_MS)
    expect(p.at.reloads).toBe(2)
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
    expect(turnedOffHere(p.deps.local, 'NEW')).toBeNull()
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
    expect(turnedOffHere(p.deps.local, 'NEW')).toBe('thread card')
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
    await p.pass(DAY)
    expect(p.at.reloads).toBe(0)
  })

  it('this window stays off when another one failed later on another build, until he loads one himself', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(CHECK_MS)
    p.local.held.set(SELF_MOVE_OFF_KEY, JSON.stringify({ why: 'chat row', build: 'ANOTHER' }))
    const move = createSelfMove(p.deps)
    p.show(true)
    p.at.served = 'NEWER'
    move.behind('NEW')
    await p.pass(DAY)
    expect(p.at.reloads).toBe(0)
    // His own reload brought the newer one.
    move.stop()
    p.at.served = 'NEWEST'
    createSelfMove(p.deps).behind('NEWER')
    await p.pass(AWAY_MS)
    expect(p.at.reloads).toBe(1)
  })

  it('the line says how far it stands off and how long the page it loaded was hidden first', async () => {
    const p = page()
    p.at.hidden = true
    p.session.held.set(SELF_MOVE_NOTE_KEY, JSON.stringify({ at: p.at.t - 60_000, from: 'OLD', to: 'NEW', look: 'card 7' }))
    p.deps.page.moved = () => ({ part: 'chat row', lost: true, px: -17 })
    checkSelfMove(p.deps)
    await p.pass(3_000)
    p.show(false)
    await p.pass(CHECK_MS)
    expect(p.lines[0]!.data).toMatchObject({ moved: 'chat row', px: -17, hiddenAfterMs: 3_000 })
  })

  it('off for the build that did it alone: the next one, loaded at his press, moves itself again', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(CHECK_MS)
    expect(turnedOffHere(p.deps.local, 'NEW')).toBe('thread card')
    expect(turnedOffHere(p.deps.local, 'NEWER')).toBeNull()
    p.at.served = 'NEWEST'
    createSelfMove(p.deps).behind('NEWER')
    p.show(true)
    await p.pass(AWAY_MS)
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
    expect(turnedOffHere(p.deps.local, 'NEW')).toBeNull()
    await p.pass(CHECK_MS)
    expect(p.lines).toHaveLength(1)
  })

  it('still elsewhere when he takes it in hand a while later: that is what he saw, so it is off', async () => {
    const p = await arrived('the top of the list')
    p.show(false)
    await p.pass(SETTLE_MS)
    p.input()
    expect(turnedOffHere(p.deps.local, 'NEW')).toBe('thread card')
  })

  it('a copy of its tab, or his own reload, did not get what the window showed: the note is let go, and nothing is judged', async () => {
    const p = page()
    p.at.hidden = true
    p.at.came = false
    p.at.look = 'the top'
    p.session.held.set(SELF_MOVE_NOTE_KEY, JSON.stringify({ at: p.at.t, from: 'OLD', to: 'NEW', look: 'card 7' }))
    checkSelfMove(p.deps)
    expect(p.session.held.has(SELF_MOVE_NOTE_KEY)).toBe(false)
    p.show(false)
    await p.pass(CHECK_MS)
    expect(p.lines).toEqual([])
    expect(p.local.held.has(SELF_MOVE_OFF_KEY)).toBe(false)
  })

  it('a page no self-move loaded checks nothing', async () => {
    const p = page()
    checkSelfMove(p.deps)
    await p.pass(CHECK_MS)
    expect(p.lines).toEqual([])
    expect(p.timers.size + p.visibility.size + p.inputs.size).toBe(0)
  })
})

// Never looked at in between, the page a move loaded is drawn only in part: what is on it is no place of the reader's.
describe('moved again before anyone looked, it is judged by what the reader saw last', () => {
  /** OLD moved to NEW with 'card 7' on screen, and NEW to NEWER while its page stood at the top: the page of NEWER. */
  async function twice(look: string): Promise<Page> {
    const second = await moved('NEW')
    second.at.look = 'the top of the list'
    deploy(second, 'NEWER')
    await untilItMoves(second)
    const third = load('NEWER', second)
    third.at.look = look
    return third
  }

  it('the note keeps the first place and the build it was seen on, and names the build moved to last', async () => {
    const third = await twice('card 7')
    expect(noteOf(third)).toEqual({ at: page().at.t + AWAY_MS, from: 'OLD', to: 'NEWER', look: 'card 7' })
  })

  it('at the first place: everything stands, and the move stays on', async () => {
    const third = await twice('card 7')
    third.show(false)
    await third.pass(CHECK_MS)
    expect(third.lines).toHaveLength(1)
    expect(third.lines[0]).toMatchObject({ level: 'info', data: { from: 'OLD', to: 'NEWER' } })
    expect(third.lines[0]!.line).toContain('everything stands where it stood')
    expect(turnedOffHere(third.deps.local, 'NEWER')).toBeNull()
  })

  it('where the page in between stood: lost, and turned off for the build it runs', async () => {
    const third = await twice('the top of the list')
    third.show(false)
    await third.pass(CHECK_MS)
    expect(third.lines.map((l) => [l.level, l.data?.moved])).toEqual([['error', 'thread card']])
    expect(turnedOffHere(third.deps.local, 'NEWER')).toBe('thread card')
  })

  it('once it was checked, the next move writes down what is on screen then', async () => {
    const second = await moved('NEW')
    second.show(false)
    await second.pass(CHECK_MS)
    second.at.look = 'card 9'
    deploy(second, 'NEWER')
    second.show(true)
    await untilItMoves(second)
    expect(noteOf(second)).toEqual({ at: second.at.t, from: 'NEW', to: 'NEWER', look: 'card 9' })
  })

  it('a second move that does not happen leaves the first one to be checked', async () => {
    const first = { at: expect.any(Number), from: 'OLD', to: 'NEW', look: 'card 7' }
    const spent = await moved('NEW')
    spent.at.look = 'the top of the list'
    spent.at.budget = 'give-up'
    deploy(spent, 'NEWER')
    await spent.pass(DAY)
    expect(spent.at.reloads).toBe(0)
    expect(noteOf(spent), 'no reload left').toEqual(first)

    const stuck = await moved('NEW')
    stuck.at.look = 'the top of the list'
    deploy(stuck, 'NEWER')
    await untilItMoves(stuck)
    await stuck.pass(NEVER_LEFT_MS)
    expect(noteOf(stuck), 'the page never left').toEqual(first)
  })

  it('the first one checked while the second reload is under way: given up, it leaves nothing to check', async () => {
    const second = await moved('NEW')
    deploy(second, 'NEWER')
    await untilItMoves(second)
    second.show(false)
    await second.pass(SETTLE_MS)
    expect(second.lines.at(-1)!.line).toContain('everything stands where it stood')
    await second.pass(NEVER_LEFT_MS)
    expect(noteOf(second)).toBeNull()
  })
})
