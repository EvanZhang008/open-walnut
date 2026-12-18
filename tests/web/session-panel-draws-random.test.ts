/**
 * The steps of session-panel-draws.test.ts in random order (2026-12-17, the user's rule: after a
 * feature, test what it does the way it is used, at random and repeated).
 *
 * Real panels under the app's providers (helpers/panel-rig.ts): two to four chats on Home and the
 * Org page's node, which may be a chat that is also a column of Home (two panels of one session).
 * Each seed mounts a page of its own, with sessions of its own, and walks a few dozen steps drawn
 * at random (helpers/panel-actions.ts): the rail's Org entry and Home, an Org channel picked, the
 * browser's Back and Forward, the URL's search changed, the same address asked for again, a toast,
 * a confirm dialog asked and cancelled or left up, a panel's Files chip, its expand key, the full
 * screen backdrop, full screen yielded, a column opened, any column closed (with whatever it has
 * open), typing, sending, a task link, a task pinned from elsewhere, another task renamed, another
 * session's status, the task every chat names in a message renamed, the tab in the background
 * and back, a word of the window's own (the network, the keyboard, a resize), the window as
 * narrow as a phone.
 *
 * What holds after every step:
 *  1. A panel the step is not about ran neither its body nor its chat history's, and no component
 *     under it ran but those the step names (panel-actions.ts `judge`). What draws after the step
 *     came to rest is read against it too, before the next step begins: no draw goes unread.
 *  2. A panel the step is about ran its bodies no more often than measured, and a small margin.
 *  3. The page shows what was asked for: the address, the page on show, the panels mounted, in
 *     every composer the text typed there and not sent (a column closed and opened again keeps
 *     it), and no full screen backdrop without a panel that is full screen.
 * And every few steps, after a long rest:
 *  4. Drawing every component again with no memo holding one back (the page with none of the
 *     savings) changes nothing on the page: a body spared a draw would have drawn the same.
 *
 * The clock's date stands still, so a "5 min ago" never moves between two looks at the page.
 * PANEL_DRAWS_SEEDS and PANEL_DRAWS_STEPS run other walks; a seed run alone walks the steps it
 * walks among the others.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/node_modules/react/index.js', async (orig) => (await import('./helpers/draw-cause')).wrapReact(await orig<Record<string, unknown>>()))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom, setMedia } from './helpers/panel-dom'
import { addSession, net, resetNet } from './helpers/panel-net'
import { takeDrawers, takePasses, traceDrawers } from './helpers/draw-cause'
import type { PanelRig } from './helpers/panel-rig'
import { addressOf, drawsLine, judge, newWorld, panelKey, shownPanels, STEPS, type Step, type World } from './helpers/panel-actions'

const BEDS = ['tomato', 'bean', 'kale', 'pea', 'leek', 'onion', 'chard', 'squash']
const WORDS = ['Two litres a day', 'Mulch the row', 'Check for slugs', 'Tie the canes', 'Thin the seedlings', 'Water at dusk']

const SEEDS = (process.env.PANEL_DRAWS_SEEDS ?? '11,23,47').split(',').map(Number)
const STEPS_PER_SEED = Number(process.env.PANEL_DRAWS_STEPS ?? 40)
/** Every memo is taken away and the page compared (4) after this many steps, and after the last. */
const REDRAW_EVERY = 5
/** A seed's limit: 40 steps take 45 to 52 s on a host at twice its cores in load (2026-12-18). */
const SEED_TEST_MS = Math.max(300_000, STEPS_PER_SEED * 7_500)

let rig: PanelRig
let world: World
/** Home's chats and the Org page's nodes of the seed that walks now: the last node is also Home's first chat. */
let HOME: string[] = []
let ORG: string[] = []
const log: string[] = []

/** A seeded generator (mulberry32): the same seed walks the same steps. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// The clock's date stands still from before the app's modules load (its minute clock takes its
// first reading as it loads): a new minute draws the parts of every panel that show a time (the
// cron card), in whichever step it happens to fall.
vi.useFakeTimers({ toFake: ['Date'] })
// The document, then the app's modules, here where the file is collected: no hook limit applies
// to their first import. (React itself is loaded before both, by the imports above.)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
const leaveFullscreen: (reason: string) => void = (await loadPanelModules()).yieldFullscreen
const { PHONE_LAYOUT_QUERY } = await import('../../web/src/hooks/usePhoneLayout')
const { resetFullscreenOwner } = await import('../../web/src/hooks/fullscreen-owner')

/**
 * A page of its own for a seed: sessions and tasks no other seed has (what the app keeps by a
 * session's id, a draft, a kept view, starts empty), the stores a page writes cleared, the window
 * wide. So a seed walks the same steps alone as among the others.
 */
async function freshPage(seed: number): Promise<void> {
  resetNet()
  localStorage.clear()
  sessionStorage.clear()
  resetFullscreenOwner()
  setMedia(PHONE_LAYOUT_QUERY, false)
  HOME = ['a', 'b', 'c', 'd'].map((x) => `sess-garden-${x}-${seed}`)
  ORG = [...['n1', 'n2', 'n3'].map((x) => `sess-garden-${x}-${seed}`), HOME[0]!]
  // And one shown in no panel: the task every chat names in its last answer.
  const shed = `sess-garden-shed-${seed}`
  ;[...HOME, ...ORG.slice(0, 3), shed].forEach((sid, i) => addSession(sid, BEDS[i % BEDS.length]!, SEEDS.indexOf(seed) * 16))
  net.linked = shed
  traceDrawers(true)
  rig = await mountPanelRig({ columns: HOME.slice(0, 2) })
  world = newWorld(HOME, ORG, HOME.slice(0, 2))
  // The note of who draws is alive: each panel's body drew for its own session's record as it arrived.
  const mounted = takeDrawers()
  for (const key of rig.panels()) expect(Object.keys(mounted[key] ?? {}), `${key}: the components that drew while it read its chat`).toContain('SessionPanelBody')
}

afterAll(() => {
  vi.useRealTimers()
  console.log(`\n=====PANEL-DRAWS-RANDOM=====\n${log.join('\n')}\n=====END=====`)
})

/** One step drawn at random, or null when the kind drawn does not apply to the page as it is. */
function draw(next: () => number): Step | null {
  const pick = <T,>(of: readonly T[]): T | undefined => of[Math.floor(next() * of.length)]
  const shown = pick(shownPanels(world))
  const any = pick(rig.panels())
  const kinds: Array<[number, () => Step | null]> = [
    [2, () => STEPS.openOrg(rig, world)],
    [2, () => STEPS.goHome(rig, world)],
    [3, () => STEPS.pickNode(rig, world, pick(ORG)!)],
    [3, () => STEPS.back(rig, world)],
    [2, () => STEPS.forward(rig, world)],
    [2, () => STEPS.searchOnly(rig, world)],
    [2, () => STEPS.sameRoute(rig, world)],
    [1, () => STEPS.plainRoute(rig, world)],
    [2, () => STEPS.toast(rig, world)],
    [1, () => STEPS.clearToasts(rig, world)],
    [1, () => STEPS.confirmAsk(rig, world)],
    [1, () => STEPS.confirmOpen(rig, world)],
    [2, () => STEPS.confirmCancel(rig)],
    [3, () => (shown ? STEPS.filesChip(rig, world, shown) : null)],
    [3, () => (shown ? STEPS.expand(rig, world, shown) : null)],
    [3, () => STEPS.backdrop(rig)],
    [1, () => STEPS.yieldFullscreen(rig, leaveFullscreen)],
    [2, () => STEPS.openColumn(rig, world, pick(HOME.filter((s) => !world.columns.includes(s))))],
    [2, () => STEPS.closeColumn(rig, world, pick(world.columns))],
    [4, () => (shown ? STEPS.type(rig, world, shown, `${pick(WORDS)} (${++world.seq})`) : null)],
    [2, () => (shown ? STEPS.send(rig, world, shown) : null)],
    [1, () => STEPS.elsewhereStatus(rig)],
    [1, () => STEPS.taskElsewhere(rig, world)],
    [1, () => STEPS.linkedTaskRenamed(rig, world)],
    [1, () => STEPS.pinElsewhere(rig, world)],
    [2, () => (any ? STEPS.pinFlip(rig, world, any) : null)],
    [1, () => (shown ? STEPS.taskLink(rig, world, shown) : null)],
    [1, () => STEPS.tabAway(rig)],
    [2, () => STEPS.windowWord(rig, pick(['online', 'offline', 'focus', 'blur', 'resize', 'storage'] as const)!)],
    [1, () => STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY)],
  ]
  const total = kinds.reduce((n, [w]) => n + w, 0)
  let at = next() * total
  for (const [w, make] of kinds) { at -= w; if (at < 0) return make() }
  return null
}

/** The page against what was asked for (3). */
function pageAsAsked(): string[] {
  const out: string[] = []
  if (rig.address() !== addressOf(world)) out.push(`the address is ${rig.address()}, the one walked to is ${addressOf(world)}`)
  const away = rig.host.querySelector('.main-page-wrapper')?.getAttribute('aria-hidden') === 'true'
  if (away !== (world.page === 'org')) out.push(`Home is ${away ? 'away' : 'on show'} while the page asked for is ${world.page}`)
  const want = [...world.columns.map((s) => panelKey('home', s)), ...(world.page === 'org' && world.node ? [panelKey('org', world.node)] : [])].sort()
  const have = rig.panels().sort()
  if (JSON.stringify(want) !== JSON.stringify(have)) out.push(`the panels mounted are ${JSON.stringify(have)}, asked for ${JSON.stringify(want)}`)
  for (const key of have) {
    const sid = key.slice(key.indexOf(':') + 1)
    // A session with a panel on Home and one on the Org page: the box typed in last is the one
    // read. The other follows it through the draft sync the app starts as it boots
    // (utils/drafts.ts initDraftSync), which this page has not.
    const typedIn = world.typedIn.get(sid)
    if (typedIn && typedIn !== key) continue
    const typed = world.drafts.get(sid) ?? ''
    const box = rig.panel(key)?.querySelector('textarea.chat-input-textarea') as HTMLTextAreaElement | null
    if (box && box.value !== typed) out.push(`${key}: the composer holds "${box.value}", typed and not sent: "${typed}"`)
  }
  const sheets = have.filter((k) => rig.panel(k)?.classList.contains('open-walnut-fullscreen'))
  if (!sheets.length && document.body.querySelector('.open-walnut-fullscreen-backdrop')) out.push('a full screen backdrop is up and no panel is full screen')
  if (sheets.length > 1) out.push(`${sheets.length} panels are full screen at once: ${sheets.join(', ')}`)
  return out
}

/** Where two texts first differ, with what stands around it. */
function firstDifference(a: string, b: string): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return `at ${i}: [${a.slice(Math.max(0, i - 120), i + 160)}] became [${b.slice(Math.max(0, i - 120), i + 160)}]`
}

describe('random walks over a page of chat panels', () => {
  for (const seed of SEEDS) it(`seed ${seed}: ${STEPS_PER_SEED} steps, each leaving every other panel undrawn and the page as asked`, async () => {
    await freshPage(seed)
    const next = random(seed)
    const broken: string[] = []
    const fault = (at: number, lines: string[]) => { for (const line of lines) { broken.push(`seed ${seed} #${at} ${line}`); log.push(`  BROKEN ${line}`) } }
    let done = 0
    let last: Step | null = null
    /** What drew since the last step came to rest: read against that step (1). */
    const late = (): string[] => {
      const draws = rig.take()
      const ran = takeDrawers()
      return last ? judge(last, draws, rig, ran, 'after') : []
    }
    try {
      for (let tries = 0; done < STEPS_PER_SEED && tries < STEPS_PER_SEED * 20; tries++) {
        const step = draw(next)
        if (!step) continue
        fault(done, late())
        done++
        try {
          await step.run()
        } catch (e) {
          fault(done, [`${step.name}: threw ${(e as Error).message}`])
        }
        const draws = rig.take()
        const ran = takeDrawers()
        last = step
        log.push(`seed ${seed} #${done} ${drawsLine(step, draws, rig)}`)
        const passes = takePasses()
        for (const key of rig.panels()) {
          const names = Object.entries(ran[key] ?? {}).sort()
          if (!step.own.includes(key) && names.length) log.push(`  ran under ${key}: ${names.map(([k, n]) => `${k} ${n}`).join(', ')}`)
          const passed = Object.entries(passes[key] ?? {}).sort()
          if (!step.own.includes(key) && passed.length) log.push(`  React passed through ${key} with no component to run: ${passed.map(([k, n]) => `${k} ${n}`).join(', ')}`)
        }
        fault(done, [...judge(step, draws, rig, ran), ...pageAsAsked()])
        if (done % REDRAW_EVERY !== 0 && done !== STEPS_PER_SEED) continue
        // (4) With no memo holding a draw back the page reads the same. After a long rest, so
        // the page stands and whatever the step set off late is read against it first.
        await rig.longRest()
        fault(done, late())
        const before = document.body.innerHTML
        await rig.redrawAll()
        takeDrawers()
        const after = document.body.innerHTML
        if (after !== before) fault(done, [`${step.name}: drawn again with no memo, the page changed ${firstDifference(before, after)}`])
      }
    } finally {
      traceDrawers(false)
      await rig.unmount()
    }
    expect(done, 'steps walked').toBe(STEPS_PER_SEED)
    expect(broken).toEqual([])
  }, SEED_TEST_MS)
})
