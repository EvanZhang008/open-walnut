/**
 * The steps of session-panel-draws.test.ts in random order (2026-12-17, the user's rule: after a
 * feature, test what it does the way it is used, at random and repeated).
 *
 * Real panels under the app's providers (helpers/panel-rig.ts): two to four chats on Home and the
 * Org page's node. Each seed walks a few dozen steps drawn at random (helpers/panel-actions.ts):
 * the rail's Org entry and Home, an Org channel picked, the URL's search changed, the same
 * address asked for again, a toast, a confirm dialog, a panel's Files chip, its expand key, the full screen
 * backdrop, full screen yielded, a column opened and closed, typing, sending, a task link, a
 * task pinned from elsewhere, another task renamed, another session's status.
 *
 * What holds after every step:
 *  1. A panel the step is not about ran neither its body nor its chat history's, and nothing
 *     under it drew beyond what the step says (panel-actions.ts `judge`).
 *  2. A panel the step is about ran its bodies a bounded number of times.
 *  3. The page shows what was asked for: the page on show, the panels mounted, and in every
 *     composer the text typed there and not sent (a column closed and opened again keeps it).
 *  4. Drawing every component again with no memo holding one back (the page with none of the
 *     savings) changes nothing on the page: a body spared a draw would have drawn the same.
 *
 * The clock's date stands still, so a "5 min ago" never moves between two looks at the page.
 * PANEL_DRAWS_SEEDS and PANEL_DRAWS_STEPS run other walks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/node_modules/react/index.js', async (orig) => (await import('./helpers/draw-cause')).wrapReact(await orig<Record<string, unknown>>()))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, resetNet } from './helpers/panel-net'
import type { PanelRig } from './helpers/panel-rig'
import { drawsLine, judge, newWorld, panelKey, shownPanels, STEPS, type Step, type World } from './helpers/panel-actions'

const HOME = ['sess-garden-a', 'sess-garden-b', 'sess-garden-c', 'sess-garden-d']
const ORG = ['sess-garden-n1', 'sess-garden-n2', 'sess-garden-n3']
const BEDS = ['tomato', 'bean', 'kale', 'pea', 'leek', 'onion', 'chard']
const WORDS = ['Two litres a day', 'Mulch the row', 'Check for slugs', 'Tie the canes', 'Thin the seedlings', 'Water at dusk']

const SEEDS = (process.env.PANEL_DRAWS_SEEDS ?? '11,23,47').split(',').map(Number)
const STEPS_PER_SEED = Number(process.env.PANEL_DRAWS_STEPS ?? 40)

let rig: PanelRig
let world: World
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

// The clock's date stands still from before the app loads (its minute clock takes its first
// reading as it loads): a new minute draws the parts of every panel that show a time (the cron
// card), in whichever step it happens to fall.
vi.useFakeTimers({ toFake: ['Date'] })
// The document next (React reads it as it loads), then the app's modules, here where the file is
// collected: no hook limit applies to their first import.
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
const leaveFullscreen: (reason: string) => void = (await loadPanelModules()).yieldFullscreen

beforeAll(async () => {
  resetNet()
  ;[...HOME, ...ORG].forEach((sid, i) => addSession(sid, BEDS[i]!))
  rig = await mountPanelRig({ columns: HOME.slice(0, 2) })
  world = newWorld(HOME, ORG, HOME.slice(0, 2))
}, 600_000)

afterAll(async () => {
  await rig?.unmount()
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
    [2, () => STEPS.searchOnly(rig, world)],
    [2, () => STEPS.sameRoute(rig, world)],
    [2, () => STEPS.toast(rig, world)],
    [1, () => STEPS.clearToasts(rig, world)],
    [1, () => STEPS.confirmAsk(rig, world)],
    [3, () => (shown ? STEPS.filesChip(rig, world, shown) : null)],
    [3, () => (shown ? STEPS.expand(rig, world, shown) : null)],
    [3, () => STEPS.backdrop(rig)],
    [1, () => STEPS.yieldFullscreen(rig, leaveFullscreen)],
    [2, () => STEPS.openColumn(rig, world)],
    [2, () => STEPS.closeColumn(rig, world)],
    [4, () => (shown ? STEPS.type(rig, world, shown, `${pick(WORDS)} (${++world.seq})`) : null)],
    [2, () => (shown ? STEPS.send(rig, world, shown) : null)],
    [1, () => STEPS.elsewhereStatus(rig)],
    [1, () => STEPS.taskElsewhere(rig, world)],
    [1, () => STEPS.pinElsewhere(rig, world)],
    [2, () => (any ? STEPS.pinFlip(rig, world, any) : null)],
    [1, () => (shown ? STEPS.taskLink(rig, world, shown) : null)],
  ]
  const total = kinds.reduce((n, [w]) => n + w, 0)
  let at = next() * total
  for (const [w, make] of kinds) { at -= w; if (at < 0) return make() }
  return null
}

/** The page against what was asked for (3). */
function pageAsAsked(): string[] {
  const out: string[] = []
  const away = rig.host.querySelector('.main-page-wrapper')?.getAttribute('aria-hidden') === 'true'
  if (away !== (world.page === 'org')) out.push(`Home is ${away ? 'away' : 'on show'} while the page asked for is ${world.page}`)
  const want = [...world.columns.map((s) => panelKey('home', s)), ...(world.page === 'org' && world.node ? [panelKey('org', world.node)] : [])].sort()
  const have = rig.panels().sort()
  if (JSON.stringify(want) !== JSON.stringify(have)) out.push(`the panels mounted are ${JSON.stringify(have)}, asked for ${JSON.stringify(want)}`)
  for (const key of have) {
    const typed = world.drafts.get(key.slice(key.indexOf(':') + 1)) ?? ''
    const box = rig.panel(key)?.querySelector('textarea.chat-input-textarea') as HTMLTextAreaElement | null
    if (box && box.value !== typed) out.push(`${key}: the composer holds "${box.value}", typed and not sent: "${typed}"`)
  }
  return out
}

/** Where two texts first differ, with what stands around it. */
function firstDifference(a: string, b: string): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return `at ${i}: «${a.slice(Math.max(0, i - 120), i + 160)}» became «${b.slice(Math.max(0, i - 120), i + 160)}»`
}

describe('random walks over a page of chat panels', () => {
  for (const seed of SEEDS) it(`seed ${seed}: ${STEPS_PER_SEED} steps, each leaving every other panel undrawn and the page as asked`, async () => {
    const next = random(seed)
    const broken: string[] = []
    let done = 0
    for (let tries = 0; done < STEPS_PER_SEED && tries < STEPS_PER_SEED * 20; tries++) {
      const step = draw(next)
      if (!step) continue
      done++
      rig.take()
      try {
        await step.run()
      } catch (e) {
        broken.push(`${step.name}: threw ${(e as Error).message}`)
      }
      const draws = rig.take()
      log.push(`seed ${seed} #${done} ${drawsLine(step, draws, rig)}`)
      const said = [...judge(step, draws, rig), ...pageAsAsked()]
      // (4) With no memo holding a draw back the page reads the same. A page still moving by
      // itself (a read landing late) is looked at once it stands.
      let before = document.body.innerHTML
      await rig.rest()
      if (document.body.innerHTML !== before) { await rig.rest(); before = document.body.innerHTML }
      await rig.redrawAll()
      const after = document.body.innerHTML
      if (after !== before) said.push(`${step.name}: drawn again with no memo, the page changed ${firstDifference(before, after)}`)
      for (const line of said) { broken.push(`seed ${seed} #${done} ${line}`); log.push(`  BROKEN ${line}`) }
    }
    expect(done, 'steps walked').toBe(STEPS_PER_SEED)
    expect(broken).toEqual([])
  }, 900_000)
})
