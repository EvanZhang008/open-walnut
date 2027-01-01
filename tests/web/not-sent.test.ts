/** Words of his that did not go (not-sent.ts): kept beside the draft, counted by the bar over lighter cards, each gone to in turn (light-bar-lost.ts). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  get length() { return store.size }, key: (i: number) => [...store.keys()][i] ?? null,
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) },
})
const { allNotSent, forgetNotSent, moveNotSent, notSentWords, sayNotSent } = await import('../../web/src/components/org/not-sent')
const { boxReplyDraftKey, cardDraftKey, chatCardDraftKey, decisionDraftKey, goneWords, repliesIn, typedInCard } = await import('../../web/src/components/org/thread-box-draft')
const { moveBegun } = await import('../../web/src/components/org/words-begun')
const { claimFailedDraft, clearDraft, draftHolds, draftOriginOf, markDraftSent, onDraftKeys, unmarkDraftSent, writeDraft } = await import('../../web/src/utils/drafts')
const { nextLost, rowOfLost } = await import('../../web/src/components/org/light-bar-lost')

const T = 'th-000000000001', MESSAGE = 'tm-000000000001', card = cardDraftKey(T), reply = boxReplyDraftKey(T, MESSAGE)
const fail = (draft: string, words = 'Is it dry?', why = 'Not sent. Your words are still here.') => { sayNotSent(draft, T, why); writeDraft(draft, words) }
const drafts = () => allNotSent().map((x) => x.draft)
beforeEach(() => { for (const k of [...store.keys()]) clearDraft(k) })

describe('what is not sent', () => {
  it('is each field whose words wait after a send that did not go, and why', () => {
    fail(card); fail(reply, 'And the fence?')
    expect(drafts().sort()).toEqual([card, reply].sort())
    expect(allNotSent()[0]).toMatchObject({ thread: T, why: 'Not sent. Your words are still here.' })
  })
  it('is none of the words he only began', () => { writeDraft(card, 'Is it'); expect(drafts()).toEqual([]) })
  it('is over once they are sent, or dropped, or taken away elsewhere', () => {
    fail(card); forgetNotSent(card)
    expect(drafts()).toEqual([])
    fail(card); clearDraft(card)
    expect(drafts()).toEqual([])
  })
  it('goes with his words to the field they go to', () => {
    fail(reply); moveBegun(reply, card); writeDraft(card, 'Is it dry?'); clearDraft(reply)
    expect(drafts()).toEqual([card])
    moveNotSent(card, reply)
    expect(drafts(), 'nothing waits under the other').toEqual([])
  })
  it('is told to the card when the words come back, with no write that says so', () => {
    writeDraft(card, 'Is it dry?')
    const sent = draftOriginOf(card, 'Is it dry?'), mark = markDraftSent(card, 'Is it dry?')
    expect(draftHolds(card), 'on their way: nothing waits').toBe(false)
    const heard: boolean[] = [], stop = onDraftKeys(() => heard.push(draftHolds(card)))
    unmarkDraftSent(card, mark)
    claimFailedDraft(sent)
    stop()
    expect(heard.at(-1), 'refused: they wait again, and who asked is told').toBe(true)
  })
  it('leaves out the field of a chat card, which is in no list', () => { fail(chatCardDraftKey(T, '2026-01-01T00:00:00.000Z')); expect(drafts()).toEqual([]) })
  it('is no draft of its own to what draws his words', () => {
    const t = { id: T, messages: [{ id: MESSAGE }] } as never, box = { key: MESSAGE, messages: [{ id: MESSAGE }] }, asks = decisionDraftKey(T, { id: 'own', ask: 'Which tree?' })
    for (const k of [card, reply, asks]) sayNotSent(k, T, 'x')
    expect(repliesIn(t, [box])).toEqual([])
    expect(goneWords(T, [])).toEqual([])
    expect(typedInCard(t, [MESSAGE])).toBe(false)
  })
  it('says two words, or the reason it was given', () => {
    expect(['Not sent. Your words are still here.', 'Not sent. Try again.', 'Not sent: the thread was closed.'].map(notSentWords)).toEqual(['Not sent', 'Not sent', 'Not sent: the thread was closed.'])
  })
})

describe('the key that goes to them', () => {
  const of = (draft: string) => ({ draft, thread: T, why: 'x' }), lost = ['c', 'b', 'a'].map(of)
  const { document } = parseHTML('<section><div data-not-sent="a"></div><div data-copy><div data-not-sent="b"></div></div><div data-not-sent="b"></div></section>')
  for (const el of document.querySelectorAll('*')) (el as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [1]
  const root = document.querySelector('section') as unknown as Element
  it('goes down the page, then to those not drawn yet, and round again', () => {
    const went: Array<string | undefined> = []
    let last: string | null = null
    for (let i = 0; i < 4; i++) { last = nextLost(root, lost, last)?.lost.draft ?? null; went.push(last ?? undefined) }
    expect(went).toEqual(['a', 'b', 'c', 'a'])
    expect(nextLost(root, lost, 'b')?.el, 'one no card draws yet').toBeNull()
    expect(nextLost(root, [], null)).toBeNull()
  })
  it('finds the thread its own was merged into', () => {
    const rows = [{ id: 'other' }, { id: 'into', was: [T] }] as never
    expect([rowOfLost(rows, T), rowOfLost(rows, 'other'), rowOfLost(rows, 'gone')]).toEqual(['into', 'other', undefined])
  })
})
