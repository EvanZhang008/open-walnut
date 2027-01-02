/**
 * The Card view opens at the card he was on. When that card is not in its list, it says whether the card is over
 * (utils/found-gone.ts), for the check after a load of the page's own: over is no fault of the load, and a card that
 * still needs him and is only left out of this list is (components/org/OneCardView.tsx).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { flags, api, at, rig, atRest, mountPane } from './helpers/threads-pane-rig'

const { OneCardView } = await import('../../web/src/components/org/OneCardView')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { isGone, foundThere } = await import('../../web/src/utils/found-gone')

// What the Card view asks of a page beside the list's own rig.
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>, w = window as unknown as Record<string, unknown>
  for (const k of ['HTMLTextAreaElement', 'HTMLInputElement', 'HTMLButtonElement']) g[k] ??= w[k]
})

const asking = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-garden${n}`, title: `Which mulch for bed ${n}?`, titled: true, state: 'needs', createdAt: at(300 - n), updatedAt: at(100 - n), needsAt: at(100 - n),
  tasks: [`task-bed-${n}`], reply: `Bed ${n} can have straw or bark.`, replyIs: 'reply', replyAt: at(100 - n), ask: `Which mulch for bed ${n}?`, options: [{ id: 'o-1', label: 'Straw' }, { id: 'o-2', label: 'Bark' }],
  messages: [{ id: `tm-garden${n}`, at: at(200 - n), text: `Mulch bed ${n}.`, via: 'chat', answer: { text: `Straw or bark for bed ${n}?`, at: at(100 - n) } }],
  ...over,
} as unknown as OrgThread)

const shown = (): string | null => rig.host.querySelector('[data-thing]')?.getAttribute('data-thing') ?? null
/** The Card view as a page opens it: what its list holds, and every thread as the server has it. */
async function open(listed: OrgThread[], served: OrgThread[] = listed): Promise<string | null> {
  const state = rig.state!
  await act(async () => { rig.root!.render(null) })
  await act(async () => {
    rig.root!.render(createElement(MemoryRouter, null, createElement(OneCardView as never, {
      way: 'request', wayKey: null, threads: listed, every: served, served, opened: false, root: { current: rig.host }, owner: rig.owner, shared: new Set<string>(), state,
      onFollowUp: async () => true, tasks: [], now: Date.now(), whole: () => null, toCard: () => {}, toList: () => {},
      guard: { skipped: [], from: null, anew: false, shows: () => {}, retry: () => {} },
    } as never)))
  })
  await atRest()
  return shown()
}

describe('the card he was on is not in the Card view\'s list as it opens', () => {
  const one = asking(1), two = asking(2)
  let card: string | null = null
  /** He was on the first card when the page went. */
  async function wasOnFirst(): Promise<void> {
    for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true
    api.list = [one, two]
    await mountPane()
    card = await open([one])
    expect(card, 'the first card is on show').toBeTruthy()
    expect(isGone(card!)).toBe(false)
  }
  afterEach(() => { if (card) foundThere(card) })

  it.each<[string, OrgThread[]]>([
    ['its thread is no more', [two]],
    ['its thread is closed', [asking(1, { closed: true } as Partial<OrgThread>), two]],
    ['he answered it and read what came', [asking(1, { state: 'answered', ask: undefined, options: undefined, needsAt: undefined, messages: one.messages.map((m) => ({ ...m, readAt: at(50) })) as never }), two]],
    ['he put its thread off for a day', [asking(1, { snoozed: { until: new Date(Date.now() + 86_400_000).toISOString(), at: at(1), by: 'human' } }), two]],
  ])('%s: the card is over', async (_, served) => {
    await wasOnFirst()
    expect(await open([two], served)).not.toBe(card)
    expect(isGone(card!)).toBe(true)
  })

  it('the server says it needs him still and only this list leaves it out: the card is not over', async () => {
    await wasOnFirst()
    expect(await open([two], [one, two])).not.toBe(card)
    expect(isGone(card!)).toBe(false)
  })
})
