/**
 * A decision card the node moves out of what waits on him is drawn, greyed, as it stood: its choices where
 * they were (web/src/components/org/ack-stay-draw.ts greyedLive, CHOICE_FIELDS), on the road his own choice
 * takes. The write that moves it takes the choices off the row (threads-model.ts: they go when it leaves
 * needs), and drawn without them the greyed card got shorter and its neighbours moved (2026-12-24, QA: 54 px at
 * 1440 wide, 94 and 117 px at 390). What the node writes on it during the stay is still drawn. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS } from '../../web/src/components/org/ack-stay'
import { CHOICE_FIELDS, drawStays } from '../../web/src/components/org/ack-stay-draw'
import { goneBetween, stayGone } from '../../web/src/components/org/gone-stay'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A decision that waits on him: which mulch for the roses, two choices. */
const ASKS = {
  id: 'th-mulch0000001', title: 'mulch for the roses', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), replyAt: iso(-10),
  reply: 'Bark or compost?', ask: 'Which mulch?', options: [{ id: 'o-bark', label: 'Pine bark' }, { id: 'o-compost', label: 'Leaf compost' }],
  messages: [{ id: 'tm-mulch000001', at: iso(-20), text: 'The beds are weeded.', via: 'chat', answer: { text: 'Good.', at: iso(-15) }, readAt: iso(-12) }],
} as unknown as OrgThread
/** The node took its ask back and works on: the store keeps no choices on a thread that left needs. */
const { options: _options, needsAt: _needsAt, ask: _ask, ...REST } = ASKS as unknown as Record<string, unknown>
const WORKS = { ...REST, state: 'working', by: 'task:plot-1', updatedAt: iso(1) } as unknown as OrgThread
const at = T0 + 90_000

describe('a decision card the node moved is drawn greyed as it stood', () => {
  const m = stayGone(NO_STAYS, goneBetween([ASKS], [WORKS], () => true, at), at)

  it('the fixture: the node\'s write is a stay of the card', () => {
    expect(m.stays.get(ASKS.id)?.gone).toBe(WORKS)
  })

  it('its decision and its choices are drawn as before the write', () => {
    const [drawn] = drawStays([WORKS], m)!
    for (const k of CHOICE_FIELDS) expect(drawn![k], k).toEqual(ASKS[k])
    expect(drawn!.options).toEqual(ASKS.options)
    expect(drawn!.state).toBe('needs')
  })

  it('what the node writes on it during the stay is drawn on it', () => {
    const more = { ...WORKS, updatedAt: iso(2), messages: [...WORKS.messages, { id: 'tm-mulch000002', at: iso(2), text: 'Fetching the bark first.', via: 'node' }] } as unknown as OrgThread
    const [drawn] = drawStays([more], m)!
    expect(drawn!.messages.map((x) => x.id)).toEqual(['tm-mulch000001', 'tm-mulch000002'])
    expect(drawn!.options).toEqual(ASKS.options)
  })
})
