/**
 * A boxed card's one Follow up field is drawn in a box (its newest live one; none beside a decision box,
 * whose own field is the card's one), and words typed there follow up that box alone
 * (experiment threads_box_input). Two classes, read from the source (comments and strings
 * blanked through tests/helpers/source-literals.ts, so prose never reads as code):
 *
 *  1. Every kind of box (BOX_KINDS) says whether a live box of it draws its own field (BOX_INPUT:
 *     `true`, or why not). A kind that can draw its own Acknowledge in a live box draws the field or
 *     says why; and the box row draws the field by that table, so a new kind fails here until it says.
 *  2. Every writer of a card's Follow up passes the box through. A send of typed words filed under a
 *     thread (a session send whose options name `threadId`) goes through the one helper
 *     (thread-follow-up-send.ts threadFollowUp), which carries the box, or is listed with why it has
 *     none; and every call of a card's `onFollowUp(t.id, ...)` passes the box or is listed with why.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankCommentsAndLiterals, sourceLiterals } from '../helpers/source-literals.js'
import { BOX_INPUT, boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { cardView, type ViewThread } from '../../src/core/org/thread-view'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** `src` with comments and every string, template and pattern blanked: the code alone, indexes kept. */
function codeAlone(src: string): string {
  return blankCommentsAndLiterals(src)
}

function webFiles(dir = path.join(ROOT, 'web/src'), out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) webFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(ROOT, p))
  }
  return out.sort()
}

/** Every call of `re` (its name ending in `(`) in `code`, with its arguments, parentheses balanced. */
function calls(code: string, re: RegExp): Array<{ at: number; args: string }> {
  const out: Array<{ at: number; args: string }> = []
  for (const m of code.matchAll(re)) {
    let i = m.index! + m[0].length
    for (let depth = 1; i < code.length && depth > 0; i++) { if (code[i] === '(') depth++; else if (code[i] === ')') depth-- }
    out.push({ at: m.index!, args: code.slice(m.index! + m[0].length, i - 1) })
  }
  return out
}

/** The top-level arguments of a call, split at its commas. */
function argsOf(args: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (c === ',' && depth === 0) { out.push(args.slice(from, i).trim()); from = i + 1 }
  }
  if (args.slice(from).trim()) out.push(args.slice(from).trim())
  return out
}

describe('every kind of box says whether a live box of it draws its own field', () => {
  // The kinds are declared where the boxes are built (the web model re-exports that file).
  const model = read('src/core/org/thread-card-boxes.ts')
  const kinds = (() => {
    const at = codeAlone(model).indexOf('export const BOX_KINDS = [')
    return sourceLiterals(model).filter((l) => l.start > at && l.start < model.indexOf(']', at)).map((l) => l.value)
  })()
  it('each kind is in BOX_INPUT: true, or why not', () => {
    expect(kinds.length).toBeGreaterThan(4)
    expect(Object.keys(BOX_INPUT).sort(), 'a new kind of box: say in BOX_INPUT whether a live one draws its own Follow up field').toEqual([...kinds].sort())
    for (const k of kinds) {
      const v = BOX_INPUT[k as keyof typeof BOX_INPUT]
      expect(v === true || (typeof v === 'string' && v.length > 20), `${k}: true, or why a live box of it draws no field`).toBe(true)
    }
  })

  it('a kind that draws its own Acknowledge in a live box draws the field, or says why', () => {
    // Real cards through the model: his answers, the node's first post, the node's summary, his waiting question.
    const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 9, min)).toISOString()
    const ask = (id: string, min: number, text: string, answer?: string) => ({ id, at: at(min), text, via: 'chat', readsNothing: true, ...(answer ? { answer: { text: answer, at: at(min + 5), part: true } } : {}) })
    const cards: ViewThread[] = [
      { state: 'answered', messages: [ask('tm-aaaaaaaaaaa1', 0, 'Which flour for the rolls?', 'Strong white flour, with a little rye.'), ask('tm-aaaaaaaaaaa2', 1, 'And how many rolls from a kilo?')] },
      { state: 'answered', messages: [], opener: { text: 'The oven thermometer reads twenty degrees low.', at: at(0), from: 'node' } },
      { state: 'answered', messages: [ask('tm-aaaaaaaaaaa3', 0, 'Is the starter ready?', 'Yes, it doubled overnight.')], reply: 'The starter is ready and fed for Saturday.', replyAt: at(9) } as ViewThread,
    ]
    const live = cards.flatMap((t) => boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), false, Date.UTC(2026, 11, 7, 10)).open)
    const withAck = new Set(live.filter((b) => b.ack).map((b) => b.kind))
    expect([...withAck].sort(), 'the cards above draw boxes of these kinds with an Acknowledge of their own').toEqual(['answer', 'opener', 'update'])
    expect(new Set(live.map((b) => b.kind)).has('waiting')).toBe(true)
    for (const k of withAck) expect(BOX_INPUT[k], `${k} draws its own Acknowledge: it draws the field, or BOX_INPUT says why`).toBeDefined()
    // The ones that draw it today; the decision box says why not.
    expect(kinds.filter((k) => BOX_INPUT[k as keyof typeof BOX_INPUT] === true).sort()).toEqual(['answer', 'holding', 'opener', 'update', 'waiting'])
  })

  it('the card\'s one field files by that table, never behind Earlier; no box draws a field of its own', async () => {
    const { drawsBoxField } = await import('../../web/src/components/org/thread-card-boxes-model')
    // The one rule (drawsBoxField): by the table, never behind Earlier, never on the new words alone of a
    // box held above the box he pressed in (its picture draws its field: thread-box-held-above.ts newPartOf).
    for (const kind of Object.keys(BOX_INPUT) as Array<keyof typeof BOX_INPUT>) {
      expect(drawsBoxField({ kind }), kind).toBe(BOX_INPUT[kind] === true)
      expect(drawsBoxField({ kind }, true), `${kind} behind Earlier`).toBe(false)
      expect(drawsBoxField({ kind, part: true }), `${kind}, new words held below`).toBe(false)
    }
    // No box draws a field but the decision's, by its own parts (thread-card-answer.tsx DecisionChoices).
    for (const f of ['thread-card-boxes.tsx', 'ThreadCompactBox.tsx']) expect(codeAlone(read(`web/src/components/org/${f}`)), f).not.toMatch(/<FollowUp |<ReplyComposer |<BoxField /)
    // Its send files where his first keystroke locked it (card-field-target.ts sendTargetOf): a reply under the
    // box replyBoxOf names (drawsBoxField over the boxes as drawn, the newest), else the card.
    const field = codeAlone(read('web/src/components/org/thread-card-field.tsx'))
    expect(field).toMatch(/const box = lineBoxOf\(key, \{ \.\.\.drawnOr\(\), decision: boxes\.decision \}, asks\);/)
    expect(field).toMatch(/const drawnOr = \(\) => \(\{ open: slot\.slot\.drawn\.current \?\? boxes\.open \}\);/)
    expect(codeAlone(read('web/src/components/org/card-field-target.ts'))).toMatch(/const box = replyBoxOf\(b\);/)
  })
})

/**
 * Sends of his words filed under a thread that carry no box, by file: how many, and why. Every other
 * one is the helper's (it carries the box).
 */
const NO_BOX_SENDS: Record<string, { n: number; why: string }> = {
  'web/src/components/org/OrgInlineAnswer.tsx': { n: 1, why: 'his answer to a task\'s ask drawn on an ask card: no thread card, no box' },
}
/** Calls of a card's `onFollowUp(t.id, ...)` with no box, by file: how many, and why. */
const NO_BOX_FOLLOW_UPS: Record<string, { n: number; why: string }> = {
  'web/src/components/org/OrgThreads.tsx': { n: 1, why: 'the card\'s own Follow up field in its actions row, drawn only with threads_box_input off (or a card that takes no box input): about the card, not one box' },
  'web/src/components/org/thread-card-field.tsx': { n: 1, why: 'the card\'s one field at its end with no box that takes words (replyBoxOf none): a Follow up of the card' },
}
const HELPER = 'web/src/components/org/thread-follow-up-send.ts'

/** The session sends in `code` whose options name `threadId`, and the card follow-ups, each with its arguments. */
function writersIn(code: string) {
  const sends = calls(code, /(?<![\w.])send\s*\(/g).filter((c) => /\bthreadId\b/.test(argsOf(c.args)[3] ?? ''))
  const followUps = calls(code, /\bonFollowUp!?\s*\(/g).filter((c) => /^\s*t\.id\b/.test(c.args))
  return { sends, followUps }
}

describe('every writer of a card\'s Follow up passes the box through', () => {
  const files = webFiles()
  const found = files.map((f) => ({ f, ...writersIn(codeAlone(read(f))) }))

  it('every session send filed under a thread is the helper\'s, which carries the box, or is listed with why it has none', () => {
    const sends = Object.fromEntries(found.filter((x) => x.sends.length && x.f !== HELPER).map((x) => [x.f, x.sends.length]))
    expect(sends, 'send a card\'s Follow up through threadFollowUp (thread-follow-up-send.ts), or list it in NO_BOX_SENDS with why').toEqual(Object.fromEntries(Object.entries(NO_BOX_SENDS).map(([f, v]) => [f, v.n])))
    const helper = found.find((x) => x.f === HELPER)!
    expect(helper.sends).toHaveLength(1)
    expect(argsOf(helper.sends[0]!.args)[3]).toMatch(/threadBox: box/)
  })

  it('every card follow-up passes the box, or is listed with why it has none', () => {
    // A 4th argument passes a box unless it is `undefined` (a call that names later arguments only, OnFollowUp's `seen`).
    const passesBox = (c: { args: string }) => { const a = argsOf(c.args); return a.length >= 4 && a[3]!.trim() !== 'undefined' }
    const bare = Object.fromEntries(found.map((x) => [x.f, x.followUps.filter((c) => !passesBox(c)).length]).filter(([, n]) => n))
    expect(bare, 'pass the box (its 4th argument) or list the call in NO_BOX_FOLLOW_UPS with why').toEqual(Object.fromEntries(Object.entries(NO_BOX_FOLLOW_UPS).map(([f, v]) => [f, v.n])))
    const boxed = found.flatMap((x) => x.followUps.filter(passesBox).map(() => x.f))
    // The card's one field, and his Reply from any box (thread-box-reply.tsx, sent by the card, or by the one box the Time view draws).
    // A choice and his own answer beside it are sent in one place (thread-card-answer.tsx useThreadChoice) and name a box only for a question kept open that has no id (kept-question.ts): every other is named by its id.
    expect(read('web/src/components/org/thread-card-answer.tsx').match(/onAnswer\(t\.id, text, images, kept && !kept\.id \? \{ \.\.\.kept\.box, \.\.\.had \} : undefined, /g)).toHaveLength(1)
    // The lighter card's "Reply to thread" (threads_light_card) names the whole thread: on a card (OrgThreads) and at the end of a conversation.
    expect(boxed).toEqual(['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/OrgThreads.tsx', 'web/src/components/org/ThreadDecisionOnly.tsx', 'web/src/components/org/ThreadTimeList.tsx', 'web/src/components/org/thread-card-field.tsx', 'web/src/components/org/thread-light-conversation.tsx'])
  })

  it('a sender typed with no box, wrapping the helper, still takes it on', () => {
    // The task's ask card wraps the helper: its own follow-up takes the box and hands it on (and what
    // the card drew at his press after it, OnFollowUp's `seen`).
    const ask = codeAlone(read('web/src/components/org/ThreadAskCard.tsx'))
    expect(ask).toMatch(/async \(threadId: string, text: string, images\?: ImageAttachment\[\], box\?: ThreadBox[,)]/)
    expect(ask).toMatch(/threadFollowUp\(send, sessionId\)\(threadId, text, images, box[,)]/)
    expect(ask, 'the list his card drew at his press, and the question it answers, ride on too').toMatch(/threadFollowUp\(send, sessionId\)\(threadId, text, images, box, undefined, seen, press\)/)
  })

  it('the check sees a new writer that drops the box', () => {
    const add = writersIn(codeAlone('const f = (id, text, images) => send(sid, text, images, { threadId: id })\nconst g = () => onFollowUp(t.id, text, images)'))
    expect(add.sends).toHaveLength(1)
    expect(add.followUps.map((c) => argsOf(c.args).length)).toEqual([3])
    // Comments and strings are never read as code.
    expect(writersIn(codeAlone('// send(sid, text, images, { threadId })\nconst s = "onFollowUp(t.id, x)"')).sends).toHaveLength(0)
  })
})

// The web must not draw box fields by its own `needs`: a decision asked in a task reads there as no
// decision, so the web would draw a field for a box the server refuses.
describe('one rule draws box fields and keeps a box: the thread\'s own state', () => {
  it('every open card takes them, one waiting on a decision too; a closed one none', async () => {
    const { takesBoxInput } = await import('../../src/core/org/thread-box-follow-up')
    expect(takesBoxInput({ state: 'needs' })).toBe(true)
    expect(takesBoxInput({ state: 'answered', closed: { how: 'acked' } })).toBe(false)
    for (const state of ['answered', 'working', 'pending', 'waiting', 'new']) expect(takesBoxInput({ state }), state).toBe(true)
  })
  it('the web and the server both ask takesBoxInput, and neither asks anything of its own about a decision', () => {
    const web = codeAlone(read('web/src/components/org/OrgThreads.tsx'))
    // The card's box input (boxInput) asks the thread's own state; its box fields and the decision box's field build on it.
    const fields = /const boxInput = ([^;]+);/.exec(web)![1]!
    expect(fields).toMatch(/\btakesBoxInput\(t\)/)
    // On, the card draws its one field at its end (and its slot for the decision's send); its own in the actions row only off.
    // The lighter card has the slot alone: its field is the foot's own (thread-light-reply.tsx), drawn on the same boxInput; above a chat, his unsent words too.
    expect(web).toMatch(/\.\.\.\(boxInput && light \? \{ slot: fieldSlot\.slot, \.\.\.wordsAbove \} : boxInput \? \{ slot: fieldSlot\.slot, field: <CardField /)
    expect(web).toMatch(/reply: boxInput \? <LightReply /)
    expect(web).toMatch(/onFollowUp && !letter && !boxInput \?/)
    expect(fields, 'the card\'s own `needs` is how it draws a decision, not whether the thread waits on one').not.toMatch(/\bneeds\b|state\s*[!=]==/)
    const server = codeAlone(read('src/core/org/threads-model.ts'))
    const box = /const box = ([^?]+)\?/.exec(server)![1]!
    expect(box).toMatch(/\btakesBoxInput\(named\)/)
    expect(box).not.toMatch(/state\s*[!=]==/)
  })
})
