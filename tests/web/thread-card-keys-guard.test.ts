/**
 * Which keys a Threads card shows, by where it stands (web/src/components/org/thread-card-actions.ts).
 * 2026-12-01, the user, on a Working card that had Acknowledge: "if it is imporgress why it has ack?
 * it shoudl only has follow up right, why ack, it is already wip". Acknowledge is only on a card whose
 * result is in; every other open card has Follow up alone. The source half fails when a new
 * Acknowledge button appears anywhere in the web without going through the one rule.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardAckDrawn, doneAndRead } from '../../web/src/components/org/thread-card-ack.js'
import { entryAcks, showsAcknowledge } from '../../web/src/components/org/thread-card-actions.js'

const STATES = ['new', 'working', 'pending', 'needs', 'answered'] as const

describe('Acknowledge is only on a card whose result is in', () => {
  it.each(STATES)('an open card in state %s', (state) => {
    // needs: only where its ask row is off (threads_one_card off); the card draws no key row otherwise.
    expect(showsAcknowledge({ state })).toBe(state === 'answered' || state === 'needs')
  })
  it('a closed card never has it (it has Reopen)', () => {
    for (const state of STATES) expect(showsAcknowledge({ state, closed: { how: 'acked' } })).toBe(false)
  })
  it('a state Walnut adds later is not acknowledgeable until it says so here', () => {
    expect(showsAcknowledge({ state: 'some-new-state' })).toBe(false)
  })
})

describe('a done card he has nothing to read on has no Acknowledge, the quiet one included (2026-12-23)', () => {
  const at = (m: number) => `2026-12-23T10:${String(m).padStart(2, '0')}:00.000Z`
  const card = (bits: object) => ({
    id: 'th-1', title: 'Seed trays', state: 'answered', createdAt: at(0), updatedAt: at(9), doneAt: at(9),
    messages: [{ id: 'tm-1', at: at(1), text: 'Order them', via: 'chat', answer: { text: 'Ordered twelve trays.', at: at(8) }, readAt: at(8) }], ...bits,
  })
  const gates = { replyCard: true, asked: false, held: false, known: false, needs: false, choice: false, letter: false }
  const drawn = (bits: object) => cardAckDrawn(card(bits) as never, gates, { close: 'acked' })

  it('done and read: none; news on it, or a result not said done: the key', () => {
    expect(doneAndRead(card({}))).toBe(true)
    expect(drawn({})).toBe(false)
    expect(drawn({ messages: card({}).messages.map(({ readAt: _r, ...m }) => m) })).toBe(true)
    expect(drawn({ doneAt: undefined })).toBe(true)
  })
  it('one the server calls done has none, with no done time of its own: he answered its question on another card (2026-12-27)', () => {
    const served = (thread: string) => ({ doneAt: undefined, status5: { thread, messages: {}, boxes: {} } })
    expect(drawn(served('done'))).toBe(false)
    for (const other of ['decide', 'read', 'wip', 'wait']) expect(drawn(served(other)), other).toBe(true)
  })
})

describe('an unread answer drawn as its own entry reads on its own in every open state (threads_reply_is_card, U1)', () => {
  const one = { entries: 1, holding: 0, needs: false }
  it.each(STATES)('an open card in state %s', (state) => {
    // One entry on a card whose result is in: the card's own Acknowledge reads it; anywhere else its own key.
    expect(entryAcks({ state }, one)).toBe(!(state === 'answered' || state === 'needs'))
    expect(entryAcks({ state }, { ...one, entries: 2 })).toBe(true)
    expect(entryAcks({ state }, { ...one, holding: 1 })).toBe(true)
  })
  it('a closed card has none', () => {
    for (const state of STATES) expect(entryAcks({ state, closed: { how: 'acked' } }, { entries: 3, holding: 1, needs: false })).toBe(false)
  })
  it('every mount of the entries takes the rule', () => {
    const org = fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/OrgThreads.tsx'), 'utf8')
    expect(org).toMatch(/ackEach=\{entryAcks\(t, /)
    const popped = fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/PoppedThreadCard.tsx'), 'utf8')
    // A card of a task below reads each answer on its own only while it is listed for a reply to his
    // Follow up he has not read (thread-view.ts unreadReplyAbove); otherwise none, as before.
    expect(popped).toMatch(/ackEach=\{unreadReplyAbove\(t, now\)\}/)
  })
})

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx$/.test(e.name) ? [p] : []
  })
}

describe('every Acknowledge button in the web goes through the rule', () => {
  it('each element that reads Acknowledge is gated by showsAcknowledge or an answered-only group', () => {
    const loose: string[] = []
    for (const file of walk(path.join(process.cwd(), 'web/src'))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/>Acknowledge<\/button>/.test(line)) return
        // The gate is on the same line (the JSX condition in front of the button).
        if (/showsAcknowledge\(t\)/.test(line) || /group === 'read'/.test(line)) return
        // The card of a task below: its result's key is gated by poppedCardAck (an answered-only group, read below).
        if (file.endsWith('PoppedThreadCard.tsx') && /\{!boxed && carriedAck && <button/.test(line)) return
        // An entry's own key (threads_reply_is_card, U1): gated by entryAcks, its caller's ackEach.
        if (file.endsWith('thread-reply-entries.tsx') && /\{entryAck && (?:!writing && )?<button/.test(line)) return
        // A holding row's key: gated by its caller's ackEach and by words for him he has not read (unreadReplyOf).
        if (file.endsWith('thread-reply-entries.tsx') && /\{holdAck && ackId && (?:!writing && )?<button/.test(line)) return
        // A box's own key (threads_card_boxes): only on what the server reads alone. Proven per kind of box,
        // enumerated (tests/web/thread-card-box-acks.test.ts runs ackAnswersOn on the id each box sends;
        // a new kind fails there). The button is this one line, sending exactly the box's `ack` (and the same answer where
        // his other messages hold it, `also`: request-one-answer.ts acksOf), and saying
        // it is that box's control (its failure is drawn there: thread-write-failure-guard.test.ts).
        if (file.endsWith('thread-card-boxes.tsx') && /\{ack && (?:!live && )?<button[^>]*onClick=\{\(\) => void leave\.patch\(ackAnswersPatch\(acksOf\(\{ ack, also: b\.also \}\)\), ack\.id\)\}/.test(line)) return
        // One Request's key (threads_request_response): every Response on that card he has not read, each box's own `ack`, named by the newest.
        if (file.endsWith('RequestCard.tsx') && /\{!stay\.on && <button[^>]*onClick=\{\(\) => void leave\.patch\(ackAnswersPatch\(acks\), key\.ack!\.id\)\}/.test(line)) return
        // The seat under a message of the lighter card: `ask` is there only while that message has something to read (threads_light_card).
        if (file.endsWith('thread-light-seat.tsx') && /<button[^>]*data-testid=\{testId\}[^>]*onClick=\{ask\}>/.test(line)) return
        // One message of a Request: the replies it is that he has not read, drawn only while there are some (request-each.ts eachOf).
        if (file.endsWith('EachResponse.tsx') && /<button[^>]*data-testid="org-response-ack" onClick=\{\(\) => void leave\.patch\(ackAnswersPatch\(each\.acks\), own!\.id\)\}/.test(line)) return
        // The same on the lighter card: `ask` is there only while the answer has something to read (threads_light_card).
        if (file.endsWith('thread-light-answer.tsx') && /<button[^>]*data-testid="org-response-ack" onClick=\{ask\}>/.test(line)) return
        // A card inside a chat reply (threads_chat_cards): the key of the one box the store filed at that reply
        // row's time (chat-thread-card-model.ts partAnswerOf: none while the row is written, on a part still open
        // or on an answer he did not see whole), sending exactly that box's `ack` (onAck returns without one).
        // On a card greyed in its foot (chat-thread-card-grey.ts) it stays only as the hidden room the label stands over.
        // A card folded under its thread's newer card (chat-card-fold.ts cardAsksOf) asks nothing: `boxAck` is the box's key only where the card asks.
        if (file.endsWith('chat-thread-card.tsx') && /const boxKey = boxAck \|\| grey\?\.seat === 'foot' \? <button[^>]*data-testid="chat-thread-card-ack" onClick=\{\(\) => void onAck\(\)\}/.test(line)) return
        // A chat card's own seen mark (chat-thread-card-grey.ts SEEN_BY 'mark', cardAckOf): only on a white card whose
        // standing has no box of its own to read (a quiet line), and it reads no box at all (src/core/org/card-seen.ts).
        if (file.endsWith('chat-thread-card.tsx') && /const markKey = markAck && asks\.ack \? <button[^>]*data-testid="chat-thread-card-ack" data-seen-mark="" onClick=\{\(\) => void onMark\(\)\}>Acknowledge<\/button>/.test(line)) return
        // A boxed card's own key (CardBoxFootAck): it sends its caller's patch, so every mount of it is gated (below).
        if (file.endsWith('thread-card-boxes.tsx') && /data-testid="org-thread-ack" onClick=\{onAck\}>Acknowledge<\/button>/.test(line)) return
        loose.push(`${path.relative(process.cwd(), file)}:${i + 1}`)
      })
      lines.forEach((line, i) => {
        if (!/<CardBoxFootAck\b/.test(line)) return
        if (/showsAcknowledge\(t\)/.test(line) || /group === 'read'/.test(line)) return
        if (file.endsWith('PoppedThreadCard.tsx') && /\{boxed && footKey && <CardBoxFootAck/.test(line) && /const footKey = cardAckKept\(boxed, boxes\) && !!carriedAck && saysToHim\(built, rowWords\);/.test(lines.join('\n'))) return
        loose.push(`${path.relative(process.cwd(), file)}:${i + 1} <CardBoxFootAck>`)
      })
    }
    expect(loose, 'gate the button with showsAcknowledge (thread-card-actions.ts)').toEqual([])
    // The gate those two lines name: the card of a task below, only in the answered-only group.
    const popped = fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/PoppedThreadCard.tsx'), 'utf8')
    expect(popped).toMatch(/const carriedAck = poppedCardAck\(t, group, listBadge\.stands\);/)
    expect(fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/thread-card-ack.ts'), 'utf8')).toMatch(/return !!t\.carries && group === 'read' && !stands;/)
  })

  it('every "Acknowledge n replies" key goes through a rule too (review 2026-12-09, F6: the foot ignored a closed thread)', () => {
    const loose: string[] = []
    for (const file of walk(path.join(process.cwd(), 'web/src'))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/ackRepliesLabel\(/.test(line) || /export function ackRepliesLabel/.test(line)) return
        // A kept row's hidden key (it holds the row's height through the stay): no key at all.
        if (/tabIndex=\{-1\} aria-hidden="true"/.test(line)) return
        // The old card's key (CardAckAll.tsx): gated by its caller's ackEach rule, inside the button below.
        if (file.endsWith('CardAckAll.tsx')) return
        // A combined box's own key (threads_compact): drawn only from compactOwnKey over the fold's replies, and a
        // fold holds only open boxes that carry their own Acknowledge (the box's rule: none on a closed card), asserted below.
        if (file.endsWith('ThreadCompactBox.tsx') && /\{own && <button[^>]*onClick=\{\(\) => void leave\.patch\(ackAnswersPatch\(own\.acks\)\)\}/.test(line)) return
        loose.push(`${path.relative(process.cwd(), file)}:${i + 1}`)
      })
    }
    expect(loose).toEqual([])
    const compact = fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/thread-compact-model.ts'), 'utf8')
    expect(compact).toMatch(/const parts = open\.filter\(\(b\) => b\.kind !== 'decision' && !b\.live && !b\.part && !!b\.ack && named\.has\(refKey\(b\.ack\)\)\);/)
    expect(fs.readFileSync(path.join(process.cwd(), 'web/src/components/org/ThreadCompactBox.tsx'), 'utf8')).toMatch(/const own = compactOwnKey\(fold\.acks, cardReads, greyed\);/)
  })
})
