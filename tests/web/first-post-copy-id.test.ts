/**
 * The first post's copy among its replies has the post's own id since 2026-12-29 (src/core/org/thread-message-fields.ts copyNamed);
 * a store from before has it with none. The page says and counts the same of both, and a press reads the same messages.
 * Threads of every shape, from a seed. Made-up orchard words.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { copyNamed } from '../../src/core/org/thread-message-fields'
import { status5Of } from '../../src/core/org/thread-status5'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { requestHeads } from '../../web/src/components/org/request-runs'
import { boxesReadWith, leftOnPress } from '../../web/src/components/org/thread-pressed'
import { boxesIn, byConversation } from '../../web/src/components/org/thread-time-model'
import { MADE_UP_NOW as NOW, madeUpThread, seeded } from '../helpers/made-up-threads'
import { requestSwitches } from '../helpers/request-page'

type Raw = Record<string, any>
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const serve = (t: object) => ({ ...t, status5: status5Of(t as never, NOW) }) as unknown as OrgThread
const POST = 'rp-0000000000f0'
/** A made-up thread whose first post is numbered and has its copy, read or not, a later message under it or none. */
function shape(random: () => number, i: number): Raw {
  const t = JSON.parse(JSON.stringify(madeUpThread(random, i))) as Raw, when = at(900), acted = random() < 0.5 ? { acted: { at: at(800), how: 'ack', by: 'human' } } : {}
  const text = `The far bed is dug, row ${i}.`, copy = { name: 'Q1', at: when, filedAt: when, kind: 'update', text, from: 'opener', ...acted }
  const more = random() < 0.4 ? [{ name: 'Q2', id: 'rp-0000000000f1', at: at(700), filedAt: at(700), kind: 'update', from: 'summary', text: `It is sown too, row ${i}.` }] : []
  return { ...t, id: `th-${String(i).padStart(12, '0')}`, opener: { id: POST, n: 900, at: when, text, from: 'node', by: 'agent', req: 90, round: 'Q', replies: [copy, ...more] } }
}
/** Its boxes, the word and the keys of each message in them, its Requests, and what a press on an unread one reads. */
function drawn(raw: Raw): unknown {
  const t = serve(raw), items = byConversation([t], new Set(), NOW, { decision: (x) => ({ stored: x, decides: x.state === 'needs' && !x.closed }), everyAck: true, once: true, status: true, joined: true })
  const boxes = items.flatMap((c) => boxesIn(c)).map((b) => { const { before, after } = besideOwn(b); return [b.kind, b.ack, [...before, ownWords(b), ...after].map((p) => eachOf(t, b, p))] })
  return { status: (t as Raw).status5, boxes, heads: requestHeads(t as never), with: boxesReadWith(t), press: leftOnPress(t, [{ id: POST }], NOW) }
}
/** What its id adds to its box and nothing else: he can mark it unread, and a Reply on it names it. */
const ADDS = [`"unread":["${POST}"],`, `,"reply":{"id":"${POST}","at":"${at(900)}"}`]

beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))

it('the page says the same of a first post with its id on the copy and without, and offers its Mark unread only with it', () => {
  const random = seeded(7), off: unknown[] = []
  let marks = 0
  for (let i = 0; i < 400; i++) {
    const t = shape(random, i), named = { ...t, opener: copyNamed(t.opener) }
    expect(named.opener.replies[0].id).toBe(POST)
    const [was, is] = [t, named].map((x) => JSON.stringify(drawn(x))) as [string, string]
    expect(ADDS.some((x) => was.includes(x))).toBe(false)
    if (is.includes(ADDS[0]!)) marks++
    if (was !== ADDS.reduce((x, y) => x.replaceAll(y, ''), is)) off.push([i, was, is])
  }
  expect(off.slice(0, 1), `${off.length} of 400`).toEqual([])
  expect(marks, 'an acknowledged one can be marked unread').toBeGreaterThan(100)
})
