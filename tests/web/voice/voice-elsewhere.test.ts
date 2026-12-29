/**
 * The card that says voice is on, wherever its composer's voice keys are not what the person sees
 * (2026-12-27): voice conversation keeps listening and sending after the person leaves its
 * session's page, or covers or hides its composer, and nothing else on the screen showed it.
 *
 *  - the store (web/src/voice/voice-elsewhere.ts): a card only while the conversation is away (its
 *    page is away, or its keys are not seen there: tests/web/voice/voice-keys-seen.test.ts has the
 *    hit test that says so); a page that shows again is not trusted on what was seen before it left;
 *    turned off from the card it stays, greyed, until he clears it or the composer's voice control
 *    is in front again; voice that ends any other way takes its card with it;
 *  - the word (VoiceConversationBar.tsx voiceStatusWord): the card says the word the composer's keys
 *    show, in every state the keys have;
 *  - what a panel tells (web/src/hooks/useVoiceElsewhere.ts): its conversation as it stands, and
 *    nothing for a redraw that changes none of it; voice ends with its experiment;
 *  - the card (web/src/components/sessions/VoiceElsewhereCard.tsx): its words, its two keys, no
 *    close key while voice is on, and what each key does.
 * Invented garden data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'
import { renderToStaticMarkup } from '../../../web/node_modules/react-dom/server.node.js'
import type { VoiceConversation } from '../../../web/src/hooks/useVoiceConversation'
import type { VoiceElsewhereAbout } from '../../../web/src/hooks/useVoiceElsewhere'
import type { VoicePhase, VoiceState } from '../../../web/src/voice/conversation-machine'
import type { VoiceElsewhereFace } from '../../../web/src/voice/voice-elsewhere'

const { openSessionOnHome, navigate, yieldFullscreen, closeModalOverlays, lookout, where } = vi.hoisted(() => ({
  openSessionOnHome: vi.fn(), navigate: vi.fn(), yieldFullscreen: vi.fn(),
  /** The dialogs and viewers close at once here; what it was asked to keep open is its second argument. */
  closeModalOverlays: vi.fn((after: () => void, _keep?: unknown) => { after() }),
  /** Where the card is drawn: the phone's layout, or over a dialog's mask (the stack's own look, corner-stack.tsx). */
  where: { phone: false, overMask: false },
  /** The panels' watchers of their voice keys, as this file fakes them: something lies over every composer, and each one looks again. */
  lookout: { covered: false, byNotice: false, forgets: 0, looks: [] as Array<() => void>, lookAll() { for (const look of lookout.looks) look() } },
}))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/open-session', () => ({ openSessionOnHome }))
vi.mock('@/hooks/useStableNavigate', () => ({ useStableNavigate: () => navigate }))
vi.mock('@/hooks/useFullscreen', () => ({ yieldFullscreen }))
vi.mock('@/hooks/useModalOverlay', () => ({ closeModalOverlays }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => where.phone }))
// The hit test and its timing are tests/web/voice/voice-keys-seen.test.ts's. Here a panel's keys are
// seen when its composer draws them and nothing is said to cover them, and a look is made at once.
vi.mock('@/voice/voice-keys-seen', () => ({
  watchVoiceKeys: (report: (seen: boolean, underNotice: boolean) => void) => {
    const w = { el: null as HTMLElement | null, armed: false }
    const look = () => { if (w.armed) report(!!w.el && !lookout.covered, lookout.covered && lookout.byNotice) }
    lookout.looks.push(look)
    return {
      ref(el: HTMLElement | null) { w.el = el; look() },
      arm(on: boolean) { w.armed = on; look() },
      forget() { if (!w.armed) return; lookout.forgets++; report(false, false); look() },
      focusClose() { w.el?.querySelector<HTMLElement>('[data-testid="voice-close"]')?.focus() },
    }
  },
}))
// The stack places its slots by the window's layout, and linkedom lays nothing out: a slot here is its cards.
vi.mock('@/components/common/corner-stack', async () => {
  const react = await import('../../../web/node_modules/react/index.js')
  return {
    CORNER_ORDER: { voice: 29 },
    CornerSlot: ({ children }: { children: unknown }) => react.createElement('div', { className: 'corner-slot-voice' }, children),
    useCornerState: () => ({ overMask: where.overMask }),
  }
})

const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
const doc = dom.document as unknown as Document
// linkedom keeps no focus: the element focused last is the active one.
let focused: unknown = null
Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused })
;(dom.window.HTMLElement.prototype as unknown as { focus: () => void }).focus = function focus(this: unknown) { focused = this }

// Loaded while the file is collected, where no hook limit applies (before-all-cold-import-ratchet.test.ts).
const { voiceElsewhere, voiceCardTask, voiceCardTitle, voiceCardWhere } = await import('../../../web/src/voice/voice-elsewhere')
const { useVoiceElsewhere, useVoiceEndsWithExperiment } = await import('../../../web/src/hooks/useVoiceElsewhere')
const { VoiceKeys, voiceStatusWord } = await import('../../../web/src/components/sessions/VoiceConversationBar')
const { VoiceElsewhereCards, goBackToSession } = await import('../../../web/src/components/sessions/VoiceElsewhereCard')

/** A page's shown signal, as App.tsx owns Home's (RouteShownContext.ts useRouteShownSignal). */
function page(shown: boolean) {
  const watchers = new Set<(shown: boolean) => void>()
  const signal = {
    shown,
    watch(fn: (shown: boolean) => void) { watchers.add(fn); return () => { watchers.delete(fn) } },
    set(next: boolean) {
      if (signal.shown === next) return
      signal.shown = next
      for (const fn of [...watchers]) fn(next)
    },
    watched: () => watchers.size,
  }
  return signal
}

const face = (over: Partial<VoiceElsewhereFace> = {}): VoiceElsewhereFace => ({
  sessionId: 'sess-herbs', taskId: 'task-herbs', title: 'Plan the herb border', word: 'Listening',
  paused: false, micOn: true, inColumn: true, stop: () => {}, ...over,
})

/** A conversation of the store whose keys are in front (`seen`) or not, on `signal`'s page. */
function opened(signal: ReturnType<typeof page> | null, seen: boolean, over: Partial<VoiceElsewhereFace> = {}): number {
  const id = voiceElsewhere.newId()
  // As a panel does: whether its keys are seen first, then its conversation.
  voiceElsewhere.keys(id, seen)
  voiceElsewhere.open(id, face(over), signal)
  return id
}

beforeEach(() => {
  voiceElsewhere.reset()
  openSessionOnHome.mockClear()
  navigate.mockClear()
  yieldFullscreen.mockClear()
  closeModalOverlays.mockClear()
  Object.assign(lookout, { covered: false, byNotice: false, forgets: 0, looks: [] })
  Object.assign(where, { phone: false, overMask: false })
  focused = null
})

describe('which conversations have a card', () => {
  it('none while the conversation\'s page is shown with its keys in front; one while the page is away; none again once it is back', () => {
    const home = page(true)
    const heard = vi.fn()
    voiceElsewhere.subscribe(heard)
    const id = opened(home, true)
    expect(voiceElsewhere.cards()).toEqual([])
    expect(heard).not.toHaveBeenCalled()
    home.set(false)
    expect(voiceElsewhere.cards()).toEqual([{ id, sessionId: 'sess-herbs', taskId: 'task-herbs', title: 'Plan the herb border', word: 'Listening', unsent: 0, state: 'on', micOn: true, back: 'column' }])
    expect(heard).toHaveBeenCalledTimes(1)
    home.set(true)
    expect(voiceElsewhere.cards()).toEqual([])
    // Voice is as it was: back away, its card is back too.
    home.set(false)
    expect(voiceElsewhere.cards()).toHaveLength(1)
  })

  it('its page in front and its keys out of sight is away too: a card until they are seen again', () => {
    const home = page(true)
    const id = opened(home, true)
    // The chat was hidden beside a file view, another session went full screen over it, ...
    voiceElsewhere.keys(id, false)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, state: 'on' }])
    voiceElsewhere.keys(id, true)
    expect(voiceElsewhere.cards()).toEqual([])
    // A panel that never said its keys are seen (its composer draws none) is away from the start.
    const unseen = voiceElsewhere.newId()
    voiceElsewhere.open(unseen, face({ sessionId: 'sess-beans' }), home)
    expect(voiceElsewhere.cards()).toMatchObject([{ id: unseen }])
  })

  it('its page shown again: the panel is asked to forget what it saw before the store decides, so a stale "seen" removes no card', () => {
    const home = page(true)
    const id = voiceElsewhere.newId()
    // As the panel's watcher does: forgotten, the keys are not seen until a look says so.
    const forget = vi.fn(() => voiceElsewhere.keys(id, false))
    voiceElsewhere.keys(id, true)
    voiceElsewhere.open(id, face({ forget }), home)
    home.set(false)
    expect(forget, 'a page that hides is away at once, with nothing to ask').not.toHaveBeenCalled()
    expect(voiceElsewhere.cards()).toHaveLength(1)
    // Browser Back, a swipe: Home is in front again with no press, under a sheet that was away at the last look.
    home.set(true)
    expect(forget).toHaveBeenCalledTimes(1)
    expect(voiceElsewhere.cards(), 'the last look was from before the page left').toHaveLength(1)
    // The look that follows finds the keys in front: the card leaves.
    voiceElsewhere.keys(id, true)
    expect(voiceElsewhere.cards()).toEqual([])
    // The same for a card greyed by its own key: it is not dropped on a stale look either.
    home.set(false)
    voiceElsewhere.turnOff(id)
    voiceElsewhere.closed(id)
    home.set(true)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, state: 'off' }])
    voiceElsewhere.keys(id, true)
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('a panel outside Home has no page to be away from: only its keys out of sight give it a card, with no page to go to', () => {
    const id = opened(null, true, { inColumn: false })
    expect(voiceElsewhere.cards()).toEqual([])
    voiceElsewhere.keys(id, false)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, back: 'here' }])
  })

  it('paused is still open: the card stays and says so, with the microphone off', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.open(id, face({ paused: true, micOn: false, word: 'Paused' }), home)
    const [card] = voiceElsewhere.cards()
    expect(card.state).toBe('paused')
    expect(voiceCardTitle(card)).toBe('Voice is paused')
    expect(voiceCardWhere(card)).toBe('Microphone off \u00b7 Plan the herb border')
  })

  it('each open conversation that is away has its own card', () => {
    const home = page(false)
    voiceElsewhere.open(voiceElsewhere.newId(), face(), home)
    voiceElsewhere.open(voiceElsewhere.newId(), face({ sessionId: 'sess-beans', taskId: 'task-beans', title: 'Sow the beans' }), home)
    expect(voiceElsewhere.cards().map((c) => c.sessionId)).toEqual(['sess-herbs', 'sess-beans'])
  })

  it('telling the same again draws nothing: the same cards, and nobody is called', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    const cards = voiceElsewhere.cards()
    const heard = vi.fn()
    voiceElsewhere.subscribe(heard)
    voiceElsewhere.open(id, face(), home)
    expect(voiceElsewhere.cards()).toBe(cards)
    expect(heard).not.toHaveBeenCalled()
    voiceElsewhere.open(id, face({ word: 'Sending' }), home)
    expect(voiceElsewhere.cards()[0].word).toBe('Sending')
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('voice that ends any other way while away takes its card with it', () => {
    const home = page(false)
    const closedOne = voiceElsewhere.newId()
    voiceElsewhere.open(closedOne, face(), home)
    // The session ended it, or an error closed it.
    voiceElsewhere.closed(closedOne)
    expect(voiceElsewhere.cards()).toEqual([])
    const goneOne = voiceElsewhere.newId()
    voiceElsewhere.open(goneOne, face(), home)
    // Its panel left the page (the column was closed).
    voiceElsewhere.gone(goneOne)
    expect(voiceElsewhere.cards()).toEqual([])
    expect(home.watched(), 'nothing left watching the page').toBe(0)
  })

  it('a conversation the store lets go of tells its panel, which stops watching its keys', () => {
    const home = page(false)
    const released = vi.fn()
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face({ released }), home)
    // Greyed by its own key: still a card, still watched (it leaves when the keys are in front).
    voiceElsewhere.turnOff(id)
    voiceElsewhere.closed(id)
    expect(released).not.toHaveBeenCalled()
    voiceElsewhere.dismiss(id)
    expect(released).toHaveBeenCalledTimes(1)
  })
})

describe('turned off from the card', () => {
  it('is the composer\'s own close key, once; the card stays where it stands, greyed', () => {
    const home = page(false)
    const stop = vi.fn()
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face({ stop }), home)
    // The close the key sets off reaches the store while the card is greyed already.
    stop.mockImplementation(() => voiceElsewhere.closed(id))
    voiceElsewhere.turnOff(id)
    expect(stop).toHaveBeenCalledTimes(1)
    const [card] = voiceElsewhere.cards()
    expect(card).toMatchObject({ id, state: 'off', micOn: false, title: 'Plan the herb border' })
    expect(voiceCardTitle(card)).toBe('Voice is off')
    expect(voiceCardWhere(card)).toBe('Microphone off \u00b7 Plan the herb border')
    // A second press, or the panel saying once more that voice is closed, changes nothing.
    voiceElsewhere.turnOff(id)
    voiceElsewhere.closed(id)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(voiceElsewhere.cards()).toEqual([card])
  })

  it('the greyed card goes when he clears it', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.turnOff(id)
    voiceElsewhere.dismiss(id)
    expect(voiceElsewhere.cards()).toEqual([])
    expect(home.watched()).toBe(0)
  })

  it('the greyed card goes when the composer\'s voice control is in front of him again, and does not come back', () => {
    const home = page(false)
    const id = opened(home, true)
    voiceElsewhere.turnOff(id)
    home.set(true)
    expect(voiceElsewhere.cards()).toEqual([])
    home.set(false)
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('the greyed card stays on the session\'s page while its voice control is still out of sight', () => {
    const home = page(true)
    const id = opened(home, false)
    voiceElsewhere.turnOff(id)
    voiceElsewhere.closed(id)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, state: 'off' }])
    voiceElsewhere.keys(id, true)
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('a card whose voice is on cannot be cleared: it has no close key, and the store takes none', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.dismiss(id)
    expect(voiceElsewhere.cards()).toHaveLength(1)
    voiceElsewhere.open(id, face({ paused: true, micOn: false }), home)
    voiceElsewhere.dismiss(id)
    expect(voiceElsewhere.cards()).toHaveLength(1)
  })

  it('the greyed card outlives its panel, and is still gone once he is back on that page', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face({ inColumn: false }), home)
    voiceElsewhere.turnOff(id)
    voiceElsewhere.gone(id)
    expect(voiceElsewhere.cards()).toHaveLength(1)
    home.set(true)
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('voice opened again in that panel is a live card again', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.turnOff(id)
    voiceElsewhere.closed(id)
    voiceElsewhere.open(id, face(), home)
    expect(voiceElsewhere.cards()[0].state).toBe('on')
  })

  it('a panel that still says voice is open right after the press (a draw from before it) does not undo the card', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.turnOff(id)
    // The phase had just changed: that draw's effect runs after the press and still reads voice open.
    voiceElsewhere.open(id, face({ word: 'Sending' }), home)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, state: 'off', micOn: false }])
    // Then the panel says it is closed: the card is still the greyed one.
    voiceElsewhere.closed(id)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, state: 'off' }])
  })
})

describe('where Back to session goes', () => {
  it('a column of Home\'s strip is opened as one; a panel elsewhere on Home is shown by Home alone', () => {
    const home = page(false)
    const column = voiceElsewhere.newId()
    voiceElsewhere.open(column, face({ inColumn: true }), home)
    const slot = voiceElsewhere.newId()
    voiceElsewhere.open(slot, face({ sessionId: 'sess-ask', inColumn: false }), home)
    expect(voiceElsewhere.cards().map((c) => c.back)).toEqual(['column', 'home'])
    // A second column of a session that already stands in the chat slot would draw it twice, with voice off in it.
    goBackToSession(voiceElsewhere.cards()[1], navigate)
    expect(navigate).toHaveBeenCalledWith('/')
    expect(openSessionOnHome).not.toHaveBeenCalled()
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(openSessionOnHome).toHaveBeenCalledWith('sess-herbs', navigate)
  })

  it('the panel does its own part first, each way: its chat shown again, what is full screen over it giving way', () => {
    const order: string[] = []
    openSessionOnHome.mockImplementation(() => { order.push('column') })
    navigate.mockImplementation(() => { order.push('home') })
    const bring = vi.fn(() => { order.push('bring') })
    const column = opened(page(false), true, { bring })
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(order).toEqual(['bring', 'column'])
    voiceElsewhere.gone(column)
    const slot = opened(page(false), true, { bring, inColumn: false })
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(order).toEqual(['bring', 'column', 'bring', 'home'])
    voiceElsewhere.gone(slot)
    // Its page is in front already (another session is full screen over it): no page to go to, and leaving would end its voice.
    const here = opened(null, false, { bring, inColumn: false })
    expect(voiceElsewhere.cards()[0].back).toBe('here')
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(order).toEqual(['bring', 'column', 'bring', 'home', 'bring'])
    voiceElsewhere.gone(here)
    // A greyed card whose panel left has nobody to ask: the session's column alone.
    const left = opened(page(false), true, { bring })
    voiceElsewhere.turnOff(left)
    voiceElsewhere.gone(left)
    expect(voiceElsewhere.cards()).toMatchObject([{ id: left, state: 'off', back: 'column' }])
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(order).toEqual(['bring', 'column', 'bring', 'home', 'bring', 'column'])
    openSessionOnHome.mockReset()
    navigate.mockReset()
  })

  it('what covers the window closes first, but the dialog that holds the session\'s own panel', () => {
    // 2026-12-28: the card stands over a dialog and a viewer now, so the key is pressed with one
    // open, and the session opened under it.
    const order: string[] = []
    const own = { panel: 'of the session' } as unknown as Element
    closeModalOverlays.mockImplementationOnce((after: () => void) => { order.push('covers closed'); after() })
    openSessionOnHome.mockImplementationOnce(() => { order.push('column') })
    const id = opened(page(false), true, { bring: () => { order.push('bring') }, panel: () => own })
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(order).toEqual(['covers closed', 'bring', 'column'])
    expect(closeModalOverlays.mock.calls[0]![1]).toBe(own)
    // A greyed card whose panel left has no panel to keep.
    voiceElsewhere.turnOff(id)
    voiceElsewhere.gone(id)
    goBackToSession(voiceElsewhere.cards()[0], navigate)
    expect(closeModalOverlays.mock.calls[1]![1]).toBeNull()
  })

  it('nowhere while its page is in front and only a notice of the corner lies over its keys', () => {
    const home = page(true)
    const id = opened(home, true)
    expect(voiceElsewhere.cards()).toEqual([])
    // A card that waits for an answer over the keys: the session is where the person is.
    voiceElsewhere.keys(id, false, true)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, back: 'none' }])
    // A dialog over that notice: the way back closes it.
    voiceElsewhere.keys(id, false, false)
    expect(voiceElsewhere.cards()).toMatchObject([{ id, back: 'column' }])
    voiceElsewhere.keys(id, false, true)
    expect(voiceElsewhere.cards()[0].back).toBe('none')
    // Its page away: there is somewhere to go back to, whatever lay over the keys.
    home.set(false)
    expect(voiceElsewhere.cards()[0].back).toBe('column')
    home.set(true)
    voiceElsewhere.keys(id, false, true)
    expect(voiceElsewhere.cards()[0].back).toBe('none')
    voiceElsewhere.keys(id, true)
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('a greyed card whose panel left opens the session\'s column', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face({ inColumn: false }), home)
    voiceElsewhere.turnOff(id)
    expect(voiceElsewhere.cards()[0].back).toBe('home')
    voiceElsewhere.gone(id)
    expect(voiceElsewhere.cards()[0].back).toBe('column')
  })
})

describe('the card\'s words', () => {
  it('say what voice is, and the microphone with the task it is in', () => {
    expect(voiceCardTitle({ state: 'on' })).toBe('Voice is on')
    expect(voiceCardTitle({ state: 'paused' })).toBe('Voice is paused')
    expect(voiceCardTitle({ state: 'off' })).toBe('Voice is off')
    expect(voiceCardWhere({ micOn: true, title: 'Plan the herb border' })).toBe('Microphone on \u00b7 Plan the herb border')
    expect(voiceCardWhere({ micOn: false, title: 'Plan the herb border' })).toBe('Microphone off \u00b7 Plan the herb border')
    // A session nobody named: the microphone alone, no dangling dot.
    expect(voiceCardWhere({ micOn: true, title: null })).toBe('Microphone on')
    expect(voiceCardWhere({ micOn: true, title: '  ' })).toBe('Microphone on')
    // What they said and was not sent stands over the composer, out of sight here: the card says it first, in both its forms.
    expect(voiceCardWhere({ micOn: true, title: 'Plan the herb border', unsent: 2 })).toBe('2 not sent \u00b7 Microphone on \u00b7 Plan the herb border')
    expect(voiceCardTask({ title: 'Plan the herb border', unsent: 1 })).toBe('1 not sent \u00b7 Plan the herb border')
    expect(voiceCardTask({ title: null })).toBeUndefined()
  })

  it('follow what is not sent as it comes and goes', () => {
    const home = page(false)
    const id = voiceElsewhere.newId()
    voiceElsewhere.open(id, face(), home)
    voiceElsewhere.open(id, face({ unsent: 1 }), home)
    expect(voiceElsewhere.cards()).toMatchObject([{ unsent: 1, word: 'Listening' }])
    voiceElsewhere.open(id, face(), home)
    expect(voiceElsewhere.cards()).toMatchObject([{ unsent: 0 }])
  })
})

/** A conversation as useVoiceConversation hands it over, in `phase` (null: the microphone is still opening). */
function conversation(phase: VoicePhase | null, over: { reading?: boolean; hearingMore?: boolean; unheard?: boolean; stopWordOff?: boolean; compacting?: boolean; stop?: () => void } = {}): VoiceConversation {
  return {
    open: true,
    state: phase ? { phase, heard: false, lastHeard: null, lastSpoken: null, error: null, take: 1 } as unknown as VoiceState : null,
    level: 0, hearingMore: !!over.hearingMore, compacting: !!over.compacting, unheard: !!over.unheard, stopWordOff: !!over.stopWordOff, engine: null, engineNote: null, micError: null, micWarning: null, liveText: null,
    reading: over.reading ? { text: 'The border is planned.', at: 4 } : null, stoppedReading: null,
    start: () => {}, stop: over.stop ?? (() => {}), tap: () => {}, replay: () => {}, stoppedRun: () => {},
    asides: [], asideKeep: () => {}, asideRetry: () => {}, asideDismiss: () => {},
  } as unknown as VoiceConversation
}

const PHASES: VoicePhase[] = ['listening', 'transcribing', 'waiting', 'speaking', 'paused']

describe('the word for where the conversation is', () => {
  /** What the keys draw: their status word and its hint (the markup writes the quote marks in them as entities). */
  const plain = (text: string | undefined) => text?.replaceAll('&quot;', '"').replaceAll('&#x27;', "'")
  const shown = (voice: VoiceConversation) => plain(/data-testid="voice-status"[^>]*>([^<]*)</.exec(renderToStaticMarkup(h(VoiceKeys, { voice })))?.[1])
  const hint = (voice: VoiceConversation) => plain(/data-testid="voice-status"[^>]*title="([^"]*)"/.exec(renderToStaticMarkup(h(VoiceKeys, { voice })))?.[1])

  it('is the word the composer\'s keys show, in every state they have, but for a sound that passed unread', () => {
    const either = [false, true]
    const cases = [null, ...PHASES].flatMap((phase) => either.flatMap((reading) => either.flatMap((hearingMore) => either.flatMap((unheard) => either.map((stopWordOff) => conversation(phase, { reading, hearingMore, unheard, stopWordOff }))))))
    expect(cases).toHaveLength(96)
    for (const voice of cases) {
      // "Did not catch that" passes in a few seconds and asks for a tap on the keys: the card, which has no such key, says what the keys say without it.
      expect(voiceStatusWord(voice), `${voice.state?.phase ?? 'opening'}, reading ${!!voice.reading}, hearing more ${voice.hearingMore}, unheard ${voice.unheard}, stop word off ${voice.stopWordOff}`).toBe(shown({ ...voice, unheard: false }))
    }
  })

  it('the keys say that "stop" cannot be heard while that is so, over an answer that sounds and nowhere else, and the card says it with them', () => {
    const off = conversation('speaking', { reading: true, stopWordOff: true })
    expect(shown(off)).toBe('Tap to stop')
    expect(hint(off)).toBe('Can\'t hear "stop": tap, or say a whole sentence, to interrupt')
    expect(voiceStatusWord(off)).toBe('Tap to stop')
    // It stands before the word for one sound that was not read: this is about every one.
    expect(shown(conversation('speaking', { reading: true, stopWordOff: true, unheard: true }))).toBe('Tap to stop')
    // The engine reads a clip again: the keys say where the conversation is.
    expect(shown(conversation('speaking', { reading: true }))).toBe('Speaking')
    // Not while nothing of the answer sounds yet, and not in a phase where the word would stop nothing anyway.
    expect(shown(conversation('speaking', { stopWordOff: true }))).toBe('Working on it')
    for (const phase of PHASES.filter((p) => p !== 'speaking')) expect(shown(conversation(phase, { reading: true, stopWordOff: true })), phase).toBe(shown(conversation(phase, { reading: true })))
  })

  it('a sound that was not read: the keys say so and what works instead; the card goes on saying "Speaking"', () => {
    const unheard = conversation('speaking', { reading: true, unheard: true })
    expect(shown(unheard)).toBe('Did not catch that')
    expect(hint(unheard)).toBe('Tap to interrupt')
    expect(voiceStatusWord(unheard)).toBe('Speaking')
  })

  // 2026-12-28: with a dictation recording, the keys said "Listening" over words that were going to the box.
  it('while a dictation has the microphone the keys say "Dictating", not "Listening", and the card says it with them', () => {
    const dictating = (phase: VoicePhase) => { const voice = conversation(phase); return { ...voice, state: { ...voice.state!, dictating: true } } as VoiceConversation }
    expect(shown(dictating('listening'))).toBe('Dictating')
    expect(hint(dictating('listening'))).toBe('Voice mode waits until the dictation ends')
    expect(voiceStatusWord(dictating('listening'))).toBe('Dictating')
    // The other phases say what they are: a take said before it is still sent, and paused is paused.
    for (const phase of PHASES.filter((p) => p !== 'listening')) expect(shown(dictating(phase)), phase).toBe(shown(conversation(phase)))
  })

  it('names each phase as the design does', () => {
    expect(voiceStatusWord(conversation('listening'))).toBe('Listening')
    expect(voiceStatusWord(conversation('transcribing'))).toBe('Sending')
    expect(voiceStatusWord(conversation('waiting'))).toBe('Working on it')
    expect(voiceStatusWord(conversation('speaking', { reading: true }))).toBe('Speaking')
    // The answer is on its way to the voice and nothing of it sounds yet: not "Speaking".
    expect(voiceStatusWord(conversation('speaking'))).toBe('Working on it')
    // They talk on while the take before is sent: it listens.
    expect(voiceStatusWord(conversation('transcribing', { hearingMore: true }))).toBe('Listening')
    // The session compacts: the wait says so, and only the wait.
    expect(voiceStatusWord(conversation('waiting', { compacting: true }))).toBe('Compacting context')
    expect(voiceStatusWord(conversation('waiting', { compacting: true, hearingMore: true }))).toBe('Listening')
    expect(voiceStatusWord(conversation('speaking', { compacting: true, reading: true }))).toBe('Speaking')
    expect(voiceStatusWord(conversation('listening', { compacting: true }))).toBe('Listening')
  })
})

/** Mounts `node` in a box of its own; returns the box and its unmount. */
function mount(node: unknown) {
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const render = (next: unknown) => act(() => { root.render(next as never) })
  render(node)
  return { host, render, unmount: () => { act(() => root.unmount()); host.remove() } }
}

const ABOUT: VoiceElsewhereAbout = { sessionId: 'sess-herbs', taskId: 'task-herbs', title: 'Plan the herb border', inColumn: true }

/** A panel: its composer draws the voice keys (with their close key) unless `keys` is false. */
function Panel({ voice, home, about = ABOUT, keys = true }: { voice: VoiceConversation; home: ReturnType<typeof page> | null; about?: VoiceElsewhereAbout; keys?: boolean }) {
  const keysRef = useVoiceElsewhere(voice, home, about)
  return h('section', { ref: about.panel, 'data-testid': 'panel' },
    keys ? h('span', { ref: keysRef, 'data-testid': 'voice-bar' }, h('button', { type: 'button', 'data-testid': 'voice-close' })) : null)
}

function Flagged({ on, voice }: { on: boolean; voice: VoiceConversation }) {
  useVoiceEndsWithExperiment(on, voice)
  return null
}

describe('what a panel tells of its conversation', () => {
  it('its phase, its word and the title its header shows, as they change', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation(null), home }))
    // Opening: voice is on its way, the microphone is not open yet.
    expect(voiceElsewhere.cards()).toMatchObject([{ sessionId: 'sess-herbs', taskId: 'task-herbs', title: 'Plan the herb border', state: 'on', micOn: false, word: 'Opening the microphone', back: 'column' }])
    panel.render(h(Panel, { voice: conversation('listening'), home }))
    expect(voiceElsewhere.cards()).toMatchObject([{ state: 'on', micOn: true, word: 'Listening' }])
    panel.render(h(Panel, { voice: conversation('speaking'), home }))
    expect(voiceElsewhere.cards()).toMatchObject([{ word: 'Working on it' }])
    panel.render(h(Panel, { voice: conversation('speaking', { reading: true }), home }))
    expect(voiceElsewhere.cards()).toMatchObject([{ word: 'Speaking' }])
    panel.render(h(Panel, { voice: conversation('paused'), home }))
    expect(voiceElsewhere.cards()).toMatchObject([{ state: 'paused', micOn: false }])
    // The task was renamed while he was away.
    panel.render(h(Panel, { voice: conversation('paused'), home, about: { ...ABOUT, title: 'Plan the herb and bean border' } }))
    expect(voiceElsewhere.cards()).toMatchObject([{ title: 'Plan the herb and bean border' }])
    panel.unmount()
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('a redraw of the panel that changes none of it tells nothing', () => {
    const home = page(false)
    const stop = () => {}
    const panel = mount(h(Panel, { voice: conversation('listening', { stop }), home }))
    const cards = voiceElsewhere.cards()
    const heard = vi.fn()
    voiceElsewhere.subscribe(heard)
    // The microphone's level, the live words: a new conversation object on every draw, the same card.
    panel.render(h(Panel, { voice: { ...conversation('listening', { stop }), level: 0.7, liveText: 'water the' }, home, about: { ...ABOUT } }))
    expect(voiceElsewhere.cards()).toBe(cards)
    expect(heard).not.toHaveBeenCalled()
    panel.unmount()
  })

  it('voice closed in the panel, by anything but the card, leaves no card', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    expect(voiceElsewhere.cards()).toHaveLength(1)
    panel.render(h(Panel, { voice: { ...conversation(null), open: false }, home }))
    expect(voiceElsewhere.cards()).toEqual([])
    panel.unmount()
  })

  it('the commit that brings another session still reads voice open: it is not told as that session\'s', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    panel.render(h(Panel, { voice: conversation('listening'), home, about: { ...ABOUT, sessionId: 'sess-beans', title: 'Sow the beans' } }))
    expect(voiceElsewhere.cards()).toEqual([])
    // Closed, then opened by him in the new session: that one is told.
    panel.render(h(Panel, { voice: { ...conversation(null), open: false }, home, about: { ...ABOUT, sessionId: 'sess-beans', title: 'Sow the beans' } }))
    panel.render(h(Panel, { voice: conversation('listening'), home, about: { ...ABOUT, sessionId: 'sess-beans', title: 'Sow the beans' } }))
    expect(voiceElsewhere.cards()).toMatchObject([{ sessionId: 'sess-beans', title: 'Sow the beans' }])
    panel.unmount()
  })

  it('a panel on a shown page, or outside Home, whose composer shows the keys tells of its voice and has no card', () => {
    const shownHome = mount(h(Panel, { voice: conversation('listening'), home: page(true) }))
    const outside = mount(h(Panel, { voice: conversation('listening'), home: null }))
    expect(voiceElsewhere.cards()).toEqual([])
    shownHome.unmount()
    outside.unmount()
  })

  it('a composer that draws no voice keys while voice is open (a Tree Mode question page, the Mac away) has a card on its own page', () => {
    const home = page(true)
    const panel = mount(h(Panel, { voice: conversation('listening'), home, keys: false }))
    expect(voiceElsewhere.cards()).toMatchObject([{ sessionId: 'sess-herbs', state: 'on' }])
    // The composer draws them again: the card leaves.
    panel.render(h(Panel, { voice: conversation('listening'), home }))
    expect(voiceElsewhere.cards()).toEqual([])
    panel.render(h(Panel, { voice: conversation('listening'), home, keys: false }))
    expect(voiceElsewhere.cards()).toHaveLength(1)
    panel.unmount()
    expect(voiceElsewhere.cards()).toEqual([])
  })

  it('something over the keys on their own page (a full screen, a file, a dialog) has a card; in front again, none', () => {
    const home = page(true)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    expect(voiceElsewhere.cards()).toEqual([])
    lookout.covered = true
    lookout.lookAll()
    expect(voiceElsewhere.cards()).toMatchObject([{ sessionId: 'sess-herbs', state: 'on' }])
    lookout.covered = false
    lookout.lookAll()
    expect(voiceElsewhere.cards()).toEqual([])
    panel.unmount()
  })

  it('back on its page under a cover, with no press: the panel forgets what it saw, and the card stays', () => {
    const home = page(true)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    home.set(false)
    expect(voiceElsewhere.cards()).toHaveLength(1)
    // A sheet that was away with the page is over the keys when the page is back.
    lookout.covered = true
    home.set(true)
    expect(lookout.forgets).toBe(1)
    expect(voiceElsewhere.cards()).toHaveLength(1)
    lookout.covered = false
    lookout.lookAll()
    expect(voiceElsewhere.cards()).toEqual([])
    panel.unmount()
  })

  it('Back to session, the panel\'s part: its chat shown again, and the sheets that do not hold it asked to give way', () => {
    const home = page(true)
    const showChat = vi.fn()
    const panelRef = { current: null as HTMLElement | null }
    // A session opened in a full-screen Board, or the chat slot: not a column of the strip.
    const about = { ...ABOUT, inColumn: false, panel: panelRef, showChat }
    const panel = mount(h(Panel, { voice: conversation('listening'), home, about, keys: false }))
    const [card] = voiceElsewhere.cards()
    voiceElsewhere.bring(card.id)
    expect(showChat).toHaveBeenCalledTimes(1)
    // The panel's own element goes with the ask: the sheet that holds it must stay (useFullscreen.tsx
    // yieldFullscreen `keep`; tests/web/fullscreen-yield-keeps-holder.test.ts).
    expect(yieldFullscreen).toHaveBeenCalledTimes(1)
    expect(yieldFullscreen.mock.calls[0][0]).toBe('voice-card-back')
    expect(yieldFullscreen.mock.calls[0][1]).toBe(panel.host.querySelector('[data-testid="panel"]'))
    expect(panelRef.current).toBe(panel.host.querySelector('[data-testid="panel"]'))
    // A column of the strip: opening it asks every sheet itself, so the panel asks none.
    panel.render(h(Panel, { voice: conversation('listening'), home, about: { ...about, inColumn: true }, keys: false }))
    voiceElsewhere.bring(card.id)
    expect(showChat).toHaveBeenCalledTimes(2)
    expect(yieldFullscreen).toHaveBeenCalledTimes(1)
    panel.unmount()
  })

  it('the experiment switched off while voice is open closes it, by the composer\'s own close key, once', () => {
    const stop = vi.fn()
    const panel = mount(h(Flagged, { on: true, voice: conversation('listening', { stop }) }))
    expect(stop).not.toHaveBeenCalled()
    panel.render(h(Flagged, { on: false, voice: conversation('listening', { stop }) }))
    expect(stop).toHaveBeenCalledTimes(1)
    // Closed now: nothing more to close, and a panel whose voice was never open is left alone.
    panel.render(h(Flagged, { on: false, voice: { ...conversation(null), open: false, stop } }))
    expect(stop).toHaveBeenCalledTimes(1)
    panel.unmount()
  })
})

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const press = (el: Element) => act(() => { el.dispatchEvent(new dom.window.Event('click', { bubbles: true }) as never) })
const keys = (card: Element) => [...card.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? text(b))

describe('the card', () => {
  it('draws nothing while no conversation is away', () => {
    const cards = mount(h(VoiceElsewhereCards))
    expect(cards.host.innerHTML).toBe('')
    cards.unmount()
  })

  it('says voice is on, the composer\'s word, the microphone and the task, with two keys and no close key', () => {
    const home = page(true)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    const cards = mount(h(VoiceElsewhereCards))
    expect(cards.host.querySelector('[data-testid="voice-elsewhere"]'), 'on its own page: no card').toBeNull()
    act(() => home.set(false))
    const card = cards.host.querySelector('[data-testid="voice-elsewhere"]')!
    expect(card.getAttribute('role')).toBe('region')
    expect(card.getAttribute('aria-label')).toBe('Voice is on')
    expect(card.getAttribute('data-state')).toBe('on')
    expect(card.className).toContain('wn-notice')
    expect(card.className).not.toContain('is-stay')
    expect(text(card.querySelector('.wn-notice-who'))).toBe('Voice is on')
    expect(card.querySelector('.wn-notice-status')?.getAttribute('data-tone')).toBe('live')
    expect(text(card.querySelector('.wn-notice-status'))).toBe('Listening')
    expect(text(card.querySelector('.wn-notice-line'))).toBe('Microphone on \u00b7 Plan the herb border')
    // The task's own avatar: its first letter.
    expect(text(card.querySelector('.qb-avatar'))).toBe('P')
    expect(keys(card)).toEqual(['Back to session', 'Turn off voice'])
    expect(card.querySelector('.wn-notice-close'), 'closing it would hide that voice is on').toBeNull()
    // The close key's room is kept, so the words wrap the same once it is there.
    expect(card.querySelector('.wn-notice-end > .voice-elsewhere-no-close')).not.toBeNull()
    cards.unmount()
    panel.unmount()
  })

  it('paused: the title says so, no live status, the microphone off, the same two keys', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('paused'), home }))
    const cards = mount(h(VoiceElsewhereCards))
    const card = cards.host.querySelector('[data-testid="voice-elsewhere"]')!
    expect(text(card.querySelector('.wn-notice-who'))).toBe('Voice is paused')
    expect(card.querySelector('.wn-notice-status')).toBeNull()
    expect(text(card.querySelector('.wn-notice-line'))).toBe('Microphone off \u00b7 Plan the herb border')
    expect(keys(card)).toEqual(['Back to session', 'Turn off voice'])
    expect(card.querySelector('.wn-notice-close')).toBeNull()
    cards.unmount()
    panel.unmount()
  })

  it('Back to session goes to the session and leaves voice as it is', () => {
    const home = page(false)
    const stop = vi.fn()
    const panel = mount(h(Panel, { voice: conversation('speaking', { reading: true, stop }), home }))
    const cards = mount(h(VoiceElsewhereCards))
    const back = cards.host.querySelector<HTMLElement>('[data-testid="voice-elsewhere-back"]')!
    back.focus()
    press(back)
    expect(openSessionOnHome).toHaveBeenCalledTimes(1)
    expect(openSessionOnHome).toHaveBeenCalledWith('sess-herbs', navigate)
    expect(stop).not.toHaveBeenCalled()
    // The page it goes to is the session's: the card leaves, voice still on.
    act(() => home.set(true))
    expect(cards.host.querySelector('[data-testid="voice-elsewhere"]')).toBeNull()
    expect(stop).not.toHaveBeenCalled()
    // The key he pressed went with the card: the focus it held is on the composer's voice close key.
    expect(focused).toBe(panel.host.querySelector('[data-testid="voice-close"]'))
    cards.unmount()
    panel.unmount()
  })

  it('Back to session pressed with no focus on it (a mouse) moves no focus', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    const cards = mount(h(VoiceElsewhereCards))
    press(cards.host.querySelector('[data-testid="voice-elsewhere-back"]')!)
    act(() => home.set(true))
    expect(cards.host.querySelector('[data-testid="voice-elsewhere"]')).toBeNull()
    expect(focused).toBeNull()
    cards.unmount()
    panel.unmount()
  })

  it('Turn off voice is the composer\'s close key; the same card stays, greyed, with Back and a Dismiss key', () => {
    const home = page(false)
    let voice = conversation('listening')
    const panel = mount(null)
    // The composer's close key: voice is closed in the panel, which says so on its next draw.
    const stop = vi.fn(() => { voice = { ...conversation(null), open: false, stop }; panel.render(h(Panel, { voice, home })) })
    voice = conversation('listening', { stop })
    panel.render(h(Panel, { voice, home }))
    const cards = mount(h(VoiceElsewhereCards))
    const card = cards.host.querySelector('[data-testid="voice-elsewhere"]')!
    const off = cards.host.querySelector<HTMLElement>('[data-testid="voice-elsewhere-off"]')!
    off.focus()
    press(off)
    expect(stop).toHaveBeenCalledTimes(1)
    const greyed = cards.host.querySelector('[data-testid="voice-elsewhere"]')!
    expect(greyed, 'the card he pressed, where it stood').toBe(card)
    expect(greyed.className).toContain('is-stay')
    expect(greyed.getAttribute('data-state')).toBe('off')
    expect(greyed.getAttribute('aria-label')).toBe('Voice is off')
    expect(text(greyed.querySelector('.wn-notice-who'))).toBe('Voice is off')
    expect(greyed.querySelector('.wn-notice-status')).toBeNull()
    expect(text(greyed.querySelector('.wn-notice-line'))).toBe('Microphone off \u00b7 Plan the herb border')
    // Its close key ends the title row, as on every notice; under the words only the way back is left.
    expect(keys(greyed)).toEqual(['Dismiss', 'Back to session'])
    // The key he pressed is gone: the focus it held is on the card's close key.
    expect(focused).toBe(greyed.querySelector('.wn-notice-close'))
    press(greyed.querySelector('.wn-notice-close')!)
    expect(cards.host.querySelector('[data-testid="voice-elsewhere"]')).toBeNull()
    cards.unmount()
    panel.unmount()
  })

  it('the greyed card leaves when he is back in the session, by its key or any other way', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    const cards = mount(h(VoiceElsewhereCards))
    press(cards.host.querySelector('[data-testid="voice-elsewhere-off"]')!)
    expect(focused, 'a press that held no focus moves none').toBeNull()
    press(cards.host.querySelector('[data-testid="voice-elsewhere-back"]')!)
    expect(openSessionOnHome).toHaveBeenCalledWith('sess-herbs', navigate)
    act(() => home.set(true))
    expect(cards.host.querySelector('[data-testid="voice-elsewhere"]')).toBeNull()
    cards.unmount()
    panel.unmount()
  })

  it('one row on the phone and over a dialog: a dot, the title, the word, the task, short keys', () => {
    const home = page(false)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    for (const place of [{ phone: true, overMask: false }, { phone: false, overMask: true }]) {
      Object.assign(where, place)
      const cards = mount(h(VoiceElsewhereCards))
      const card = cards.host.querySelector('[data-testid="voice-elsewhere"]')!
      expect(card.className).toContain('is-row')
      expect(card.className).toContain('is-opaque')
      expect(text(card.querySelector('.wn-notice-who'))).toBe('Voice is on')
      expect(text(card.querySelector('.wn-notice-row-word'))).toBe('Listening')
      expect(card.querySelector('.wn-notice-top > .wn-notice-status:first-child')?.getAttribute('data-tone')).toBe('live')
      // The task is the row's metadata: one line that gives way first (text-fit.css `.wn-meta`).
      expect(text(card.querySelector('.wn-notice-line'))).toBe('Plan the herb border')
      expect(card.querySelector('.wn-notice-line')!.className).toBe('wn-notice-line wn-meta voice-elsewhere-line')
      expect(card.querySelector('.qb-avatar')).toBeNull()
      // The keys keep their names for a screen reader; what is drawn is short.
      expect(keys(card)).toEqual(['Back to session', 'Turn off voice'])
      expect([...card.querySelectorAll('button')].map((b) => text(b))).toEqual(['Back', 'Turn off'])
      expect(card.querySelector('.voice-elsewhere-no-close')).toBeNull()
      cards.unmount()
    }
    panel.unmount()
  })

  it('no Back to session while only a notice of the corner lies over the keys of the session in front', () => {
    const home = page(true)
    const panel = mount(h(Panel, { voice: conversation('listening'), home }))
    const cards = mount(h(VoiceElsewhereCards))
    Object.assign(lookout, { covered: true, byNotice: true })
    act(() => lookout.lookAll())
    expect(keys(cards.host.querySelector('[data-testid="voice-elsewhere"]')!)).toEqual(['Turn off voice'])
    // A dialog over it all: the way back closes that.
    lookout.byNotice = false
    act(() => lookout.lookAll())
    expect(keys(cards.host.querySelector('[data-testid="voice-elsewhere"]')!)).toEqual(['Back to session', 'Turn off voice'])
    cards.unmount()
    panel.unmount()
  })

  it('two rows each show their task whole, so each says which session it is', () => {
    where.phone = true
    const home = page(false)
    const herbs = mount(h(Panel, { voice: conversation('listening'), home }))
    const beans = mount(h(Panel, { voice: conversation('waiting'), home, about: { sessionId: 'sess-beans', taskId: 'task-beans', title: 'Sow the beans', inColumn: true } }))
    const cards = mount(h(VoiceElsewhereCards))
    const rows = [...cards.host.querySelectorAll('[data-testid="voice-elsewhere"]')]
    expect(rows.map((c) => text(c.querySelector('.wn-notice-line')))).toEqual(['Plan the herb border', 'Sow the beans'])
    // What tells one row from the next is never cut (text-fit.css `.wn-title`), and each keeps its own word.
    expect(rows.map((c) => c.querySelector('.wn-notice-line')!.className)).toEqual(Array(2).fill('wn-notice-line is-wrap wn-title voice-elsewhere-line'))
    expect(rows.map((c) => text(c.querySelector('.wn-notice-row-word')))).toEqual(['Listening', 'Working on it'])
    cards.unmount()
    herbs.unmount()
    beans.unmount()
  })

  it('another conversation away at the same time has its own card under it', () => {
    const home = page(false)
    const herbs = mount(h(Panel, { voice: conversation('listening'), home }))
    const beans = mount(h(Panel, { voice: conversation('waiting'), home, about: { sessionId: 'sess-beans', taskId: 'task-beans', title: 'Sow the beans', inColumn: true } }))
    const cards = mount(h(VoiceElsewhereCards))
    const lines = [...cards.host.querySelectorAll('[data-testid="voice-elsewhere"]')].map((c) => `${text(c.querySelector('.wn-notice-status'))}: ${text(c.querySelector('.wn-notice-line'))}`)
    expect(lines).toEqual(['Listening: Microphone on \u00b7 Plan the herb border', 'Working on it: Microphone on \u00b7 Sow the beans'])
    cards.unmount()
    herbs.unmount()
    beans.unmount()
  })
})
