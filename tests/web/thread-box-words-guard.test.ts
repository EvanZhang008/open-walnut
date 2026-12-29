/**
 * His words from one box's own field (threads_box_input) are no Acknowledge of the card, whichever way
 * they go (2026-12-07, found by the phone port: a Follow up from a card's LAST unread box greyed the
 * whole card "Acknowledged" and froze it for the stay, his question nowhere on it). The class, read
 * from the source (comments and strings blanked through tests/helpers/source-literals.ts):
 *
 *  1. every way a box is read by his words: Enter and the send button are the one field's send
 *     (thread-card-field.tsx CardField, through replyFromBox), a send held while a host is away resolves
 *     the same send, words that join a box's waiting question name a box that drew no Acknowledge;
 *     each reaches the list through `state.heard(..., box)` (useLeaveCard.ts boxWords) alone, so a
 *     new caller of either fails here until it is listed;
 *  2. the list's hold of them (useAckStay.tsx heard) greys the box with "Replied"
 *     (ack-stay.ts stayFollowed) and never the card whole, from its last box too;
 *  3. every surface that draws a card with box fields says how his box words show there: a list
 *     (the groups and the flat list of OrgThreads) through useAckStay; one card (the card above a
 *     chat, a task row's card) has no greyed cards, so its box leaves in the plain close motion
 *     (ack-box.ts and its grey box are retired), never as an Acknowledge.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankCommentsAndLiterals } from '../helpers/source-literals.js'
import { NO_STAYS, boxFollowed, cardGreyed, stayFollowed } from '../../web/src/components/org/ack-stay'
import { drawStays } from '../../web/src/components/org/ack-stay-draw'
import type { OrgThread } from '../../web/src/api/org-threads'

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

/** The body of the function or callback that starts at `head` in `code` (its braces balanced). */
function bodyAfter(code: string, head: RegExp): string {
  const m = head.exec(code)
  if (!m) return ''
  const open = code.indexOf('{', m.index + m[0].length - 1)
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}' && --depth === 0) return code.slice(open, i + 1)
  }
  return ''
}

/** The members of the class in `code`: sends of one box's words, and words heard with their box (a 4th argument). */
function membersIn(code: string) {
  return {
    boxWords: calls(code, /\bboxWords\s*\(/g).length,
    heardWithBox: calls(code, /(?<![\w$])(?:\w+\.)?heard\s*\(/g).filter((c) => argsOf(c.args).length >= 4).length,
  }
}

/** The callers of a box's own send, by file: how many, and which way it is. */
const BOX_WORDS: Record<string, { n: number; why: string }> = {
  'web/src/components/org/thread-box-reply.tsx': { n: 2, why: 'his Reply on any one message of a card, and the card\'s one field, naming the box it files under (replyFromBox): one send of that field; and his answer to an older question the thread keeps open, by its own name (sendsFrom)' },
  'web/src/components/org/thread-light-reply.tsx': { n: 1, why: 'the lighter card\'s "Reply to thread" (threads_light_card): it names the whole thread and no answer (box-ref.ts WHOLE_THREAD), so it reads none of them' },
}
/** The calls of `heard` that carry his box, by file. */
const HEARD_WITH_BOX: Record<string, { n: number; why: string }> = {
  'web/src/components/org/useLeaveCard.ts': { n: 2, why: 'boxWords: the box read once the send was taken, the card drawn as the server files it; and `words`, which names no box and says how far the card went' },
  'web/src/components/org/useAckStay.tsx': { n: 1, why: 'the list\'s hold passes his words on to the store after greying the box (stayFollowed)' },
}

describe('every way a box is read by his words goes one path', () => {
  const found = webFiles().map((f) => ({ f, ...membersIn(codeAlone(read(f))) }))
  it('one box send, from a box\'s own field', () => {
    const got = Object.fromEntries(found.filter((x) => x.boxWords).map((x) => [x.f, x.boxWords]))
    expect(got, 'a new way his words read a box: route it through leave.boxWords and list it in BOX_WORDS with why').toEqual(Object.fromEntries(Object.entries(BOX_WORDS).map(([f, v]) => [f, v.n])))
  })
  it('his words heard with their box only from boxWords, and passed on by the list\'s hold', () => {
    const got = Object.fromEntries(found.filter((x) => x.heardWithBox).map((x) => [x.f, x.heardWithBox]))
    expect(got, 'a new caller of heard with a box: list it in HEARD_WITH_BOX with why, after checking it never greys the card whole').toEqual(Object.fromEntries(Object.entries(HEARD_WITH_BOX).map(([f, v]) => [f, v.n])))
  })
  it('the check sees a new member', () => {
    const add = membersIn(codeAlone('const a = () => leave.boxWords(box, text, send)\nconst b = () => state.heard(id, undefined, text, box)\nconst c = () => state.heard(id, saved, words)\n// leave.boxWords(x)\nconst s = "state.heard(a, b, c, d)"'))
    expect(add).toEqual({ boxWords: 1, heardWithBox: 1 })
  })
})

describe('the list\'s hold greys the box "Replied", never the card whole', () => {
  const hook = codeAlone(read('web/src/components/org/useAckStay.tsx'))
  const heard = bodyAfter(hook, /const heard = useLeanCallback\(/)
  it('its heard greys through stayFollowed alone', () => {
    expect(heard.length).toBeGreaterThan(100)
    expect(heard).toMatch(/\bstayFollowed\(/)
    expect(heard, 'his words are no Acknowledge of the card: never stayAcked').not.toMatch(/\bstayAcked\(|\bstayBoxes\(/)
    expect(heard, 'never on to a button a second Enter would press').not.toMatch(/\bfocusOnward\(/)
  })
  it('stayFollowed never greys the card whole, from its last box too', () => {
    const t = { id: 'th-loaf00000001', title: 'Loaf', state: 'answered', createdAt: '2026-12-07T08:00:00.000Z', updatedAt: '2026-12-07T08:30:00.000Z', messages: [] } as unknown as OrgThread
    for (const last of [false, true]) {
      const m = stayFollowed(NO_STAYS, t, 'tm-loaf0000001', 0, last)
      expect(cardGreyed(m, t.id), `last: ${last}`).toBe(false)
      expect(boxFollowed(m, t.id, 'tm-loaf0000001'), `last: ${last}`).toBe(true)
    }
  })
  it('his words sent from the box are drawn at once, after what the card held, the stay holding it or not (main\'s rule; the task owner\'s decision 2026-12-13)', () => {
    const asked = { id: 'tm-loaf0000001', at: '2026-12-07T08:00:00.000Z', text: 'Is the loaf risen?', via: 'chat', answer: { text: 'It doubled in the warm room.', at: '2026-12-07T08:30:00.000Z' } }
    const t = { id: 'th-loaf00000001', title: 'Loaf', state: 'answered', createdAt: '2026-12-07T08:00:00.000Z', updatedAt: '2026-12-07T08:30:00.000Z', messages: [asked] } as unknown as OrgThread
    const sent = { id: 'tm-loaf0000002', at: '2026-12-07T08:40:00.000Z', text: 'Bake it now?', via: 'follow-up' }
    const filed = { ...t, state: 'working', updatedAt: '2026-12-07T08:40:00.000Z', messages: [asked, sent] } as unknown as OrgThread
    for (const last of [false, true]) {
      const m = stayFollowed(NO_STAYS, t, asked.id, 0, last)
      expect(drawStays([filed], m)![0]!.messages.map((x) => x.id), `last: ${last}`).toEqual([asked.id, sent.id])
      const answered = { ...filed, messages: [asked, { ...sent, answer: { text: 'Baking at noon.', at: '2026-12-07T08:45:00.000Z' } }] } as unknown as OrgThread
      expect(drawStays([answered], m)![0]!.messages.map((x) => x.id), `last: ${last}: news shows`).toEqual([asked.id, sent.id])
      expect(drawStays([filed], NO_STAYS)![0]!.messages.map((x) => x.id), 'the stay over').toEqual([asked.id, sent.id])
    }
  })
})

/** Every file that draws a thread card with its box fields (ThreadItem, or ThreadCardBoxes with `follow`): how his box words show there. */
const SURFACES: Record<string, string> = {
  'web/src/components/org/OrgThreads.tsx': 'the lists (in groups and flat): through useAckStay, the box greyed "Replied" in place',
  'web/src/components/org/TopThread.tsx': 'the card above a chat, one card: no greyed cards; the box leaves in the plain close motion (no grey box)',
  'web/src/components/org/ThreadAskCard.tsx': 'a task row\'s card, one card: as the card above a chat',
  'web/src/components/org/ThreadRefCard.tsx': 'a reference card in a chat or floating (threads_ref_cards), one card that stays: as the card above a chat',
}

describe('every surface with box fields says how his box words show', () => {
  const drawers = webFiles().filter((f) => {
    const code = codeAlone(read(f))
    // ListThreadItem is OrgThreads.tsx's memo(ThreadItem): the same card.
    return /<(?:List)?ThreadItem\b/.test(code) || code.split('\n').some((l) => /<ThreadCardBoxes\b/.test(l) && /\bfollow\b/.test(l))
  })
  it('each is listed', () => {
    expect(drawers.sort(), 'a new surface drawing box fields: say in SURFACES how his box words show there').toEqual(Object.keys(SURFACES).sort())
  })
  it('a list draws through the hold; a one-card surface through the card\'s one leave path, which notes each box his words read away as his own leave', () => {
    expect(codeAlone(read('web/src/components/org/OrgThreads.tsx'))).toMatch(/const \{ state, provide, greyed \} = useAckStay\(given, /)
    const leave = codeAlone(read('web/src/components/org/useLeaveCard.ts'))
    const boxWords = bodyAfter(leave, /boxWords: async \(box, words, send\) =>/)
    expect(boxWords.length).toBeGreaterThan(100)
    // Each box his words read away is told it was his words, the card's close when it was the last box.
    expect(calls(boxWords, /\bnoteOwnEntryAcks\(/g).length).toBeGreaterThan(0)
    expect(calls(boxWords, /\bnoteOwnLeave\(/g).length).toBeGreaterThan(0)
    // The retired box labels are not noted any more.
    expect(boxWords).not.toMatch(/\bnoteFollowed\(|\bnoteAcked\(/)
  })
})
