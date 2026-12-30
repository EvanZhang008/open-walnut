/**
 * Every way a waiting question is stored, times every write that meets it
 * (a rule made for one stored shape can be wrong on another). After each write: the card asks the right
 * question, over its own explanation and no other's, or none where he wrote to it and has no answer; his unanswered words wait and the agent is told; and no word that stood
 * on the card or in a message is gone. Both stores, the card written as it was then. Invented garden data in a temp home.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-question-shapes'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { replyKeyOf } from '../../../src/core/org/thread-said.js'
import { unansweredOf } from '../../../src/core/org/thread-status5.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, SID = '5e55104a-0000-4000-8000-0000000b0a01'
const hex = (n: number) => n.toString(16).padStart(12, '0'), idOf = (i: number) => `th-${hex(i + 1)}`, hisOf = (i: number) => `tm-${hex(2 * i + 2)}`
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const ASK = 'Oak or pine?', OTHER = 'Nails or screws?', REWORDED = 'Which wood, then?', PICKS = ['The first', 'The second']
const WHY = 'Two posts of the fence are rotten.', MORE = 'Pine is half the price.', ANSWER = 'Oak lasts forty years.', RESULT = 'The gate is painted.'

const FIELDS = { 'its question stored': 'field', 'its question only in its text': 'text', 'its question nowhere in it': 'nowhere' } as const
const CARD = { 'the card names it': true, 'the card names none': false }
const FACE = { 'the face says the same': false, 'the face says more': true }
const IDS = { 'one id': ['ask-aaa', 'ask-aaa'], 'no id': [undefined, undefined], 'an id on the card alone': ['ask-aaa', undefined] } as const
const AT = { 'it waits': 'needs', 'left open at rest': 'answered', 'his words ended it': 'working' } as const
const each = <T,>(o: Record<string, T>) => Object.entries(o)
const SHAPES = each(FIELDS).flatMap(([a, stored]) => each(CARD).flatMap(([b, named]) => each(FACE).flatMap(([c, longer]) => each(IDS).flatMap(([d, ids]) => each(AT).map(([e, state]) => ({ name: [a, b, c, d, e].join(', '), stored, named, longer, ids, state }))))))

/** The card in that shape: what he decides by, his choices, and a question of his with no answer since. */
function card(s: (typeof SHAPES)[number], i: number): Raw {
  const at = ago(30), text = s.stored === 'text' ? `${WHY}\n\n${ASK}` : WHY, [onCard, onReply] = s.ids
  const done = { name: 'A1', id: `rp-${hex(2 * i + 1)}`, at: ago(59), filedAt: ago(59), kind: 'answer', text: 'The gate is fine.', from: 'answer', placed: true, by: BY, sid: SID, acted: { at: ago(58), how: 'ack' } }
  const ask = { name: 'A2', id: `rp-${hex(2 * i + 2)}`, at, filedAt: at, kind: 'ask', from: 'ask', text, placed: true, by: BY, sid: SID, options: PICKS, ...(s.stored === 'field' ? { ask: ASK } : {}), ...(onReply ? { askId: `${onReply}${hex(i).slice(-3)}` } : {}),
    ...(s.state === 'answered' ? { undecided: true, keptOpen: ago(29) } : s.state === 'working' ? { acted: { at: ago(20), how: 'reply' } } : {}) }
  return { id: idOf(i), title: 'Fence', titled: true, state: s.state, by: BY, tno: i + 1, createdAt: ago(90), updatedAt: at, needsAt: at, ...(s.named ? { ask: ASK } : {}), ...(onCard ? { askId: `${onCard}${hex(i).slice(-3)}` } : {}),
    ...(s.state === 'needs' ? { options: PICKS.map((label, i) => ({ id: `o${i}`, label })) } : {}), reply: s.longer ? `${text}\n\n${MORE}` : text, replyAt: at, reply_by: BY, reply_sid: SID,
    messages: [{ id: `tm-${hex(2 * i + 1)}`, at: ago(60), text: 'And the gate?', via: 'chat', req: 2 * i + 1, round: 'A', sid: SID, replies: [done, ask] }, { id: hisOf(i), at: ago(20), text: 'How long does oak last?', via: 'chat', req: 2 * i + 2, round: 'A', sid: SID, replies: [] }] }
}

/** The card the write is on. */
let ID = ''
const line = (more: string) => `<walnut-card thread="${ID}" needs="you" options="${PICKS.join('; ')}" kind="spending" why="It is a choice about the garden." latest="Fence: what to buy"${more}/>`
const ends = async (reply: string) => (await applyReplyCards({ task: { id: N, title: 'Fence', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(5), prevEndedAt: ago(15), turn: { after: ago(15), upTo: ago(5) } as never }).then((r) => [...r.notes, ...r.refused])).map((x) => x.reason).join('\n')
const op = async (patch: Raw) => { const places: string[] = []; await patchThread(N, ID, patch as never, BY, { sid: SID, host: '__local__' }, { author: true, placesOut: places }).catch((e: { code?: string; message: string }) => { if (e.code !== 'returned_ask') throw e; places.push(e.message) }); return places.join('\n') }
const types = async (text: string) => { await fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID } as never); return '' }
const asking = { state: 'needs', user_kind: 'spending', user_kind_why: 'It is a choice about the garden.' }
/** `again`: the same question, nothing said to him. `reworded`: so too, in other words. `other`: another one, nothing said. `answers`: he is answered. `past`: the card stops asking, or says something else. `his`: he answers it himself. */
const WRITES: Array<[string, 'again' | 'reworded' | 'other' | 'answers' | 'past' | 'his', () => Promise<string>]> = [
  ['a line with its question', 'again', () => ends(line(` ask="${ASK}"`))],
  ['a line that says decision="same"', 'again', () => ends(line(' decision="same"'))],
  ['a line with both', 'again', () => ends(line(` ask="${ASK}" decision="same"`))],
  ['a line under its question in bold', 'again', () => ends(`**${ASK}**\n\n${line(` ask="${ASK}"`)}`)],
  ['a line with no ask= under its question in bold', 'again', () => ends(`**${ASK}**\n\n${line('')}`)],
  ['a line that says decision="same" under its question in bold', 'again', () => ends(`**${ASK}**\n\n${line(' decision="same"')}`)],
  ['a line that puts it in other words, those in bold, and says decision="same"', 'reworded', () => ends(`**${REWORDED}**\n\n${line(` ask="${REWORDED}" decision="same"`)}`)],
  ['a thread_update with its question', 'again', () => op({ ...asking, ask: ASK, options: PICKS.map((label) => ({ label })) })],
  ['a line with another question', 'other', () => ends(line(` ask="${OTHER}"`))],
  ['a line under another question in bold', 'other', () => ends(`**${OTHER}**\n\n${line(` ask="${OTHER}"`)}`)],
  ['a thread_update with another question', 'other', () => op({ ...asking, ask: OTHER, options: PICKS.map((label) => ({ label })) })],
  ['a line that answers him and asks again', 'answers', () => ends(`${ANSWER}\n\n${line(` ask="${ASK}"`)}`)],
  ['a thread_update that asks again with other words', 'past', () => op({ ...asking, ask: ASK, reply: ANSWER, options: PICKS.map((label) => ({ label })) })],
  ['a result', 'past', () => op({ state: 'answered', reply: RESULT })],
  ['a word of progress', 'past', () => op({ state: 'working', reply: 'I am at the gate.' })],
  ['a card line with a result', 'past', () => ends(`${RESULT}\n\n<walnut-card thread="${ID}" state="done" latest="Gate painted"/>`)],
  ['a card line with progress', 'past', () => ends(`I am at the gate.\n\n<walnut-card thread="${ID}" state="wip" latest="At the gate"/>`)],
  ['his pick', 'his', () => types(PICKS[0]!)],
  ['his own words', 'his', () => types('Take steel posts, please.')],
]

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); setAnswerBeforeAsk(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const put = async (threads: Raw[]) => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    closeThreadsDb(); _resetThreadsBackendForTesting(false); resetHeldCards(); resetToldRefusals()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }

  it.each(WRITES)('%s, over a question stored in every shape', async (_how, does, write) => {
    const wrong: string[] = []
    // Every shape on the database, which runs live; every eleventh on the files.
    const shapes = onDb ? SHAPES : SHAPES.filter((_, k) => k % 11 === 0)
    for (const [i, s] of shapes.entries()) {
      // A few cards to a node: each write reads all of them.
      if (i % 12 === 0) await put(shapes.slice(i, i + 12).map((x, k) => card(x, i + k)))
      ID = idOf(i); const HIS = hisOf(i)
      const told = await write()
      const t = (await readThreads(N)).threads.find((x) => x.id === ID)! as Raw, face = descriptionOf(t as never) ?? ''
      const all = [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]), open = all.filter((r) => r.kind === 'ask' && !r.acted), waits = unansweredOf(t as never).includes(HIS)
      const is = (what: string, ok: boolean) => { if (!ok) wrong.push(`${s.name}: ${what}`) }
      for (const w of [WHY, ...(s.longer ? [MORE] : [])]) is(`lost "${w}"`, all.some((r) => r.text.includes(w)))
      is('an explanation came back unread as a message', !all.some((r) => r.kind !== 'ask' && !r.acted && r.text.includes(WHY)))
      if (does === 'past' || does === 'his') continue
      // He wrote to it, and that has no answer: nothing is put to him, and the refusal says what he wrote. (A question no field keeps and the line does not name is no question.)
      if (s.state === 'working' && does !== 'answers' && !(s.stored === 'nowhere' && !s.named && /no ask=|decision="same" under/.test(_how))) { is(`asks "${t.ask}" over his words`, t.state === 'working' && open.length === 0 && waits); is('the refusal does not quote him', told.includes('Not put to him') && told.includes('How long does oak last?')); continue }
      // A question no field keeps, in its text or not: put again it is known by the agent's word alone, else it is another one.
      const unknown = s.stored !== 'field' && !s.named, kind = does === 'again' && unknown && !_how.includes('decision') && !_how.includes('both') ? 'other' : does
      is(`asks "${t.ask}" (${t.state})`, t.state === 'needs' && (t.ask === (does === 'other' ? OTHER : ASK) || (does === 'reworded' && t.ask === REWORDED) || (/decision|no ask/.test(_how) && s.stored !== 'field' && !s.named)))
      // One no field and no text keeps is known by nothing but the agent's word, and a line with no ask= puts its own title: both wait, as another question does.
      const beside = s.state !== 'working' && (does === 'other' || (unknown && !/decision|both/.test(_how) && (s.stored === 'nowhere' || _how.includes('no ask='))))
      is(`${open.length} open questions`, open.length === (beside ? 2 : 1))
      if (kind === 'answers') { is('his answered words wait', !waits); is('the answer is not over it', face.includes(ANSWER)); continue }
      // No ask=, and nothing stored is that question: words in bold are words like any other, and none is judged to be a question.
      if (unknown && _how.includes('in bold') && /decision|no ask/.test(_how)) continue
      is('his words read as answered', waits)
      is('the agent is not told of them', told.includes(HIS))
      if (kind === 'again' || kind === 'reworded') is(`explanation lost over it: "${face}"`, [WHY, ...(s.longer ? [MORE] : [])].every((w) => face.includes(w) && open.some((r) => r.text.includes(w))))
      else { is(`the older explanation over it: "${face}"`, !face.includes(WHY) && !open.some((r) => r.askId === t.askId && r.text.includes(WHY))); is('the agent is not told it stands bare', told.includes('no words under it')) }
    }
    if (process.env.SHOW_WRONG) for (const w of wrong) console.log(`WRONG|${_name}|${_how}|${w}`)
    expect(wrong).toEqual([])
  }, 180_000)

  // Two questions open on one card: the one the card asks, and another. A write joins the card to its own alone.
  const NAILS = 'Nails hold better in wet wood.', NAILS_ASK = 'Nails or screws for the rail?', two = (more: { onCard?: Raw; own?: Raw; other?: Raw; otherOn?: Raw }): Raw => {
    const t = card({ name: '', stored: 'field', named: true, longer: false, ids: ['ask-aaa', 'ask-aaa'], state: 'needs' }, 0)
    const own = t.messages[0].replies[1], other = { ...own, name: 'B1', id: `rp-${hex(900)}`, at: ago(25), filedAt: ago(25), text: NAILS, options: ['Nails', 'Screws'], ask: undefined, askId: undefined, undecided: true, keptOpen: ago(24), ...more.other }
    Object.assign(own, { undecided: true, keptOpen: ago(24) }, more.own); Object.assign(t, more.onCard)
    t.messages[1] = { ...t.messages[1], at: ago(26), replies: [other], ...more.otherOn }
    return t
  }
  const none = { ask: undefined, askId: undefined }
  describe.each<[string, Raw]>([
    ['the other names nothing', two({})],
    ['the card has no id', two({ onCard: { askId: undefined }, own: { askId: undefined } })],
    ['the card names no question', two({ onCard: { ask: undefined } })],
    ['the other came by a merge', two({ otherOn: { mergedFrom: { id: 'th-00000000beef', title: 'Shed' } } })],
    ['the other is another task\'s', two({ otherOn: { reqNode: 'shed-b' } })],
    ['neither message says which it is', two({ own: none })],
    ['the other has an id of its own', two({ other: { ask: NAILS_ASK, askId: 'ask-bbb1' } })],
    ['the other has a question and no id', two({ other: { ask: NAILS_ASK } })],
    ['the other has no mark that it was left open', two({ other: { ask: NAILS_ASK, undecided: undefined, keptOpen: undefined } })],
    ['the other has an id and no mark', two({ other: { ask: NAILS_ASK, askId: 'ask-bbb1', undecided: undefined, keptOpen: undefined } })],
    ['neither has a mark or an id', two({ onCard: { askId: undefined }, own: { askId: undefined, undecided: undefined, keptOpen: undefined }, other: { ask: NAILS_ASK, undecided: undefined, keptOpen: undefined } })],
  ])('two questions open, %s', (_shape, made) => {
    it.each([
      ['a new latest line', () => op({ latest: 'At the shop' })],
      ['a result', () => op({ state: 'answered', reply: RESULT })],
      ['the question put again', () => ends(line(` ask="${ASK}"`))],
      ['the question put again with new words', () => ends(`${MORE}\n\n${line(` ask="${ASK}"`)}`)],
      ['the question put again with new words by a thread_update', () => op({ ...asking, ask: ASK, reply: MORE, options: PICKS.map((label) => ({ label })) })],
      ['his pick of the card\'s own', async () => { await op({ latest: 'At the shop' }); await types(PICKS[0]!) }],
    // What his own pick ends on a card whose other question has no mark is the settling rule's to say, not a write's.
    ].filter(([how]) => made.messages[1].replies[0].undecided || !String(how).startsWith('his pick')) as Array<[string, () => Promise<unknown>]>)('%s takes nothing from the other', async (_how, write) => {
      ID = idOf(0); await put([structuredClone(made)]); await write()
      const t = (await readThreads(N)).threads[0]! as Raw, all = [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[])
      const other = all.filter((r) => r.text.includes(NAILS))
      expect(other).toHaveLength(1)
      expect(other[0]!.ask ?? '', 'it was given the card\'s question').not.toBe(ASK)
      expect(other[0]!.acted, 'it waits no more').toBeUndefined()
      expect(all.filter((r) => r.kind === 'ask' && r.text.includes(WHY) && !r.text.includes(NAILS)).length).toBeGreaterThan(0)
    })
  })

  // A face that says more than its question's message: the message's words to the letter and an older note under them, as cards before 2026-12-28 keep one
  // (cut to 400 characters, whole beside it in `replyEarlier` or not); or other words from its middle on. No write may leave a sentence of it nowhere; one the
  // cut ended is held where its words stand, whole in the older message.
  const S = (n: string, k: number) => Array.from({ length: k }, (_, i) => `The ${n} of row ${i + 1} wants two buckets of water.`)
  const OLD = S('bean', 14).join(' '), CUT = `${OLD.slice(0, 399).trimEnd()}\u2026`, NOTE = S('leek', 3).join(' '), HEAD = `${WHY} ${S('post', 9).join(' ')}`
  const under = (note: string) => `${HEAD}\n\n**Earlier on this card:** ${note}`
  const faced = (reply: string, more: Raw = {}, old?: string, asked: Raw = {}): Raw => {
    const t = card({ name: '', stored: 'field', named: true, longer: false, ids: ['ask-aaa', 'ask-aaa'], state: 'needs' }, 0), rs = t.messages[0].replies
    Object.assign(rs[1], { text: HEAD }, asked); if (old) rs[0].text = old
    return Object.assign(t, { reply }, more)
  }
  const sentences = (x: string) => x.replace(/\*\*Earlier on this card:\*\*/g, '\n').split(/(?<=[.?!\u2026])\s+/).map((w) => w.trim()).filter((w) => w.length >= 12)
  it.each(([
    ['a note that stands nowhere else', faced(under(NOTE))],
    ['a cut note, its message whole on the card', faced(under(CUT), {}, OLD)],
    ['a cut note, whole nowhere', faced(under(CUT))],
    ['a cut note, whole beside it', faced(under(CUT), { replyWhole: HEAD, replyEarlier: OLD, replyKey: replyKeyOf(under(CUT)) })],
    ['a cut note, the same beside it', faced(under(CUT), { replyEarlier: CUT, replyKey: replyKeyOf(under(CUT)) })],
    ['a note, the same beside it', faced(under(NOTE), { replyEarlier: NOTE, replyKey: replyKeyOf(under(NOTE)) })],
    ['a note beside it alone', faced(HEAD, { replyEarlier: NOTE, replyKey: replyKeyOf(HEAD) })],
    ['more words in the same paragraph', faced(`${HEAD} ${NOTE}`)],
    ['more words on the next line', faced(`${HEAD}\n${NOTE}`)],
    ['more words under them', faced(`${HEAD}\n\n${NOTE}`)],
    ['other words from the middle on, its message newer', faced(`${HEAD} ${NOTE}`, {}, undefined, { text: `${HEAD} ${S('pea', 3).join(' ')}`, at: ago(25), filedAt: ago(25) })],
    ['a cut note, its message newer and with the note whole', faced(under(CUT), {}, undefined, { text: under(OLD), at: ago(25), filedAt: ago(25) })],
    ['a cut note, its message newer and with another', faced(under(CUT), {}, undefined, { text: under(S('pea', 3).join(' ')), at: ago(25), filedAt: ago(25) })],
  ] as Array<[string, Raw]>).filter((_, k) => onDb || k % 3 === 0))('a face that says more than its message (%s) loses no sentence to any write', async (_shape, made) => {
    ID = idOf(0); const lost: string[] = []
    for (const [how, , write] of WRITES) {
      await put([structuredClone(made)]); await write()
      const t = (await readThreads(N)).threads[0]! as Raw, all = [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]), held = [descriptionOf(t as never) ?? '', t.replyEarlier ?? '', ...all.map((r) => r.text)].map((x) => x.replace(/\s+/g, ' '))
      for (const w of new Set([made.reply, made.replyEarlier ?? '', ...made.messages[0].replies.map((r: Raw) => r.text)].flatMap(sentences))) if (!held.some((x) => x.includes(w.replace(/\u2026$/, '')))) lost.push(`${how}: ${w}`)
    }
    if (process.env.SHOW_WRONG) for (const w of lost) console.log(`LOST|${_name}|${_shape}|${w}`)
    expect(lost).toEqual([])
  }, 60_000)

  it.each(['letter', 'choice'] as const)('a card line with more words over the question of a live %s leaves its buttons, its id and its message', async (kind) => {
    const t = card({ name: '', stored: 'field', named: true, longer: false, ids: ['ask-aaa', 'ask-aaa'], state: 'needs' }, 0), id = kind === 'letter' ? 'lt-1' : 'hedge'
    Object.assign(t, { askId: id, [kind]: kind === 'letter' ? { id, task: N, options: PICKS.map((label, i) => ({ id: `o${i}`, label })) } : { id, board: N, options: PICKS.map((label, i) => ({ value: `o${i}`, label })) } }); t.messages[0].replies[1].askId = id; ID = idOf(0)
    await put([t]); await ends(`The first costs more.\n\n${line(` ask="${ASK}"`)}`)
    const now = (await readThreads(N)).threads[0]! as Raw, asks = [now.opener, ...now.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]).filter((r) => r.kind === 'ask')
    expect([now.askId, now.ask, !!now[kind] && !now[kind].done && !now[kind].off]).toEqual([id, ASK, true])
    expect(asks.map((r) => [r.text.includes(WHY), r.acted])).toEqual([[true, undefined]])
  })

  it('what each choice leads to, kept on the card alone, is not lost when the question is put again', async () => {
    const t = card({ name: '', stored: 'field', named: true, longer: false, ids: ['ask-aaa', 'ask-aaa'], state: 'needs' }, 0)
    t.options = PICKS.map((label, i) => ({ id: `o${i}`, label, detail: `It takes ${i + 4} evenings.` })); ID = idOf(0)
    for (const write of [() => ends(`${ANSWER}\n\n${line(` ask="${ASK}"`)}`), () => ends(line(` ask="${OTHER}"`)), () => op({ ...asking, ask: ASK, reply: ANSWER, options: PICKS.map((label) => ({ label })) }), () => op({ state: 'answered', reply: RESULT })]) {
      await put([structuredClone(t)]); await write()
      const now = JSON.stringify((await readThreads(N)).threads[0])
      expect([4, 5].filter((n) => !now.includes(`It takes ${n} evenings.`))).toEqual([])
    }
  })
})
