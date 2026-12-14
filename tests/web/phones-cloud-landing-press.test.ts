/**
 * A tab pressed on Settings > Phones & Cloud opens that tab, whatever the landing does meanwhile
 * (web/src/components/settings/sections/PhonesCloudLanding.tsx). The entry opens "the tab in use"
 * once the device list answers, by moving the address from an effect; the move renders in a
 * transition, so for a moment the address names the landed tab while the entry's own bar is still
 * on screen. When that pane lands during a press, it draws its bar lower, the release comes up off
 * the tab, and the landing's tab stays open (2026-12-14, browser-access-tunnel.spec.ts: Tunnel
 * pressed, All devices open, on random tests). Two ways in, both guarded here:
 *  - the move had already started when the press went down (the entry takes it back);
 *  - the move's effect, scheduled by the render that brought the answer, ran only as the press
 *    went down (React runs pending effects before the press's own update), with that render's
 *    stale "no press" (the entry reads the press as it is when the move runs).
 *
 * Every order of the answer, the press, the release, the pending renders and the pending effects
 * is played on a model of the page driven by the decisions the component makes (`landingMayMove`,
 * `landingTakeBackAtPress`); in each one the pressed tab is what opens.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { landingMayMove, landingTakeBackAtPress } from '../../web/src/components/settings/sections/cloud/ways-model'

const ENTRY = 'devices'
const LANDED = '#devices-phones'
const PICKED = '#devices-browser'

/** answer: the list answers; down/up: a press on PICKED's tab; render: the pending navigation lands; effects: React runs pending effects. */
type Step = 'answer' | 'down' | 'up' | 'render' | 'effects'

interface Rules {
  /** The entry's effect: may it move now? `pressedInRender` is the press as the effect's render saw it. */
  mayMove: (hash: string, pressingNow: boolean, pressedInRender: boolean) => boolean
  takeBack: (hash: string, movedTo: string | null, paneId: string) => string | null
}

const FIXED: Rules = {
  mayMove: (hash, now, inRender) => !inRender && landingMayMove(hash, ENTRY, now),
  takeBack: landingTakeBackAtPress,
}

interface Page {
  /** What the router was last told (window.location.hash). */
  address: string
  /** The pane on screen: the address as of the last render that landed. */
  screen: string
  landing: string | null
  movedTo: string | null
  /** The press: down on PICKED's tab of the bar on screen then. */
  press: { screen: string } | null
  /** Effects scheduled by renders and not run yet, each with the press as its render saw it. */
  effects: boolean[]
}

function runEffects(p: Page, rules: Rules): void {
  const pending = p.effects
  p.effects = []
  for (const pressedInRender of pending) {
    // The entry's effect runs only while the entry is mounted.
    if (p.screen !== `#${ENTRY}` || !p.landing) continue
    if (rules.mayMove(p.address, p.press !== null, pressedInRender)) {
      p.movedTo = p.landing.slice(1)
      p.address = p.landing
    }
  }
}

function play(steps: readonly Step[], rules: Rules): Page {
  const p: Page = { address: `#${ENTRY}`, screen: `#${ENTRY}`, landing: null, movedTo: null, press: null, effects: [] }
  for (const step of steps) {
    if (step === 'answer') {
      p.landing = LANDED
      p.effects.push(p.press !== null)
    } else if (step === 'down') {
      // The entry's pointerdown handler first, then React's update for the press: pending effects
      // run before it renders, then the press's own render schedules the effect again.
      if (p.screen === `#${ENTRY}`) {
        const back = rules.takeBack(p.address, p.movedTo, ENTRY)
        p.movedTo = null
        if (back) p.address = back
      }
      p.press = { screen: p.screen }
      runEffects(p, rules)
      p.effects.push(true)
    } else if (step === 'up') {
      // The release clicks the tab only on the bar it went down on: a pane swapped under the
      // press draws its bar elsewhere, and nothing opens. Then the press ends (a timer).
      if (p.press && p.press.screen === p.screen) p.address = PICKED
      p.press = null
      p.effects.push(false)
    } else if (step === 'render') {
      p.screen = p.address
    } else {
      runEffects(p, rules)
    }
  }
  // Settle: pending effects run and pending renders land.
  for (let i = 0; i < 6; i++) {
    runEffects(p, rules)
    p.screen = p.address
  }
  return p
}

/** answer, down and up in every order (down before up), with any of render and effects, in either order, before each and at the end. */
function everyOrder(): Step[][] {
  const orders: Step[][] = [['answer', 'down', 'up'], ['down', 'answer', 'up'], ['down', 'up', 'answer']]
  const gaps: Step[][] = [[], ['render'], ['effects'], ['render', 'effects'], ['effects', 'render']]
  const out: Step[][] = []
  for (const order of orders) {
    const walk = (i: number, acc: Step[]) => {
      if (i > order.length) { out.push(acc); return }
      for (const g of gaps) walk(i + 1, i < order.length ? [...acc, ...g, order[i]!] : [...acc, ...g])
    }
    walk(0, [])
  }
  return out
}

describe('a tab pressed on Phones & Cloud wins over the landing', () => {
  it('in every order of the answer, the press, the renders and the effects', () => {
    const orders = everyOrder()
    expect(orders.length).toBe(3 * 5 ** 4)
    const lost = orders.filter((steps) => play(steps, FIXED).address !== PICKED)
    expect(lost.map((s) => s.join(' > '))).toEqual([])
  })

  it('the model sees both losses the old entry had', () => {
    // The move started before the press, and its pane landed during it.
    const started: Step[] = ['answer', 'effects', 'down', 'render', 'up']
    // The move's effect ran only as the press went down, with its render's "no press".
    const late: Step[] = ['answer', 'down', 'render', 'up']
    const noTakeBack: Rules = { ...FIXED, takeBack: () => null }
    const pressFromRender: Rules = { ...FIXED, mayMove: (hash, _now, inRender) => !inRender && landingMayMove(hash, ENTRY, false) }
    expect(play(started, noTakeBack).address).toBe(LANDED)
    expect(play(late, pressFromRender).address).toBe(LANDED)
    expect(play(started, FIXED).address).toBe(PICKED)
    expect(play(late, FIXED).address).toBe(PICKED)
  })

  it('with no press the landing still opens the tab in use', () => {
    expect(play(['answer'], FIXED)).toMatchObject({ address: LANDED, screen: LANDED })
    expect(play(['render', 'answer', 'effects', 'render'], FIXED).address).toBe(LANDED)
  })

  it('moves only with no press down and the address on Phones & Cloud', () => {
    expect(landingMayMove('#devices', 'devices', false)).toBe(true)
    expect(landingMayMove('', 'devices', false)).toBe(true)
    expect(landingMayMove('#devices', 'devices', true)).toBe(false)
    expect(landingMayMove('#devices-browser', 'devices', false)).toBe(false)
  })

  it('takes back only its own move, and only while the address still names it', () => {
    expect(landingTakeBackAtPress('#devices-phones', 'devices-phones', 'devices')).toBe('#devices')
    expect(landingTakeBackAtPress('#cloud', 'cloud', 'devices')).toBe('#devices')
    // No move yet, or the person already picked another tab: leave the address alone.
    expect(landingTakeBackAtPress('#devices', null, 'devices')).toBeNull()
    expect(landingTakeBackAtPress('#devices-browser', 'devices-phones', 'devices')).toBeNull()
  })

  it('the entry is wired to these decisions', () => {
    // The model above plays the decisions; this holds the component to making them: its effect
    // asks with the live press and records the tab it moved to, its press is live from pointerdown,
    // and its bar's pointerdown asks whether to take that move back.
    const src = readFileSync(new URL('../../web/src/components/settings/sections/PhonesCloudLanding.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/landingMayMove\(window\.location\.hash, PHONES_CLOUD_PANE, pressing\.current\)\) \{\s*movedTo\.current = view\.landing;/)
    expect(src).toMatch(/live\.current = true;\s*setDown\(true\);/)
    expect(src).toMatch(/landingTakeBackAtPress\(window\.location\.hash, movedTo\.current, PHONES_CLOUD_PANE\)/)
    expect(src).toMatch(/onPointerDownCapture=\{onPointerDownCapture\}/)
  })
})
