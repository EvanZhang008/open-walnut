/**
 * The 2026-12-11 03:10Z amendment, pure cases on invented garden data: D1 a card greyed whole draws its
 * LIVE row (what came during the stay is in it), in the place it had; D2 the copy the node moved is a
 * one-line placeholder (its live title and "Moved to <group>"), never the card's old content; D4 his
 * Undo leaves a hidden "Undone" status; m5 his Acknowledge after a choice says and counts "Acknowledged".
 */
import { describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { NO_STAYS, choseWordOf, placeAfterUndo, stayAcked, stayChose, undoAnswered, undoAtOnce, undoRefused } from '../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { holdInStay } from '../../web/src/components/org/leave-motion-stay'
import { exchangesOf } from '../../src/core/org/thread-view'

const AT = '2026-12-11T08:00:00.000Z'
const row = (over: Record<string, unknown> = {}) => ({ id: 'th-bean', title: 'The bean poles', state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: 'tm-bean1', at: AT, text: 'Are the poles in?', via: 'chat', answer: { text: 'Six poles, tied at the top.', at: '2026-12-11T08:20:00.000Z' } }], ...over }) as never
const listed = new Set(['th-bean'])

describe('D1: a card greyed whole draws its live row', () => {
  it('a change on the thread during the stay that ends no grey is drawn into the greyed card', () => {
    const m = stayAcked(NO_STAYS, row(), 1_000)
    const live = row({ title: 'The bean poles, now eight', updatedAt: '2026-12-11T08:40:00.000Z' })
    const settled = settleStays(m, [live], listed, true)
    expect(settled.stays.get('th-bean')?.whole, 'still greyed').toBe(true)
    const drawn = drawStays([live], settled)![0] as unknown as { title: string; updatedAt: string }
    expect(drawn.title, 'the live title, never the one at his press').toBe('The bean poles, now eight')
    expect(drawn.updatedAt).toBe('2026-12-11T08:40:00.000Z')
  })
  it('keeps the place fields of the row at his press: the card stays in its group', () => {
    const m = stayAcked(NO_STAYS, row(), 1_000)
    const live = row({ state: 'pending', title: 'The bean poles, now eight' })
    const drawn = drawStays([live], settleStays(m, [live], listed, true))![0] as unknown as { state: string; title: string }
    expect(drawn.state).toBe('answered')
    expect(drawn.title).toBe('The bean poles, now eight')
  })
  it('keeps the task below it came from: a press the server files as no longer popped up draws no new origin or title row', () => {
    const owner = { task_id: 'mx-repot-0001', title: 'Repot the seedlings' }
    const m = stayAcked(NO_STAYS, row({ owner }), 1_000)
    // As the server files his press on a thread of a task below: its owner gone from the row, the node's turn.
    const live = row({ state: 'working' })
    const drawn = drawStays([live], settleStays(m, [live], listed, true))![0] as unknown as { owner?: unknown }
    expect(drawn.owner, 'still the card of the task below, as at his press').toEqual(owner)
  })
})

describe('D1: a card his choice greyed whole grows by nothing his choice wrote', () => {
  it('draws the decision as at his click: its options, its ask and its needs, though the server dropped them as he chose', () => {
    const asked = row({ state: 'needs', needsAt: AT, ask_id: 'ask-bean', options: [{ id: 'o-1', label: 'Runner beans', recommended: true }, { id: 'o-2', label: 'French beans' }] })
    const m = stayChose(NO_STAYS, asked, 1_000, 'Chose Runner beans', false, 'Runner beans')
    // As the server files his choice: the thread leaves needs, keeps no options, and holds his words.
    const live = row({ state: 'working', needsAt: '2026-12-11T08:41:00.000Z', messages: [...(asked as unknown as { messages: unknown[] }).messages, { id: 'tm-bean2', at: '2026-12-11T08:41:00.000Z', text: 'Runner beans', via: 'follow-up', chose: true }] })
    expect(m.stays.get('th-bean')?.whole, 'greyed whole').toBe(true)
    const drawn = drawStays([live], m)![0] as unknown as { state: string; needsAt?: string; ask_id?: string; options?: Array<{ label: string }>; messages: unknown[] }
    expect(drawn.options?.map((o) => o.label), 'its choices where they stood').toEqual(['Runner beans', 'French beans'])
    expect(drawn.state).toBe('needs')
    expect(drawn.needsAt).toBe(AT)
    expect(drawn.ask_id).toBe('ask-bean')
    expect(drawn.messages, 'his filed choice waits for the stay\'s end').toHaveLength(1)
  })
  it('keeps an exchange read before his click read: the reaction his choice files undoes with its read marks, never opening it as a box', () => {
    // The node marked the bean poles exchange known before he chose; no reaction of his yet.
    const asked = row({ state: 'needs', needsAt: AT, options: [{ id: 'o-1', label: 'Runner beans' }, { id: 'o-2', label: 'French beans' }], known: { through: 'tm-bean1', at: '2026-12-11T08:25:00.000Z' } })
    expect(exchangesOf(asked as never)[0]?.known, 'read at his click').toBe(true)
    const m = stayChose(NO_STAYS, asked, 1_000, 'Chose Runner beans', false, 'Runner beans')
    // As the server files his choice (threads-model.ts recordReaction): his reaction time, the answer's
    // read mark and his own known mark, beside his choice's words.
    const chose = '2026-12-11T08:41:00.000Z'
    const was = (asked as unknown as { messages: Array<Record<string, unknown>> }).messages
    const live = row({ state: 'working', reactedAt: chose, known: { through: 'tm-bean1', at: chose, by: 'human' },
      messages: [{ ...was[0], readAt: chose }, { id: 'tm-bean2', at: chose, text: 'Runner beans', via: 'follow-up', chose: true }] })
    const drawn = drawStays([live], m)![0] as never
    expect(exchangesOf(drawn)[0]?.known, 'still read: behind Earlier, as at his click').toBe(true)
    expect((drawn as { reactedAt?: string }).reactedAt, 'no reaction drawn that his click made').toBeUndefined()
  })
})

describe('D2: the moved copy is a one-line placeholder', () => {
  it('holds the live title and "Moved to <group>" with its link, and none of the old content', () => {
    const { document, HTMLElement } = parseHTML('<li class="org-thread"><span class="org-thread-title">The bean poles</span><p class="org-thread-msg">Six poles, tied at the top.</p><div class="org-thread-actions"><span class="thread-ack-stay-label">Followed up</span><button>Acknowledge</button></div></li>')
    const el = document.querySelector('li') as unknown as HTMLElement
    vi.stubGlobal('HTMLElement', HTMLElement)
    const { stop } = (() => { try { return holdInStay(el, el, { word: 'Moved to', name: 'Needs you', show: () => {}, until: 120_000, title: 'The bean poles, now eight' }, () => {}, 1_000) } finally { vi.unstubAllGlobals() } })()
    expect(el.children.length, 'one line').toBe(1)
    expect(el.textContent).toBe('The bean poles, now eightMoved to Needs you')
    expect(el.querySelector('.thread-stay-went-link')?.className).toBe('btn btn-link thread-stay-went-link')
    expect(el.textContent, 'no old content').not.toContain('Six poles')
    expect(el.textContent, 'no word of his press').not.toContain('Followed up')
    expect(el.classList.contains('is-went-line')).toBe(true)
    stop()
  })
})

describe('D4: his Undo', () => {
  it('marks the place it holds as undone (a screen reader hears "Undone")', () => {
    const m = stayAcked(NO_STAYS, row(), 1_000)
    const after = placeAfterUndo(m, NO_STAYS, 'th-bean')
    expect(after.stays.get('th-bean')?.undone).toBe(true)
    expect(after.stays.get('th-bean')?.whole).toBe(false)
  })
  // QA 2026-12-14: still grey 2.5 s after his Undo on a busy host. The grey ends at once (useAckStay undo),
  // so while his Undo's write is out the list still reads his Acknowledge: the card is drawn as before it.
  it('while his Undo is out (the list still reads his Acknowledge), the card is drawn as before his press, whatever is read meanwhile', () => {
    const before = row()
    const m = undoAtOnce(stayAcked(NO_STAYS, before, 1_000), NO_STAYS, 'th-bean')
    expect(m.stays.get('th-bean')?.undoOut).toBe(true)
    const closed = row({ closed: { how: 'acked', at: '2026-12-11T08:41:00.000Z', by: 'human' }, updatedAt: '2026-12-11T08:41:00.000Z' })
    const settled = settleStays(m, [closed], listed, true)
    expect(settled.stays.get('th-bean')?.row, 'the row before his press kept').toBe(before)
    expect(drawStays([closed], settled)![0], 'drawn as before his press').toBe(before)
    // The server took the Undo: the row open again is the card's own from then on.
    const open = row({ updatedAt: '2026-12-11T08:42:00.000Z' })
    const after = settleStays(settleStays(undoAnswered(settled, 'th-bean', 1_500), [open], listed, true), [open], listed, true)
    expect(after.stays.get('th-bean')?.ownClose).toBeUndefined()
    expect(drawStays([open], after)![0]).toBe(open)
  })
  it('a refused Undo puts the stay back as it stood before it: greyed, its press still taken, its time kept', () => {
    const greyed = stayAcked(NO_STAYS, row(), 1_000)
    const early = undoAtOnce(greyed, NO_STAYS, 'th-bean')
    const back = undoRefused(early, greyed, 'th-bean', 1_500)
    expect(back.stays.get('th-bean')).toBe(greyed.stays.get('th-bean'))
    expect([...back.presses]).toEqual([...greyed.presses])
    expect(back.deadline).toBe(greyed.deadline)
    // Nothing of another card's stay is touched.
    const other = stayAcked(early, row({ id: 'th-leek' }), 2_000)
    expect(undoRefused(other, greyed, 'th-bean', 2_500).stays.get('th-leek')).toBe(other.stays.get('th-leek'))
  })
})

describe('m5: his Acknowledge on a card his choice greyed', () => {
  it('says "Acknowledged" (no chose word), so the head counts it acknowledged, not handled', () => {
    const chose = stayChose(NO_STAYS, row(), 1_000, 'Chose Eight', true)
    expect(chose.stays.get('th-bean')?.said).toBe(true)
    const acked = stayAcked(chose, row(), 2_000)
    const s = acked.stays.get('th-bean')!
    expect(s.whole).toBe(true)
    expect(s.word, 'no word: counted acknowledged (ThreadGroupHead)').toBeUndefined()
    expect(s.said, 'his filed choice is still no news').toBe(true)
    expect(choseWordOf(acked, 'th-bean')).toBeUndefined()
  })
})
