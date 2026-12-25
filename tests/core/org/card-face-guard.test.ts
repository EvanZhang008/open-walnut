/**
 * Class guard: the face the card read (card-full.ts answeredFace) holds every drawn field of the web
 * card that carries words (2026-12-03: "your two sentences" were rows the card drew, a short name was
 * spelled out in a title the card drew, and the model was given neither). Found from the source of the
 * components that draw a thread's card: each field they read of the thread (`t.x`), of his messages
 * (`m.x`), of an entry (`e.x`), of a holding row (`h.x`) and of the parent line (`line.x`) is either
 * carried by a part of the face (named, and the part must exist), or cannot explain a referent (an id,
 * a time, a flag, a count), or is words the face does not carry yet, each with its reason. A new drawn
 * field fails here until it is classed; a class that no source reads any more fails too.
 * One builder: no other code builds the face of an answered card or reads it with its rules.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-face-guard'))

import { answeredFace } from '../../../src/core/org/card-full.js'
import { cardFaceText, threadFace } from '../../../src/core/org/card-whole.js'
import { relatedOf } from '../../../src/core/org/card-face.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { PARENT_LABEL } from '../../../src/core/org/thread-card-words.js'

const REPO = path.resolve(__dirname, '../../..')
const read = (p: string) => fs.readFileSync(path.join(REPO, p), 'utf8')
const WEB = 'web/src/components/org/'

/**
 * The components that draw a thread's words, found from the source: every component of the org folder
 * that reads the API's thread type. The variables that hold a thread's data are the ones annotated with
 * its type (`t: OrgThread`, `m: OrgThreadMessage`), and the entry, holding row and parent line of the files
 * that name those types (`e`, `h`, `line`).
 */
function cardComponents(): Array<{ file: string; vars: string[] }> {
  return fs.readdirSync(path.join(REPO, WEB)).filter((f) => f.endsWith('.tsx')).flatMap((f) => {
    const s = read(`${WEB}${f}`)
    if (!/from '@\/api\/org-threads'/.test(s)) return []
    const vars = new Set([...s.matchAll(/\b(\w+)\??: (?:readonly )?(?:OrgThread|OrgThreadMessage)\b(?!\[\])/g)].map((m) => m[1]!))
    if (/CardEntry/.test(s)) vars.add('e')
    if (/ThreadExchange/.test(s)) vars.add('h')
    if (/\bParentLine\b/.test(s)) vars.add('line')
    return [{ file: `${WEB}${f}`, vars: [...vars] }]
  })
}
/** Methods of strings and arrays: a local named like a variable above is no thread. */
const BUILT_IN = new Set(['length', 'slice', 'map', 'filter', 'some', 'every', 'join', 'trim', 'find', 'includes', 'startsWith', 'replace', 'split'])

/** Words the face carries: the part of the face (a label cardFaceText writes) that holds them; a case below fills each. */
const CARRIED: Record<string, string> = {
  't.title': 'Title: ',
  't.ask': 'Question: ',
  't.options': 'Buttons:',
  't.reply': 'Summary:',
  't.opener': 'Summary:',
  't.follows': 'Asks again about: ',
  't.movedFrom': 'Moved here from: ',
  'line.title': 'Parent: ',
  'm.text': 'His messages (rows on the card):',
  'm.about': 'His messages (rows on the card):',
  'h.messages': 'His messages (rows on the card):',
  'e.text': 'Summary:',
  'e.earlier': 'Earlier (older words, written before the summary):',
}

/** Fields that cannot explain a referent: ids, times, flags, counts, fixed labels. */
const CANNOT_EXPLAIN = new Set([
  // `t.needsAt` and `t.reportAsk`: when his decision was asked (ThreadDecisionOnly.tsx compares the times), never words; a task's own ask reaches the face through askFaceIn.
  't.needsAt', 't.reportAsk',
  't.id', 't.closed', 't.owner', 't.watched', 't.updatedAt', 't.state', 't.snoozed', 't.ackedAt',
  // A merged record is drawn as one quiet line, never as a card (and never read: a read needs it open).
  't.mergedInto',
  // Where a thread hangs is said by its parent line (line.title); what can be undone is a fixed label with who did it and a thread by its title.
  't.branchOf', 't.undoable',
  // Only its length is read (the Split out button and the count line), never its words.
  't.messages',
  // A thread of a task below (PoppedThreadCard, thread-fold): its ids and flags (`carries` is read by
  // thread-card-ack.ts poppedCardAck, the one rule of the card's Acknowledge, not by a component).
  't.ask_id', 't.can_answer_now',
  // Who wrote last, as an id (`task:<id>`): its line is a fixed label with that task's title, and a task named by its
  // title is never a gap (card-full-rules.ts OWN_PARTS).
  't.by', 't.reply_by',
  // His pictures are paths (a message of only a picture reads "A picture" in the face); times; the send state.
  'm.id', 'm.via', 'm.images', 'm.at', 'm.delivery',
  // The Request card (RequestCard.tsx): the number of his question and the ids of the ones it was joined to or taken out of.
  'm.req', 'm.sameAs', 'm.apartFrom',
  // The row of a card he acted on (useAckStay.tsx): its id says which group it is listed in, and is not drawn.
  'row.id',
  // `e.ackId`: read by thread-card-ack.ts entryAckDrawn and ackSeenOfEntry, the one rule of the Acknowledge.
  'e.kind', 'e.at', 'e.key', 'e.described', 'e.exchange',
  'h.n', 'line.id',
  // The Follow up box compares the card's holder with the node it is on (an id): its line names that task by its title.
  'cardOwner.task_id',
])

/**
 * Drawn words the face does not carry, each with why that is so for now. Counts only fall: a field
 * moves to CARRIED when its words reach the face.
 */
const NOT_CARRIED: Record<string, string> = {
  't.movedTo': 'drawn on a closed card only; a read needs the card open (card-full.ts putsInSight)',
  't.askedIn': 'a read-time projection the stored thread never carries, so no face can hold it: the card draws the title of the task it was asked in, in place of its body',
  't.heldAsk': 'a read-time projection the stored thread never carries (the ask face reads such a card by its stored words); the held ask is the card\'s own question, which the ask face holds as its question and summary',
  't.tasks': 'chips of the tasks it names, titled from the task store: a name by id, as "a task named by its title" is never a gap',
  't.letter': 'a decision letter is read at its own door with its own face (card-whole.ts door letter)',
  't.choice': 'a Board choice is read at its own door with its own face (card-whole.ts door choice)',
  't.awaits': 'drawn on an acknowledged card only (ThreadKnown), which no read touches',
  'e.previous': 'what the card said before an answer, folded under it: older words, which the "Earlier" rule says are never a gap',
  'h.answer': 'holding words from a line still at work (isInterim): no result, nothing a summary leans on',
}

function drawnFields(): Map<string, string> {
  const out = new Map<string, string>()
  for (const { file, vars } of cardComponents()) {
    const s = read(file)
    for (const v of vars) {
      for (const m of s.matchAll(new RegExp(`(?<![\\w.])${v}\\.([A-Za-z_]\\w*)`, 'g'))) if (!BUILT_IN.has(m[1]!)) out.set(`${v}.${m[1]}`, file)
    }
  }
  return out
}

/** A thread with an answered, unread exchange of his, in the shape the web card draws as rows. */
const at = (min: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + min * 60_000).toISOString()
function card(over: Record<string, unknown> = {}, messages?: unknown[]): OrgThread {
  return {
    id: 'th-0000000c0001', title: 'Orchard plan', titled: true, createdAt: at(0), updatedAt: at(10), state: 'answered', by: 'agent',
    reply: 'Plan is in.', replyAt: at(9), replyIs: 'reply',
    messages: messages ?? [{ id: 'tm-c0000', at: at(1), text: 'Plant the pears.', via: 'chat', answer: { text: 'Plan is in.', at: at(5), part: true } }],
    ...over,
  } as unknown as OrgThread
}
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))

/**
 * For each carried field: a thread that has the field with words nobody else says, and the face text built
 * from it (the answered card's face, or the ask card's for a field only a card that asks him draws). Each
 * must contain its words, so a label that exists but is never filled fails.
 */
const CASES: Record<string, () => { words: string; text: string }> = {
  't.title': () => ({ words: 'Mulberry hedge', text: cardFaceText(answeredFace(card({ title: 'Mulberry hedge' }))) }),
  't.ask': () => ({ words: 'Which bed goes first', text: cardFaceText(threadFace(card({ ask: 'Which bed goes first' }))) }),
  't.options': () => ({ words: 'Front bed first', text: cardFaceText(threadFace(card({ ask: 'Which bed goes first', options: [{ id: 'a', label: 'Front bed first' }, { id: 'b', label: 'Back bed first' }] }))) }),
  't.reply': () => ({ words: 'Quince rows are done', text: cardFaceText(answeredFace(card({ reply: 'Quince rows are done' }))) }),
  't.opener': () => ({ words: 'Walnut seedlings arrived', text: cardFaceText(answeredFace(card({ reply: undefined, opener: { text: 'Walnut seedlings arrived', at: at(0), from: 'task' } }, []))) }),
  't.follows': () => {
    const parent = card({ id: 'th-0000000c0002', title: 'Greenhouse roof repair' })
    const t = card({ follows: parent.id })
    return { words: 'Greenhouse roof repair', text: cardFaceText(answeredFace(t, null, relatedOf([parent], t, true, true))) }
  },
  't.movedFrom': () => ({ words: 'Cellar team: stock moved', text: cardFaceText(answeredFace(card({ movedFrom: { task: 'x', title: 'Cellar team', at: at(2), by: 'agent', why: 'stock moved' } }))) }),
  'line.title': () => {
    const parent = card({ id: 'th-0000000c0002', title: 'Beehive project' })
    const t = card({ branchOf: { id: parent.id, by: 'agent', at: at(2), via: 'said' } })
    return { words: 'Beehive project', text: cardFaceText(answeredFace(t, null, relatedOf([parent], t, true, true))) }
  },
  'm.text': () => { inForce(true); return { words: 'Prune the figs hard', text: cardFaceText(answeredFace(card({}, [{ id: 'tm-c1', at: at(1), text: 'Prune the figs hard', via: 'chat', answer: { text: 'Plan is in.', at: at(5), part: true } }]))) } },
  'm.about': () => { inForce(true); return { words: 'Seed order letter', text: cardFaceText(answeredFace(card({}, [{ id: 'tm-c1', at: at(1), text: 'Yes, go', via: 'letter', about: 'Seed order letter', answer: { text: 'Plan is in.', at: at(5), part: true } }]))) } },
  'h.messages': () => { inForce(true); return { words: 'Order the compost now', text: cardFaceText(answeredFace(card({}, [{ id: 'tm-c1', at: at(1), text: 'Order the compost now', via: 'chat', answer: { text: 'Checking the supplier.', at: at(5), part: true, interim: true } }]))) } },
  'e.text': () => { inForce(true); return { words: 'Soil test shows clay', text: cardFaceText(answeredFace(card({}, [
    { id: 'tm-c1', at: at(1), text: 'First?', via: 'chat', answer: { text: 'Soil test shows clay', at: at(3), part: true } },
    { id: 'tm-c2', at: at(4), text: 'Second?', via: 'chat', readsNothing: true, answer: { text: 'Plan is in.', at: at(5), part: true } },
  ]))) } },
  'e.earlier': () => ({ words: 'Three beds still wait for mulch', text: cardFaceText(answeredFace(card({ reply: 'Plan is in.\n\n**Earlier on this card:** Three beds still wait for mulch' }))) }),
}

describe('what the web card draws of a thread is in the face the card read, or cannot explain a referent', () => {
  const drawn = drawnFields()

  it('finds the components from the source: the card, its parent line, its entries and the ones Popped and Known draw', () => {
    const files = cardComponents().map((c) => c.file.replace(WEB, ''))
    for (const f of ['OrgThreads.tsx', 'ThreadParentLine.tsx', 'thread-reply-entries.tsx', 'thread-card-text.tsx', 'PoppedThreadCard.tsx', 'ThreadKnown.tsx']) expect(files, f).toContain(f)
  })

  it('finds the fields the components read (a guard that finds nothing guards nothing)', () => {
    for (const k of ['t.title', 't.reply', 't.movedFrom', 'line.title', 'm.text', 'e.text', 't.id', 't.ask']) expect(drawn.has(k), k).toBe(true)
  })

  it('every drawn field is carried, cannot explain a referent, or is named as not carried', () => {
    const unclassed = [...drawn].filter(([k]) => !(k in CARRIED) && !CANNOT_EXPLAIN.has(k) && !(k in NOT_CARRIED)).map(([k, f]) => `${k} (${f})`)
    expect(unclassed, 'a field the web card draws that the face does not carry: add its words to answeredFace (card-face.ts) or class it here with its reason').toEqual([])
  })

  it('no class names a field no component reads any more', () => {
    const stale = [...Object.keys(CARRIED), ...CANNOT_EXPLAIN, ...Object.keys(NOT_CARRIED)].filter((k) => !drawn.has(k))
    expect(stale).toEqual([])
  })

  it('a field is in one class only', () => {
    const all = [...Object.keys(CARRIED), ...CANNOT_EXPLAIN, ...Object.keys(NOT_CARRIED)]
    expect(all.filter((k, i) => all.indexOf(k) !== i)).toEqual([])
  })

  it('each carried field names a part that cardFaceText writes, and the face built from a thread with that field holds its words', () => {
    // The parent's label is written once (thread-card-words.ts), read into the text by name.
    const whole = read('src/core/org/card-whole.ts').replaceAll('${PARENT_LABEL}', PARENT_LABEL)
    expect(Object.keys(CASES).sort(), 'a carried field needs a case that fills it').toEqual(Object.keys(CARRIED).sort())
    for (const [field, label] of Object.entries(CARRIED)) {
      expect(whole, `${field}: ${label}`).toContain(label.replace(/\n/g, '\\n'))
      inForce(false)
      const { words, text } = CASES[field]!()
      expect(text, `${field}: the face built from a thread with it`).toContain(label)
      expect(text, `${field}: its words`).toContain(words)
    }
  })

  it('the words not carried only fall: no new entry without a reason on the list', () => {
    expect(Object.keys(NOT_CARRIED).length).toBeLessThanOrEqual(9)
    for (const why of Object.values(NOT_CARRIED)) expect(why.length).toBeGreaterThan(20)
  })
})

describe('one builder of the answered card\'s face for every door', () => {
  const walk = (dir: string): string[] => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
  const sources = walk('src').map((f) => ({ f, s: read(f) }))

  it('answeredFace and the answered rules are used by card-full.ts alone, in one read', () => {
    for (const { f, s } of sources.filter((x) => x.f !== 'src/core/org/card-full.ts' && x.f !== 'src/core/org/card-full-rules.ts')) {
      expect(s, f).not.toMatch(/\bansweredFace\(|\bFULL_ANSWERED_RULES\b/)
    }
    // The rules' own module (2026-12-06) defines them and reads no card.
    const rules = read('src/core/org/card-full-rules.ts')
    expect(rules).not.toMatch(/answeredFace|judgeCardWhole/)
    const full = read('src/core/org/card-full.ts')
    expect(full.match(/answeredFace\(/g)!.filter(Boolean).length).toBe(2) // its definition and its one call
    expect(full.match(/rules: FULL_ANSWERED_RULES/g)).toHaveLength(1)
  })

  it('the parts of the face beyond the card\'s own words come from card-face.ts only', () => {
    for (const { f, s } of sources.filter((x) => !['src/core/org/card-face.ts', 'src/core/org/card-full.ts', 'src/core/org/card-whole.ts'].includes(x.f))) {
      expect(s, f).not.toMatch(/\bhisRows\b|\bhisRowsOnCard\b|\brelatedTitles\b|\basksAgainAbout\b/)
    }
  })
})

