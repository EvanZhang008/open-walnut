/**
 * A decision he answered, on the chat card that asked it, drawn after a reload (web/src/components/sessions/chat-card-decided.tsx,
 * org/request-decided.ts decidedOn): 2026-12-25, the options were gone with only "Chose 15 November" left, and an answer he
 * typed said only "Read". And the row above the chat: red while its thread needs him. Invented garden words.
 */
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { decidedOn } from '../../web/src/components/org/request-decided'
import { TopThreadRow } from '../../web/src/components/org/TopThreadRow'
import { NO_STAYS } from '../../web/src/components/org/ack-stay'
import { stayAnsweredInChat } from '../../web/src/components/org/answered-in-chat-stay'
import { DecidedOnCard } from '../../web/src/components/sessions/chat-card-decided'

const ROW = Date.parse('2026-12-25T09:00:00.000Z')
const iso = (min: number) => new Date(ROW + min * 60_000).toISOString()
const ASK = 'Which day do we plant the bulbs?', WORDS = `${ASK} The soil is ready on both days.`, TYPED = 'Neither yet, ask me again after the frost'
const LABELS = ['15 November', '1 November']
/** The question under his message, `acted` as he answered it, with his own message that did it. */
const thread = (said: string | null, how: 'choice' | 'reply' = 'choice', more: { ask?: object; beside?: object[] } = {}) => ({
  id: 'th-0d0000000000', title: 'Tulip bulbs', state: said === null ? 'needs' : 'working', createdAt: iso(-9), updatedAt: iso(5), ...(said === null ? { ask: ASK, options: LABELS.map((label) => ({ label })) } : {}),
  status5: { thread: 'wip', messages: {}, boxes: {}, ...(said === null ? {} : { ended: { 'rp-0d0000000001': 'replied' } }) },
  messages: [
    { id: 'tm-0d0000000001', at: iso(-5), text: 'When do we plant?', via: 'chat', req: 1, replies: [{ id: 'rp-0d0000000001', name: 'A1', at: iso(0), filedAt: iso(0), kind: 'ask', from: 'ask', text: WORDS, ask: ASK, askId: 'ask-1', options: LABELS, ...(said === null ? {} : { acted: { at: iso(5), how } }), ...more.ask }, ...(more.beside ?? [])] },
    ...(said === null ? [] : [{ id: 'tm-0d0000000002', at: iso(5), text: said, via: 'follow-up', chose: true, took: { ask: ASK, askId: 'ask-1' }, req: 2 }]),
  ],
}) as unknown as OrgThread
const HERE = { from: ROW - 120_000 }
const drawn = (t: OrgThread, said: string[] = [WORDS]) => { const decided = decidedOn(t, ASK, HERE); return decided ? renderToStaticMarkup(createElement(DecidedOnCard, { t, decided, said })) : '' }

describe('a decision he answered, on the chat card that asked it', () => {
  it('an option he picked: both options stand, off, his marked, and no second copy of the label as words of his', () => {
    const t = thread('15 November')
    expect(decidedOn(t, ASK, HERE)).toMatchObject({ ask: ASK, ended: { how: 'replied', pick: '15 November' }, chose: { options: LABELS.map((label) => ({ label })), pick: '15 November' } })
    expect(decidedOn(t, ASK, HERE)?.said).toBeUndefined()
    const html = drawn(t)
    for (const label of LABELS) expect(html).toContain(label)
    expect(html.match(/disabled=""/g)).toHaveLength(2)
    expect(html).not.toContain('org-thread-bubble')
  })

  it('an answer he typed: the options, none marked, and his words', () => {
    const t = thread(TYPED, 'reply')
    expect(decidedOn(t, ASK, HERE)?.chose).toEqual({ options: LABELS.map((label) => ({ label })) })
    // His words, for the bubble that needs a page to be drawn (the walk in the browser shows it).
    expect(decidedOn(t, ASK, HERE)?.said).toMatchObject({ id: 'tm-0d0000000002', text: TYPED })
    expect(decidedOn(t, ASK, HERE)?.ended).toEqual({ how: 'replied' })
  })

  it('says the question once, and not at all under words of the card that are that very question', () => {
    const times = (said: string[]) => drawn(thread('15 November'), said).split('data-testid="org-thread-decided-question"').length - 1
    expect(times([ASK])).toBe(0)
    expect(times([`**Which day** do we\nplant the bulbs?`])).toBe(0)
    expect(times(['The soil is ready on both days.'])).toBe(1)
    // Words that say more than the question are not read for it: a repeat costs a glance, a hidden question is lost.
    expect(times([WORDS])).toBe(1)
  })

  it('answered by his words in the chat while the card is drawn: it stands greyed as it asked him, and no press is counted', () => {
    const asked = thread(null)
    const typed = stayAnsweredInChat(NO_STAYS, [asked], [thread(TYPED, 'reply')], ROW)
    expect(typed.stays.get(asked.id)).toMatchObject({ row: asked, whole: true, said: true, word: 'Replied', there: true })
    expect([typed.presses.size, typed.deadline]).toEqual([0, null])
    expect(stayAnsweredInChat(NO_STAYS, [asked], [thread('15 November')], ROW).stays.get(asked.id)?.word).toContain('15 November')
    // One another task took back is no answer of his: the list's own words say what happened.
    const gone = { ...thread(null), state: 'answered', ask: undefined, status5: { thread: 'done', messages: {}, boxes: {}, ended: { 'rp-0d0000000001': 'history' } } } as unknown as OrgThread
    expect(stayAnsweredInChat(NO_STAYS, [asked], [gone], ROW)).toBe(NO_STAYS)
    expect(stayAnsweredInChat(NO_STAYS, null, [thread(TYPED, 'reply')], ROW), 'the first read').toBe(NO_STAYS)
    expect(stayAnsweredInChat(typed, [asked], [thread('15 November')], ROW), 'held already').toBe(typed)
  })

  it('one that waits on him, one withdrawn, and another card\'s are none of this card\'s', () => {
    expect(decidedOn(thread(null), ASK, HERE)).toBeUndefined()
    const gone = thread(null) as unknown as { state: string; status5: object }
    gone.state = 'answered'; gone.status5 = { thread: 'done', messages: {}, boxes: {}, ended: { 'rp-0d0000000001': 'history' } }
    expect(decidedOn(gone as unknown as OrgThread, ASK, HERE)).toBeUndefined()
    expect(decidedOn(thread('15 November'), ASK, { ...HERE, until: ROW - 60_000 }), 'asked after the next card').toBeUndefined()
    expect(decidedOn(thread('15 November'), 'Which bed first?', HERE)).toBeUndefined()
  })

  it('a card whose reply asked nothing has the question put on its thread while it was the newest, never an older one', () => {
    expect(decidedOn(thread('15 November'), undefined, HERE)?.ask).toBe(ASK)
    expect(decidedOn(thread('15 November'), undefined, { from: ROW + 60_000 })).toBeUndefined()
    expect(decidedOn(thread('15 November'), undefined, { ...HERE, until: ROW + 60_000 }), 'the next card asks it').toBeUndefined()
  })
})

describe('the dot of the row above a chat', () => {
  const row = (status: string) => renderToStaticMarkup(createElement(TopThreadRow, { t: { ...thread('15 November'), status5: { thread: status, messages: {}, boxes: {} } } as never, pager: () => null, counts: null, fit: '', onShowAll: () => {}, open: false, onOpen: () => {}, card: null }))
  it('is red while an answer of its thread is unread, as its card and the Threads page say', () => {
    expect(row('read')).toContain('top-thread-dot is-needs')
    expect(row('decide')).toContain('top-thread-dot is-needs')
    expect(row('wip')).not.toContain('is-needs')
  })
})
