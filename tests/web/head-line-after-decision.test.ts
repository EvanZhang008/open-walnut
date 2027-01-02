/**
 * The line under a card's title never asks for something already decided: a request to pick a day must not stay there once
 * the day is picked. The node's line stands until he decides, and again once the node writes one after that
 * (src/core/org/thread-line-over.ts); in between the card says what he chose, or, where he answered in words, its next words of its own.
 */
import { describe, expect, it } from 'vitest'
import { updateThread, type OrgThread } from '../../src/core/org/threads-model'
import { planThreadWrites } from '../../src/core/sessions/status-threads'
import { lastAnswerOf } from '../../web/src/components/org/last-answer'
import { endedOf, endedWord } from '../../web/src/components/org/decision-ended'
import { headTldrOf, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'

const at = (h: number) => new Date(Date.UTC(2026, 11, 20, 0, h * 60)).toISOString()
const NOTHING = [] as unknown as CardDrawn
const ABOUT = 'Order the plants in as few trips as we can.'
const thread = (acted: object | null, more: object = {}): HeadThread => ({
  id: 'th-cart', title: 'The plant order', state: acted ? 'answered' : 'needs', latest: 'Pick a day for the cart', latest_at: at(8), description: ABOUT,
  ...(acted ? {} : { ask: 'Which day does the cart come?' }),
  messages: [{ id: 'm1', at: at(7), text: 'order the plants', replies: [{ name: 'A1', kind: 'ask', from: 'ask', at: at(8), filedAt: at(8), text: 'The cart is free on two days.', ask: 'Which day does the cart come?', ...(acted ? { acted } : {}) }] }],
  ...more,
}) as never
const line = (t: HeadThread) => headTldrOf(t, { drawn: NOTHING })

describe('the line under a card\'s title', () => {
  it('is the node\'s own while the question waits', () => expect(line(thread(null))).toBe('Pick a day for the cart'))
  it('says what he chose once he has', () => {
    const acted = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }
    expect(line(thread(acted))).toBe('Chose On Monday')
    expect(line(thread(acted, { latest_at: undefined })), 'a line whose time is not known stands as it did').toBe('Pick a day for the cart')
    expect(line(thread(acted, { latest: undefined, latest_at: undefined, description: undefined })), 'never a title alone').toBe('Chose On Monday')
    expect(line(thread(acted, { state: 'needs', ask: 'Who opens the gate?' })), 'the next question is in its own box').toBe('Chose On Monday')
  })
  it('says it of a choice stored before the thread kept which one: his message names it, so a redraw does not read a bare "Replied"', () => {
    const old = (words: string) => {
      const t = thread({ how: 'choice', at: at(9) }, { status5: { ended: { 'rp-1': 'replied' } } }) as never as { messages: Array<{ replies?: object[] }> }
      t.messages[0]!.replies = t.messages[0]!.replies!.map((r) => ({ ...r, options: ['On Monday', 'On Tuesday'] }))
      t.messages.push({ id: 'm2', at: at(9), text: words, via: 'thread' } as never)
      return t as never as Parameters<typeof endedOf>[0]
    }
    const says = (t: ReturnType<typeof old>) => endedWord(endedOf(t, 'rp-1', (t.messages[0] as never as { replies: never[] }).replies[0])!)
    expect(says(old('On Monday'))).toBe('Replied (Chose On Monday)')
    expect(line(old('On Monday') as never)).toBe('Chose On Monday')
    expect(says(old('Let us ask the gardener first')), 'words that name none of them pick none').toBe('Replied')
  })
  it('put twice in other words, his choice is said under the wording he pressed alone', () => {
    const ask = (name: string, id: string, options: string[], more: object = {}) => ({ name, id, kind: 'ask', from: 'ask', at: at(8), filedAt: at(8), askId: 'ask-cart', text: `The cart, ${name}.`, ask: `Which day, ${name}?`, options, ...more })
    const older = ask('A1', 'rp-1', ['On Monday', 'On Tuesday'], { acted: { how: 'legacy', at: at(8) } }), newer = ask('A2', 'rp-2', ['On Friday', 'On Tuesday'], { at: at(8.5), replaces: 'A1', acted: { how: 'choice', at: at(9), pick: { id: 'o1', label: 'On Friday' } } })
    for (const twice of [[older, newer], [older, (({ replaces: _r, ...x }) => x)(newer as typeof newer & { replaces?: string })]]) {
      const t = thread(null, { state: 'answered', status5: { ended: { 'rp-1': 'replied', 'rp-2': 'replied' } } }) as never as Parameters<typeof endedOf>[0]
      ;(t.messages[0] as never as { replies: object[] }).replies = twice
      expect(twice.map((r, i) => endedWord(endedOf(t, `rp-${i + 1}`, r as never)!))).toEqual(['Replied', 'Replied (Chose On Friday)'])
    }
  })
  it('asks him nothing he has answered in his own words', () => {
    const acted = { how: 'reply', at: at(9), ended: true }
    expect(line(thread(acted))).toBe(ABOUT)
    expect(line(thread(acted, { description: undefined, ask: 'Which day does the cart come?' })), 'nor by the question the thread still keeps').toBeNull()
  })
  it('never says what he chose, nor that he replied, for an answer that did not reach the agent', () => {
    const lost = { lost: { at: at(9), word: 'Not delivered' } }, chose = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }
    expect(line(thread(chose, lost)), 'the line it had while the question waited').toBe('Pick a day for the cart')
    expect(line(thread(chose, { ...lost, latest: undefined, latest_at: undefined })), 'nor with no line of the node').toBe(ABOUT)
    expect(line(thread({ how: 'choice', at: at(10), pick: { label: 'On Monday' } }, lost)), 'an answer of another time arrived').toBe('Chose On Monday')
    const says = (acted: object, more: object = {}) => {
      const t = thread(acted, { status5: { ended: { 'rp-1': 'replied' } }, ...more }) as never as Parameters<typeof endedOf>[0]
      return endedWord(endedOf(t, 'rp-1', t.messages[0]!.replies![0] as never)!)
    }
    expect(says(chose)).toBe('Replied (Chose On Monday)')
    expect(says(chose, lost)).toBe('Not delivered')
    expect(says({ how: 'reply', at: at(9), ended: true }, lost), 'words of his own too').toBe('Not delivered')
  })
  it('on a lighter card says it over the question\'s explanation too, in the words of every line his answer folds to, until the node writes anew', () => {
    const WHY = 'Monday is dry, and Tuesday costs less.', none = { latest: undefined, latest_at: undefined, reply: WHY, replyAt: at(8) }
    const his = (text: string, more: object = {}) => ({ id: 'm2', at: at(9), text, via: 'thread', ...more })
    const folded = (acted: object | null, said: object[] = [], more: object = {}, when = at(8)) => {
      const t = thread(acted, { ...none, ...more }) as never as OrgThread
      t.messages.push(...said as never[])
      return headTldrOf(t as never, { drawn: NOTHING, desc: { at: when }, answer: lastAnswerOf(t as never) })
    }
    const chose = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }, words = { how: 'reply', at: at(9), ended: true }
    expect(folded(null)).toBe('Which day does the cart come?')
    expect(folded(chose)).toBe('Chose On Monday')
    expect(folded(chose, [his('On Monday')])).toBe('Chose On Monday')
    expect(folded(chose, [his('On Monday. Before noon please')])).toBe('Chose On Monday: Before noon please')
    expect(folded(words, [his('Ask the gardener first')]), 'his own words').toBe('Replied: Ask the gardener first')
    expect(folded(chose, [], { latest: 'Pick a day for the van', latest_at: at(8) })).toBe('Chose On Monday')
    expect(folded(chose, [], { latest: 'Monday is dry' }), 'nor over a line whose time is not known').toBe('Chose On Monday')
    expect(folded(chose, [], { latest: 'Two vans, 40 plants', latest_at: at(7) }), 'nor one from before the question').toBe('Chose On Monday')
    expect(folded(chose, [], { state: 'needs', ask: 'Who opens the gate?' }), 'it asks him again').toBe('Who opens the gate?')
    expect(folded(chose, [], { reply: 'The van is booked.', replyAt: at(10) }, at(10)), 'words of now').toBe('The van is booked.')
    expect(folded(chose, [], { latest: 'The van comes on Monday', latest_at: at(10) }), 'a line of now').toBe('The van comes on Monday')
    expect(folded(chose, [], { lost: { at: at(9), word: 'Not delivered' } }), 'it did not reach the agent').toBe(WHY)
    expect(headTldrOf(thread(chose, none), { drawn: NOTHING, desc: { at: at(8) } }), 'today\'s card as it was').toBe(WHY)
  })
  it('is the node\'s own again once it writes one after his decision', () => {
    expect(line(thread({ how: 'choice', at: at(9) }, { latest: 'The cart comes on Monday', latest_at: at(10) }))).toBe('The cart comes on Monday')
  })
  it('stays as it was when he only acknowledged', () => {
    const read = thread(null, { state: 'answered', ask: undefined }) as { messages: Array<{ replies: object[] }> }
    read.messages[0]!.replies = [{ name: 'A1', kind: 'answer', at: at(8), text: 'Done.', acted: { how: 'ack', at: at(9) } }]
    expect(line(read as never)).toBe('Pick a day for the cart')
  })
})

/** The node writes `patch` on `t` at hour `h`, through the store's own write. */
const write = (t: unknown, patch: object, h: number) => updateThread({ version: 1, taskId: 'node', threads: [{ createdAt: at(6), ...(t as object) }] } as never, 'th-cart', patch as never, 'task:node', at(h)).file.threads[0] as OrgThread
const stored = (t: OrgThread) => line({ ...t } as never)
const CHOSE = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }
const WORDS = { reply: 'The cart is booked for Monday at nine.', state: 'answered' }

describe('what the node wrote stays in the store, and the page alone judges it', () => {
  it('its next words take no line off, and the card still says what he chose, not what he has decided', () => {
    const t = write(thread(CHOSE), WORDS, 10)
    expect(t.latest).toBe('Pick a day for the cart')
    expect(stored(t)).toBe('Chose On Monday')
    expect(stored(write(t, { reply: 'The cart is on its way.', state: 'answered' }, 11)), 'nor after more of them').toBe('Chose On Monday')
  })
  it('a line from before the question was asked says what the thread is, and stands', () => {
    const about = { latest: 'Two carts, 40 plants, all labelled', latest_at: at(7) }
    expect(line(thread(CHOSE, about))).toBe(about.latest)
    const t = write(thread(CHOSE, about), WORDS, 10)
    expect([t.latest, stored(t)]).toEqual([about.latest, about.latest])
  })
  it('the same line said again after his decision is of now', () => {
    const again = write(thread(CHOSE), { latest: 'Pick a day for the cart' }, 10)
    expect([again.latest_at, stored(again)]).toEqual([at(10), 'Pick a day for the cart'])
    expect(again.updatedAt, 'and is no news: his list does not re-sort').toBe((thread(CHOSE) as { updatedAt?: string }).updatedAt)
    const spoke = write(again, WORDS, 11)
    expect([spoke.latest, stored(spoke)]).toEqual(['Pick a day for the cart', 'Pick a day for the cart'])
    expect(stored(write(thread(CHOSE), { ...WORDS, latest: 'Pick a day for the cart' }, 10)), 'with its new words in one write').toBe('Pick a day for the cart')
    expect(write(thread(null), { latest: 'Pick a day for the cart' }, 10).latest_at, 'said again while the question waits, it keeps its time').toBe(at(8))
  })
  it('a card line that says it again carries it, with new words or alone', () => {
    const say = (t: unknown, progress?: string) => {
      const f = { version: 1, taskId: 'node', threads: [{ createdAt: at(6), ...(t as object) }] } as never
      try { return planThreadWrites(f, [{ id: 'th-cart', state: 'answered', latest: 'Pick a day for the cart', ...(progress ? { progress } : {}) }] as never, [], {}).writes.map((w) => (w.patch as { latest?: string }).latest) } finally { }
    }
    expect(say(thread(CHOSE), WORDS.reply)).toEqual(['Pick a day for the cart'])
    expect(say(thread(CHOSE, { reply: WORDS.reply, replyAt: at(9), reply_by: 'task:node' }))).toEqual(['Pick a day for the cart'])
    expect(say(thread(CHOSE, { latest_at: at(10) }), WORDS.reply), 'one of now is not written again').toEqual([undefined])
  })
  it('an update while the question waits takes the time off the line, not the answer to when it was said', () => {
    const waits = write(thread(null), { reply: 'Both days are still free.', state: 'needs', ask: 'Which day does the cart come?' }, 8.5)
    expect([waits.latest_at, waits.latest]).toEqual([undefined, 'Pick a day for the cart'])
    const decided = { ...waits, state: 'answered', ask: undefined, messages: (thread(CHOSE) as { messages: unknown }).messages }
    expect(line(decided as never)).toBe('Chose On Monday')
  })
  it('one of a thread with nothing decided stands', () => {
    const t = write({ ...thread(null), state: 'answered', ask: undefined, messages: [{ id: 'm1', at: at(7), text: 'order the plants' }] }, WORDS, 10)
    expect([t.latest, stored(t)]).toEqual(['Pick a day for the cart', 'Pick a day for the cart'])
  })
})
