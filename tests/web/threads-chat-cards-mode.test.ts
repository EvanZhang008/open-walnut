/**
 * "On, as cards" is a Threads mode of the + menu's Threads row (experiment threads_chat_cards;
 * web/src/components/sessions/session-threads-model.ts threadsModeChoice, chat-cards-mode.ts).
 * Since 2026-12-11 Threads On alone leaves the chat drawn as it is without Threads; only this
 * separate choice draws the parts of a reply that answer threads as cards. The task's stored Threads stay On; the cards
 * choice is a view kept per task, plain until picked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The real module with its one write stubbed: a mock that lists exports by hand breaks when the client
// gains one a module imported here calls at load (2026-12-12: useExperimental's resendAfterResetWhen).
vi.mock('@/api/client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/client')>()), apiPatch: vi.fn() }))
import { threadsModeChoice, threadsPickEffect, type ThreadsMode, type ThreadsPick } from '../../web/src/components/sessions/session-threads-model'
import { CHAT_CARDS_NAME, CHAT_CARDS_PAGE, chatCardsKept, chatCardsOn, type ChatCardsView } from '../../web/src/components/sessions/chat-cards-mode'
import { storedView, viewKey, writeView } from '../../web/src/utils/view-memory'

const MODES: readonly ThreadsMode[] = ['off', 'on', 'only']
const ids = (mode: ThreadsMode, cards: ChatCardsView | null) => threadsModeChoice(mode, () => {}, cards).options.map((o) => o.id)
const picked = (mode: ThreadsMode, cards: ChatCardsView | null) => threadsModeChoice(mode, () => {}, cards).options.filter((o) => o.picked).map((o) => o.id)

describe('the + menu\'s Threads row', () => {
  it('offers four with the experiment on ("On, as cards" between On and Threads only), three with it off', () => {
    for (const mode of MODES) {
      expect(ids(mode, null), mode).toEqual(['off', 'on', 'only'])
      expect(ids(mode, 'plain'), mode).toEqual(['off', 'on', 'cards', 'only'])
      expect(ids(mode, 'cards'), mode).toEqual(['off', 'on', 'cards', 'only'])
    }
    const choice = threadsModeChoice('on', () => {}, 'plain')
    const cards = choice.options.find((o) => o.id === 'cards')!
    expect(cards.label).toBe('On, as cards')
    expect(cards.hint).toBe('Chat and threads. A reply\'s part for a thread is drawn as that thread\'s card.')
    expect(choice.options.find((o) => o.id === 'on')!.hint).toBe('Chat and threads. The chat reads as before.')
  })

  it('reads Cards only while Threads are On and the task\'s choice is cards; exactly one option is picked', () => {
    const value = (mode: ThreadsMode, cards: ChatCardsView | null) => threadsModeChoice(mode, () => {}, cards).valueLabel
    expect([value('off', 'cards'), value('on', 'cards'), value('only', 'cards')]).toEqual(['Off', 'Cards', 'Only'])
    expect([value('off', 'plain'), value('on', 'plain'), value('only', 'plain')]).toEqual(['Off', 'On', 'Only'])
    expect([value('off', null), value('on', null), value('only', null)]).toEqual(['Off', 'On', 'Only'])
    expect(picked('on', 'cards')).toEqual(['cards'])
    expect(picked('on', 'plain')).toEqual(['on'])
    expect(picked('only', 'cards')).toEqual(['only'])
    expect(picked('off', 'cards')).toEqual(['off'])
    // The experiment off: a kept cards choice reads as plain On.
    expect(picked('on', null)).toEqual(['on'])
  })

  it('with Threads modes off holds only the chat\'s two readings, so the cards choice needs no other experiment', () => {
    const row = (cards: ChatCardsView) => threadsModeChoice('on', () => {}, cards, false)
    expect(row('plain').options.map((o) => o.id)).toEqual(['on', 'cards'])
    expect(row('plain').options.filter((o) => o.picked).map((o) => o.id)).toEqual(['on'])
    expect(row('cards').options.filter((o) => o.picked).map((o) => o.id)).toEqual(['cards'])
    expect([row('plain').valueLabel, row('cards').valueLabel]).toEqual(['On', 'Cards'])
    // Both picks leave the task's stored mode alone: only the chat's choice moves.
    expect([threadsPickEffect('on', 'on'), threadsPickEffect('on', 'cards')]).toEqual([{ save: null, cards: false }, { save: null, cards: true }])
  })

  it('hands the pick on by its id', () => {
    const got: ThreadsPick[] = []
    const choice = threadsModeChoice('on', (p) => got.push(p), 'plain')
    for (const o of choice.options) choice.onPick(o.id)
    expect(got).toEqual(['off', 'on', 'cards', 'only'])
  })
})

describe('what a pick does', () => {
  it('On sets plain, "On, as cards" sets cards and turns Threads on where they are not; Off and Threads only leave the choice', () => {
    const table = MODES.map((mode) => [mode, (['off', 'on', 'cards', 'only'] as const).map((pick) => threadsPickEffect(mode, pick))])
    expect(Object.fromEntries(table)).toEqual({
      off: [{ save: 'off', cards: undefined }, { save: 'on', cards: false }, { save: 'on', cards: true }, { save: 'only', cards: undefined }],
      // Already On: switching between On and "On, as cards" saves nothing on the task.
      on: [{ save: 'off', cards: undefined }, { save: null, cards: false }, { save: null, cards: true }, { save: 'only', cards: undefined }],
      only: [{ save: 'off', cards: undefined }, { save: 'on', cards: false }, { save: 'on', cards: true }, { save: 'only', cards: undefined }],
    })
  })
})

describe('whether a chat draws cards', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = new Map()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    }
  })
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage })

  const key = viewKey(CHAT_CARDS_PAGE, CHAT_CARDS_NAME)
  const isView = (v: unknown): v is ChatCardsView => v === 'cards' || v === 'plain'
  const viewOf = (task: string): ChatCardsView => storedView(store.get(key) ?? null, task, isView) ?? 'plain'

  it('is plain by default, and cards only for the task whose choice is cards', () => {
    expect(chatCardsOn(true, 'task-roses', viewOf('task-roses'))).toBe(false)
    writeView(key, 'task-roses', 'cards')
    expect(chatCardsOn(true, 'task-roses', viewOf('task-roses'))).toBe(true)
    expect(chatCardsOn(true, 'task-tulips', viewOf('task-tulips'))).toBe(false)
    // No thread host (the task keeps no Threads), or the experiment off: never.
    expect(chatCardsOn(true, null, viewOf('task-roses'))).toBe(false)
    expect(chatCardsOn(false, 'task-roses', viewOf('task-roses'))).toBe(false)
    // On again: the task's entry is taken out, which reads plain.
    writeView(key, 'task-roses', chatCardsKept(false))
    expect(chatCardsOn(true, 'task-roses', viewOf('task-roses'))).toBe(false)
  })

  it('keeps nothing for plain: On takes the task\'s entry out, so defaults never push real choices out of the list', () => {
    expect(chatCardsKept(true)).toBe('cards')
    expect(chatCardsKept(false)).toBeUndefined()
    writeView(key, 'task-roses', chatCardsKept(true))
    writeView(key, 'task-tulips', chatCardsKept(true))
    writeView(key, 'task-roses', chatCardsKept(false))
    const kept = JSON.parse(store.get(key) ?? '[]') as unknown
    expect(JSON.stringify(kept)).not.toContain('task-roses')
    expect(JSON.stringify(kept)).not.toContain('plain')
    expect(viewOf('task-roses')).toBe('plain')
    expect(viewOf('task-tulips')).toBe('cards')
  })

  it('ignores the old choice kept for every chat (Cards by default then)', () => {
    store.set(viewKey('session', 'chat.threadCards'), '"cards"')
    expect(key).not.toBe(viewKey('session', 'chat.threadCards'))
    expect(chatCardsOn(true, 'task-roses', viewOf('task-roses'))).toBe(false)
  })
})
