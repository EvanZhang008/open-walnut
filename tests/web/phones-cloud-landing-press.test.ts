/**
 * A tab pressed on Settings > Phones & Cloud opens that tab, whatever the landing does meanwhile
 * (web/src/components/settings/sections/PhonesCloudLanding.tsx). The entry opens "the tab in use"
 * once the device list answers, by moving the address from an effect; the router draws the move in
 * a transition, so for a moment the address names the landed tab while the entry's own bar is still
 * on screen. When the landed pane comes in during a press, its bar sits lower, the release comes up
 * off the tab, and the landing's tab stays open (2026-12-14, browser-access-tunnel.spec.ts: Tunnel
 * pressed, All devices open, on random tests). Three ways in, all guarded here:
 *  - the move had already started when the press went down (the entry takes it back);
 *  - the move's effect, scheduled by the render that brought the answer, ran only as the press
 *    went down (React runs pending effects before the press's own update), with that render's
 *    stale "no press" (the entry reads the press as it is when the move runs);
 *  - Settings drew its pane from a copy of the router's hash set in an effect, one render behind
 *    the router: a press in that render took the move back, the copy's pending effect then drew
 *    the landed pane under the press anyway, and the entry came back new, its press forgotten,
 *    and moved again (Settings now reads the router's hash as it renders, settingsHashShown).
 *
 * Every order of the answer, the press, the release, the router's renders and the pending effects
 * is played on a model of the page driven by the decisions the components make (`landingMayMove`,
 * `landingTakeBackAtPress`, `settingsHashShown`); in each one the pressed tab is what opens.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { landingMayMove, landingTakeBackAtPress } from '../../web/src/components/settings/sections/cloud/ways-model'
import { settingsHashShown } from '../../web/src/components/settings/settings-routing'

const ENTRY = '#devices'
const LANDED = '#devices-phones'
const PICKED = '#devices-browser'

/** answer: the list answers; down/up: a press on PICKED's tab; render: the router draws its pending navigation; effects: React runs pending effects. */
type Step = 'answer' | 'down' | 'up' | 'render' | 'effects'

interface Rules {
  /** The entry's effect: may it move now? `pressedInRender` is the press as the effect's render saw it. */
  mayMove: (hash: string, pressingNow: boolean, pressedInRender: boolean) => boolean
  takeBack: (hash: string, movedTo: string | null, paneId: string) => string | null
  /** Settings' pane in the router's render: the router's hash, or null when a copy set by an effect follows it later. */
  paneInRender: (routed: string) => string | null
}

const FIXED: Rules = {
  mayMove: (hash, now, inRender) => !inRender && landingMayMove(hash, ENTRY.slice(1), now),
  takeBack: landingTakeBackAtPress,
  // Settings' rule with no native hashchange: the pane is the router's hash in the router's own
  // render. The wiring check below holds SettingsPage to drawing from it.
  paneInRender: (routed) => settingsHashShown({ hash: routed }, null),
}

type Effect = { kind: 'landing'; mount: number; pressedInRender: boolean } | { kind: 'follow'; hash: string }

interface Page {
  /** What the router was last told (window.location.hash). */
  address: string
  /** What the router last drew. */
  routed: string
  /** The pane on screen, and which mount of it (a pane that comes back is a new one). */
  screen: string
  mount: number
  landing: string | null
  /** The entry's own memory, gone when it unmounts: the tab it moved to, and its live press. */
  movedTo: string | null
  pressing: boolean
  /** The press: down on PICKED's tab of the bar on screen then. */
  press: { mount: number } | null
  effects: Effect[]
}

function show(p: Page, hash: string): void {
  if (hash === p.screen) return
  p.screen = hash
  p.mount++
  if (hash === ENTRY) {
    // The entry mounts afresh, and its effect runs once it is on screen.
    p.movedTo = null
    p.pressing = false
    p.effects.push({ kind: 'landing', mount: p.mount, pressedInRender: false })
  }
}

function runEffects(p: Page, rules: Rules): void {
  while (p.effects.length) {
    const e = p.effects.shift()!
    if (e.kind === 'follow') { show(p, e.hash); continue }
    // The entry's effect runs only while that mount of it is on screen.
    if (p.screen !== ENTRY || e.mount !== p.mount || !p.landing) continue
    if (rules.mayMove(p.address, p.pressing, e.pressedInRender)) {
      p.movedTo = p.landing.slice(1)
      p.address = p.landing
    }
  }
}

function render(p: Page, rules: Rules): void {
  if (p.routed === p.address) return
  p.routed = p.address
  const pane = rules.paneInRender(p.routed)
  if (pane !== null) show(p, pane)
  else p.effects.push({ kind: 'follow', hash: p.routed })
}

function play(steps: readonly Step[], rules: Rules): Page {
  const p: Page = { address: ENTRY, routed: ENTRY, screen: ENTRY, mount: 0, landing: null, movedTo: null, pressing: false, press: null, effects: [] }
  for (const step of steps) {
    if (step === 'answer') {
      p.landing = LANDED
      p.effects.push({ kind: 'landing', mount: p.mount, pressedInRender: p.press !== null })
    } else if (step === 'down') {
      // The entry's pointerdown handler first, then React's update for the press: pending effects
      // run before it renders, then the press's own render schedules the entry's effect again.
      const onEntry = p.screen === ENTRY
      if (onEntry) {
        const back = rules.takeBack(p.address, p.movedTo, ENTRY.slice(1))
        p.movedTo = null
        if (back) p.address = back
        p.pressing = true
      }
      p.press = { mount: p.mount }
      runEffects(p, rules)
      if (onEntry) p.effects.push({ kind: 'landing', mount: p.mount, pressedInRender: true })
    } else if (step === 'up') {
      // The release clicks the tab only if the bar it went down on is still there: a pane drawn
      // anew under the press (another pane, or the same one back) clicks nothing. Then the press ends.
      if (p.press && p.press.mount === p.mount) p.address = PICKED
      p.press = null
      p.pressing = false
      if (p.screen === ENTRY) p.effects.push({ kind: 'landing', mount: p.mount, pressedInRender: false })
    } else if (step === 'render') {
      render(p, rules)
    } else {
      runEffects(p, rules)
    }
  }
  // Settle: pending effects run and pending renders land.
  for (let i = 0; i < 8; i++) {
    runEffects(p, rules)
    render(p, rules)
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

/** web/src, every .ts and .tsx file. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
}

describe('a tab pressed on Phones & Cloud wins over the landing', () => {
  it('in every order of the answer, the press, the renders and the effects', () => {
    const orders = everyOrder()
    expect(orders.length).toBe(3 * 5 ** 4)
    const lost = orders.filter((steps) => play(steps, FIXED).address !== PICKED)
    expect(lost.map((s) => s.join(' > '))).toEqual([])
  })

  it('the model sees every loss the old page had', () => {
    // The move started before the press, and its pane came in during it.
    const started: Step[] = ['answer', 'effects', 'down', 'render', 'up']
    const noTakeBack: Rules = { ...FIXED, takeBack: () => null }
    expect(play(started, noTakeBack).address).toBe(LANDED)
    expect(play(started, FIXED).address).toBe(PICKED)
    // The move's effect ran only as the press went down, with its render's "no press".
    const late: Step[] = ['answer', 'down', 'render', 'up']
    const pressFromRender: Rules = { ...FIXED, mayMove: (hash, _now, inRender) => !inRender && landingMayMove(hash, ENTRY.slice(1), false) }
    expect(play(late, pressFromRender).address).toBe(LANDED)
    expect(play(late, FIXED).address).toBe(PICKED)
    // The router drew the move, Settings' pane was one effect behind it, and the press came then.
    const lagged: Step[] = ['answer', 'effects', 'render', 'down', 'up']
    const paneByEffect: Rules = { ...FIXED, paneInRender: () => null }
    expect(play(lagged, paneByEffect).address).toBe(LANDED)
    expect(play(lagged, FIXED).address).toBe(PICKED)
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

  it("Settings shows the router's hash, and a native hashchange only until the router moves", () => {
    expect(settingsHashShown({ hash: '#devices-phones' }, null)).toBe('#devices-phones')
    // A `#x` link: shown at once, over the router's location as it was then.
    const before = { hash: '#general', key: 'default' }
    expect(settingsHashShown(before, { hash: '#x', over: before })).toBe('#x')
    // The router moved since (it heard the link, or navigated elsewhere), even to an entry with
    // the same key: the router's hash.
    expect(settingsHashShown({ hash: '#x', key: 'default' }, { hash: '#x', over: before })).toBe('#x')
    expect(settingsHashShown({ hash: '#general', key: 'default' }, { hash: '#x', over: before })).toBe('#general')
  })

  it('the pages are wired to these decisions', () => {
    // The model above plays the decisions; this holds the components to making them: the entry's
    // effect asks with the live press and records the tab it moved to, its press is live from
    // pointerdown, its bar's pointerdown asks whether to take that move back, and Settings draws
    // its pane from the router's hash in the render that moves the router.
    const src = readFileSync(new URL('../../web/src/components/settings/sections/PhonesCloudLanding.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/landingMayMove\(window\.location\.hash, PHONES_CLOUD_PANE, pressing\.current\)\) \{\s*movedTo\.current = view\.landing;/)
    expect(src).toMatch(/live\.current = true;\s*setDown\(true\);/)
    expect(src).toMatch(/landingTakeBackAtPress\(window\.location\.hash, movedTo\.current, PHONES_CLOUD_PANE\)/)
    expect(src).toMatch(/onPointerDownCapture=\{onPointerDownCapture\}/)
    const settings = readFileSync(new URL('../../web/src/pages/SettingsPage.tsx', import.meta.url), 'utf8')
    expect(settings).toMatch(/const hash = settingsHashShown\(location, native\)/)
  })

  it("no page keeps a copy of the router's location set from an effect", () => {
    // The class: state an effect copies from useLocation() is one render behind the router, and a
    // page drawn from it shows one place while the address names another (the third way in above).
    // A tripwire on the shape such a copy takes (an effect whose body sets state from a location's
    // field), not a proof that no copy exists in another shape.
    const root = new URL('../../web/src', import.meta.url).pathname
    const copy = /use(Layout)?Effect\(\s*\(\)\s*=>\s*\{?\s*set[A-Z]\w*\(\s*\w*[lL]ocation\.(hash|pathname|search|key|state)\b/
    const hits = sourceFiles(root).filter((f) => copy.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length + 1))
    expect(hits).toEqual([])
  })
})
