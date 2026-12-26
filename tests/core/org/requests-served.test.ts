/**
 * The Requests a thread is served with (src/core/org/requests-served.ts, experiment threads_request_response): the grouping
 * and the names the web's card draws by, sent to the phone. Made-up garden data.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { requestsField, servedRequests } from '../../../src/core/org/requests-served.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import type { RequestThread } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsDeltaForTesting, deltaAnswer } from '../../../src/web/routes/threads-delta-answer.js'
import { knownAnswerText } from '../../../src/web/routes/threads-known-digest.js'
import { requestHeads } from '../../../web/src/components/org/request-runs'

const at = (n: number): string => `2026-12-20T1${n}:00:00.000Z`
/** One message of his, request #n, with its answer under it. */
const his = (n: number, more: object = {}) => ({
  id: `tm-00000${n}`, at: at(n), text: `his words ${n}`, req: n,
  replies: [{ id: `rp-00000${n}`, at: at(n), text: `Answer ${n}.`, kind: 'answer' }], ...more,
})
const thread = (...messages: object[]): RequestThread => ({ id: 'th-000001', title: 'Beds', state: 'answered', openedAt: at(0), updatedAt: at(9), messages }) as unknown as RequestThread

beforeEach(() => { setReplyTag(true); setOneMatter(true); setReplyIsCard(true); setRequestResponse(true) })

describe('what is served', () => {
  it('two messages of one Request are one row, in the order he sent them, with its title and the line about it', () => {
    const t = thread(his(1, { asks: 'Depth of the bulbs', asksAbout: 'How deep they go in clay' }), his(2), his(3, { sameAs: 'tm-000001' }))
    expect(servedRequests(t)).toEqual([{ ids: ['tm-000001', 'tm-000003'], title: 'Depth of the bulbs', about: 'How deep they go in clay' }])
  })

  it('a title only a later message has names the whole Request', () => {
    expect(servedRequests(thread(his(1), his(2, { sameAs: 'tm-000001', asks: ' Depth in pots ' })))).toEqual([{ ids: ['tm-000001', 'tm-000002'], title: 'Depth in pots' }])
  })

  it('leaves out a line that only says the title again', () => {
    const about = (asksAbout: string) => servedRequests(thread(his(1, { asks: 'Move the roses', asksAbout })))[0]
    expect(about('Move the roses.')).not.toHaveProperty('about')
    expect(about('To the sunny side, before the frost')).toHaveProperty('about', 'To the sunny side, before the frost')
  })

  it('is absent where no agent titled any, and with the switch off', () => {
    expect(requestsField(thread(his(1), his(2)))).toEqual({})
    expect(requestsField(thread(his(1, { asks: '  ' })))).toEqual({})
    expect(requestsField({ id: 'th-1', messages: 3 })).toEqual({})
    const t = thread(his(1, { asks: 'Move the roses' }))
    expect(requestsField(t)).toEqual({ requests: [{ ids: ['tm-000001'], title: 'Move the roses' }] })
    setRequestResponse(false)
    expect(requestsField(t)).toEqual({})
  })

  it('says of each message what the card on the web says', () => {
    const t = thread(his(1, { replies: [] }), his(2, { asks: 'Water in summer', asksAbout: 'Twice a week or daily' }), his(3), his(4, { sameAs: 'tm-000002' }), his(5, { asks: 'Prune', asksAbout: 'Prune' }))
    const web = [...requestHeads(t as never)].filter(([, h]) => h.title).map(([id, h]) => [id, h.title, h.about])
    const phone = servedRequests(t).flatMap((r) => r.ids.map((id) => [id, r.title, r.about]))
    expect(phone.length).toBe(4)
    expect([...phone].sort()).toEqual([...web].sort())
  })
})

describe('a title that changed is another answer', () => {
  const body = (title: string) => {
    const t = thread(his(1, { asks: title }))
    return { task_id: 'n1', threads: [{ ...t, ...requestsField(t) }, { ...thread(his(2)), id: 'th-000002' }] }
  }

  it('to a client that holds the answer before it: the one thread comes, with its new title', () => {
    _resetThreadsDeltaForTesting()
    const first = deltaAnswer(body('Move the roses'), '') as { digest: string }
    expect(deltaAnswer(body('Move the roses'), first.digest)).toEqual({ unchanged: true, digest: first.digest })
    const next = deltaAnswer(body('Move the roses in spring'), first.digest) as unknown as { threads: Array<{ id: string; requests: unknown }> }
    expect(next.threads.map((t) => [t.id, t.requests])).toEqual([['th-000001', [{ ids: ['tm-000001'], title: 'Move the roses in spring' }]]])
  })

  it('and to one that reads whole answers', () => {
    const held = JSON.parse(knownAnswerText(JSON.stringify(body('Move the roses')), '')) as { digest: string }
    expect(knownAnswerText(JSON.stringify(body('Move the roses')), held.digest)).toContain('"unchanged":true')
    expect(knownAnswerText(JSON.stringify(body('Prune the roses')), held.digest)).toContain('"title":"Prune the roses"')
  })
})
