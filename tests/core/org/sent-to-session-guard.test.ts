/**
 * Guard: his message filed BEFORE its send reaches a node session carries that session
 * (ThreadMessage.sid) once it is sent, whatever door sent it. The session's read mark
 * (reply-turn-read.ts noteRead) counts only messages naming the session, and without the mark every
 * turn's start is unknown: reply-part.ts owedBefore then files a full answer under no earlier message
 * still owed one (QA r28 (c), 2026-12-13: his replies from the lead's Threads carried no session, and a
 * question merged in never got the next full answer). Doors:
 *  - a send to a session that names a thread (prepareHintedSend with threadId) names the filed
 *    message's key too (threadKey), so the capture finds it filed and stamps it
 *    (thread-capture.ts noteSentToSession on a duplicate), or it files a new message itself, with sid;
 *  - a door that claims his replies for a row (updateReplyDeliveries to 'claimed') names the session in
 *    that same write ({ sid }), before the send (a burst goes in one row, whose key names only the first;
 *    review r28c r1, m2: a stamp after the send missed a short turn's read), and the delivered event's
 *    session replaces it (m1); back to pending, a reply names none (threads-model.ts deliverySid).
 * A new door that sends a filed message without one of these fails here.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { deliverySid, sentToSession, type OrgThread, type ThreadDelivery, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { owedMessage } from '../../../src/core/org/reply-card-stop.js'
import { reactedOnCard, setSettleSeenOwn } from '../../../src/core/org/thread-settle.js'
import { actRepliesToRead } from '../../../src/core/org/act-reply-read.js'
import { pendingBySession } from '../../../src/core/org/thread-answers.js'
import { exchangesOf } from '../../../src/core/org/thread-view.js'

const SRC = path.resolve(__dirname, '../../../src')
function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
const ALL = files(SRC).map((p) => ({ rel: path.relative(SRC, p), text: fs.readFileSync(p, 'utf8') }))

/** The argument text of each call of `name(` in `text`, to its closing parenthesis. */
function calls(text: string, name: string): string[] {
  const out: string[] = []
  let i = text.indexOf(`${name}(`)
  while (i >= 0) {
    let depth = 0
    let j = i + name.length
    for (; j < text.length; j++) {
      const c = text[j]
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
    }
    out.push(text.slice(i, j + 1))
    i = text.indexOf(`${name}(`, j)
  }
  return out
}

// A send naming a thread without the filed message's key: the capture files the message then, with its sid.
const FILES_FRESH: Record<string, string> = {
  'web/routes/session-chat.ts': 'a Follow up typed in the chat: no message is filed before the send, the capture files it with sid',
}

describe('his message filed before its send carries the session it went to', () => {
  it('stamps only the named messages with no session, and keeps the file when nothing changes', () => {
    const file = { version: 1, threads: [{ id: 'th-a', messages: [{ id: 'tm-1', at: 't1' }, { id: 'tm-2', at: 't2', sid: 'old' }, { id: 'tm-3', at: 't3' }] }] } as unknown as ThreadsFile
    const out = sentToSession(file, new Set(['tm-1', 'tm-2']), 'sess')
    expect(out.threads[0]!.messages.map((m) => m.sid)).toEqual(['sess', 'old', undefined])
    expect(sentToSession(out, new Set(['tm-1']), 'sess')).toBe(out)
    expect(sentToSession(file, new Set(['tm-9']), 'sess')).toBe(file)
  })

  it('every send naming a thread names the filed message\'s key too, or files the message itself', () => {
    const bad: string[] = []
    for (const f of ALL) {
      if (f.rel === 'core/hints/hint-send.ts') continue
      for (const c of calls(f.text, 'prepareHintedSend')) if (/\{\s*threadId\b|,\s*threadId\s*:/.test(c) && !/\bthreadKey\b/.test(c) && !FILES_FRESH[f.rel]) bad.push(f.rel)
    }
    expect(bad, 'a send naming a thread must pass threadKey so the capture stamps the filed message (or be listed in FILES_FRESH with why)').toEqual([])
    for (const rel of Object.keys(FILES_FRESH)) expect(ALL.some((f) => f.rel === rel), `${rel} still exists`).toBe(true)
  })

  it('the capture stamps a send it finds filed', () => {
    const cap = ALL.find((f) => f.rel === 'core/org/thread-capture.ts')!.text
    expect(cap).toMatch(/planned\.duplicate[^\n]*noteSentToSession\(/)
  })

  it('a delivery names the session it is claimed for or delivered to, the delivered event\'s over the claim\'s, and none back to pending', () => {
    const d = (state: ThreadDelivery['state']): ThreadDelivery => ({ state, at: 't' })
    expect(deliverySid({}, d('claimed'), 's-1')).toBe('s-1')
    expect(deliverySid({ sid: 's-2' }, d('delivered'), 's-1')).toBe('s-1')
    // A sweep that knows no session keeps the claim's.
    expect(deliverySid({ sid: 's-2' }, d('delivered'))).toBe('s-2')
    expect(deliverySid({ sid: 's-2' }, d('pending'), 's-1')).toBeUndefined()
    expect(deliverySid({ sid: 's-2' }, d('dropped'), 's-1')).toBe('s-2')
  })

  it('every claim of his replies for a row names the session in its own write, and the delivered event passes its session', () => {
    const claims = ALL.flatMap((f) => calls(f.text, 'updateReplyDeliveries').filter((c) => /state:\s*'claimed'/.test(c)).map((c) => ({ rel: f.rel, c })))
    expect(claims.map((x) => x.rel)).toContain('core/org/thread-reply.ts')
    for (const { rel, c } of claims) expect(c, `${rel} claims replies for a row: the same write must name the session ({ sid })`).toMatch(/\{\s*sid\s*:/)
    const reply = ALL.find((f) => f.rel === 'core/org/thread-reply.ts')!.text
    expect(reply).toMatch(/settleDelivered\(id, sessionId\)/)
    expect(reply).toMatch(/markDelivered\(owner, id, sid\)/)
  })
})

/**
 * Review r28c r1, M1: the stamp widens four rules to a reply relayed from a card above (delivered to
 * session S, sid S). Each reads it exactly as a message typed in S's chat, and one not delivered yet
 * as before (no session).
 */
describe('a relayed message, once delivered, reads as one typed in the session it went to', () => {
  afterEach(() => setSettleSeenOwn(false))
  const S = 's-sent'
  const at = (min: number) => new Date(Date.UTC(2026, 11, 13, 9, min)).toISOString()
  const NOW = Date.parse(at(30))
  const typed = (id: string, min: number, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text: `words ${id}`, via: 'chat', sid: S, ...extra })
  const relayed = (id: string, min: number, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text: `words ${id}`, via: 'follow-up', sid: S, delivery: { state: 'delivered', at: at(min), via: 'lead-1' }, ...extra })
  const unsent = (id: string, min: number, extra: Partial<ThreadMessage> = {}): ThreadMessage => {
    const { sid: _none, ...m } = relayed(id, min, extra)
    return { ...m, delivery: { state: 'claimed', at: at(min), via: 'lead-1', queued: 'qm-1' } }
  }
  const thread = (messages: ThreadMessage[], state: OrgThread['state'] = 'new'): OrgThread => ({ id: 'th-bean00000001', title: 'Bean poles', state, messages, createdAt: at(0), updatedAt: at(0) })
  const file = (t: OrgThread): ThreadsFile => ({ version: 1, threads: [t] } as unknown as ThreadsFile)

  it('the Stop check owes a line for it in that session (reply-card-stop.ts owedMessage), none before it arrives', () => {
    for (const mk of [typed, relayed]) {
      expect(owedMessage(thread([mk('tm-1', 10)]), S, NOW)?.id, mk.name).toBe('tm-1')
      expect(owedMessage(thread([mk('tm-1', 10)]), 's-other', NOW), mk.name).toBeNull()
      expect(owedMessage(thread([mk('tm-1', 10)]), S, NOW, at(10)), `${mk.name}: read by an ended turn`).toBeNull()
    }
    expect(owedMessage(thread([unsent('tm-1', 10)]), S, NOW)).toBeNull()
  })

  it('his answers are looked for in the session it went to, not the node\'s current one (thread-answers.ts pendingBySession)', () => {
    for (const mk of [typed, relayed]) {
      expect([...pendingBySession([thread([mk('tm-1', 10)])], 's-now', NOW, 'turn').keys()], mk.name).toEqual([S])
    }
    expect([...pendingBySession([thread([unsent('tm-1', 10)])], 's-now', NOW, 'turn').keys()]).toEqual(['s-now'])
  })

  it('his act on an answered card, answered in that session with nothing new, settles it (thread-settle.ts actAnswered, r31)', () => {
    setSettleSeenOwn(true)
    const card = (mk: typeof typed, sid = S) => thread([
      typed('tm-1', 5, { answer: { text: 'Two metres tall.', at: at(6), sid: S } as ThreadMessage['answer'] }),
      mk('tm-2', 10, { act: true, answer: { text: 'You are welcome.', at: at(11), sid, forAct: true } as ThreadMessage['answer'] }),
    ], 'answered')
    for (const mk of [typed, relayed]) {
      const last = exchangesOf(card(mk)).at(-1)!
      expect(reactedOnCard(last, true), mk.name).toBe(true)
      expect(reactedOnCard(exchangesOf(card(mk, 's-other')).at(-1)!, true), `${mk.name}: another session's reply`).toBe(false)
    }
  })

  it('a whole reply to his act in that session is read by the Done check (act-reply-read.ts actWholeReply, r31)', () => {
    setSettleSeenOwn(true)
    const card = (mk: typeof typed, sid = S) => file(thread([
      typed('tm-1', 5, { answer: { text: 'Two metres tall.', at: at(6), sid: S } as ThreadMessage['answer'] }),
      mk('tm-2', 10, { act: true, answer: { text: 'You are welcome.', at: at(11), sid } as ThreadMessage['answer'] }),
    ], 'answered'))
    for (const mk of [typed, relayed]) {
      expect(actRepliesToRead(card(mk)).map((r) => r.thread), mk.name).toEqual(['th-bean00000001'])
      expect(actRepliesToRead(card(mk, 's-other')), `${mk.name}: another session's reply`).toEqual([])
    }
  })
})
