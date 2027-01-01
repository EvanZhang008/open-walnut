/**
 * His reply on a thread card is drawn at once, never only after the next read of the list
 * (2026-11-20: a card stayed in Needs you after his reply; on a copy of real data a read of the
 * lead's Threads took 2 to 4 s and a read started before the reply drew the card back). Every card
 * path that sends his words must call
 * `state.heard` once the send went, or send through the card's leave.words (useLeaveCard.ts), which
 * draws it; a new path fails here until it does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { heardOn } from '../../web/src/components/org/useOrgThreads'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import type { OrgThread } from '../../web/src/api/org-threads'
import { choiceReadsRead, setChoiceReadsRead } from '../../src/core/org/reads-nothing'
import { named } from '../../src/core/org/which-message-name.js'

const base = { id: 'th-1', title: 'Store switch', messages: [], createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z' } as unknown as OrgThread

describe('heardOn', () => {
  it('moves a thread waiting on him to working with his words, its held ask answered', () => {
    const t = { ...base, state: 'needs', heldAsk: { id: 'ak-1', ask: 'Now or later?', was: 'working' } } as unknown as OrgThread
    const out = heardOn(t, undefined, 'Now please', '2026-11-20T01:00:00.000Z')
    expect(out.state).toBe('working')
    expect((out as { heldAsk?: unknown }).heldAsk).toBeUndefined()
    expect(out.messages.map((m) => m.text)).toEqual(['Now please'])
  })
  it('the question he answered takes its words out of the summary, so nothing on the card is left his to read', () => {
    // As the list serves a card that holds its task's question: the summary is the question, its detail and the last answer, joined.
    const said = 'Spread it on the tomato beds first, two inches deep.', ask = 'Spread the beds now or wait for spring?', more = 'The bin is full and the frost is due in ten days.', at = '2026-11-20T00:10:00.000Z'
    const read = { id: 'rp-1', name: 'A1', n: 2, kind: 'answer', from: 'answer', text: said, at, filedAt: at, in: 'tm-1', acted: { at: '2026-11-20T00:20:00.000Z', how: 'ack', by: 'human' } }
    const t = named({
      ...base, state: 'needs', askId: 'ak-1', ask, options: [{ id: 'now', label: 'Now' }, { id: 'later', label: 'Later' }], replyIs: 'reply', replyAt: at, reply: `${ask}\n\n${more}\n\n${said}`,
      reportAsk: { id: 'ak-1', at: '2026-11-20T00:30:00.000Z', ask, options: ['Now', 'Later'], explained: more }, heldAsk: { id: 'ak-1', ask, more, reply: said, was: 'answered', at: '2026-11-20T00:30:00.000Z' },
      messages: [{ id: 'tm-1', at: '2026-11-20T00:00:00.000Z', text: 'Which beds first?', via: 'follow-up', readsNothing: true, req: 1, round: 'A', n: 1, in: 'tm-1', readAt: '2026-11-20T00:20:00.000Z', answer: { text: said, at, part: true }, answerFiled: `${at}#x`, replies: [read] }],
    }) as unknown as OrgThread
    expect(heardOn(t, undefined, 'Now please', '2026-11-20T01:00:00.000Z').reply).toBe(said)
    expect(leftOnPress(t, [{ id: 'decision' }]).his, 'the card greys whole').toBe(false)
    const unread = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: undefined, replies: [{ ...read, acted: undefined }] })) } as unknown as OrgThread
    expect(leftOnPress(unread, [{ id: 'decision' }]).his, 'an answer he has not read still waits').toBe(true)
  })
  it('his answer to a decision reads the decision alone, as the server files it, with threads_choice_reads_box on', () => {
    const was = choiceReadsRead()
    try {
      const t = { ...base, state: 'needs' } as unknown as OrgThread
      setChoiceReadsRead(() => true)
      expect(heardOn(t, undefined, '1 November', '2026-11-20T01:00:00.000Z').messages[0]).toMatchObject({ chose: true, notLive: true, readsNothing: true })
      expect(heardOn({ ...t, state: 'answered' }, undefined, 'Thanks', '2026-11-20T01:00:00.000Z').messages[0]).not.toHaveProperty('chose')
      setChoiceReadsRead(() => false)
      expect(heardOn(t, undefined, '1 November', '2026-11-20T01:00:00.000Z').messages[0]).not.toHaveProperty('chose')
    } finally { setChoiceReadsRead(() => was) }
  })
  it('takes the record the server answered with, keeping what the list adds', () => {
    const t = { ...base, state: 'needs', owner: { task_id: 'tk-1', title: 'Owner' } } as unknown as OrgThread
    const saved = { ...base, state: 'working', messages: [{ id: 'tm-1', at: '2026-11-20T01:00:00.000Z', text: 'Now', via: 'follow-up' }] } as unknown as OrgThread
    const out = heardOn(t, saved) as OrgThread & { owner?: { task_id: string } }
    expect(out.state).toBe('working')
    expect(out.owner?.task_id).toBe('tk-1')
    expect(out.messages).toHaveLength(1)
  })
  it('leaves a closed thread closed', () => {
    const t = { ...base, state: 'answered', closed: { how: 'acked', at: '2026-11-20T00:00:00.000Z', by: 'human' } } as unknown as OrgThread
    expect(heardOn(t, undefined, 'x')).toBe(t)
  })
})

describe('every card path that sends his words draws it at once', () => {
  const dir = path.join(__dirname, '../../web/src/components/org')
  /** The one sender of a reply on a card of a task below (replyBelow): it draws nothing, each card that calls it does. */
  const SENDER = 'thread-follow-up-send.ts'
  const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && f !== 'useOrgThreads.ts' && f !== SENDER)
  // A send from a card: his reply below (replyBelow, or replyOnOrgThread itself) or the thread's own Follow up / choice (onFollowUp(t.id, ...)).
  const SEND = /\breplyOnOrgThread\(|\breplyBelow\(|\bonFollowUp\(t\.id\b/g
  it('found the send paths', () => {
    const total = files.reduce((n, f) => n + (fs.readFileSync(path.join(dir, f), 'utf8').match(SEND)?.length ?? 0), 0)
    expect(total).toBeGreaterThanOrEqual(3)
  })
  for (const f of files) {
    it(f, () => {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      const sends = src.match(SEND)?.length ?? 0
      // The card's one path (useLeaveCard.ts) draws what its leave.words (a box's: leave.boxWords, by replyFromBox from a box or the card's foot) sends, at once or once it went.
      const draws = (src.match(/\bstate\.heard\(/g)?.length ?? 0) + (src.match(/\bleave\.(?:words|boxWords)\(|\breplyFromBox\(leave\b/g)?.length ?? 0)
        // A box's Reply handed that path: replyFromBox (thread-box-reply.tsx) sends through the leave.boxWords or leave.words of the card given.
        + (src.match(/\b(?:replyFromBox|sendsFrom)\(leave,/g)?.length ?? 0)
      // "Reply to thread..." handed the card's leave: every send of it is inside one (thread-leave-guard.test.ts).
      const byReply = src.match(/<LightReply\b[^\n]*\bleave=\{leave\}/g)?.length ?? 0
      // A pass-through (onSend={(text) => onFollowUp(t.id, text)}) on a card that is not waiting on him moves nothing.
      const passThrough = src.match(/onSend=\{\(text, images\) => onFollowUp\(t\.id, text, images\)\}/g)?.length ?? 0
      expect(draws + byReply, `${f}: ${sends} send(s), ${draws} state.heard call(s)`).toBeGreaterThanOrEqual(sends - passThrough)
    })
  }
})
