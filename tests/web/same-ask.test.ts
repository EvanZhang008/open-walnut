import { describe, expect, it } from 'vitest'
import { sameAsk } from '../../web/src/components/org/same-ask'
import type { OrgThread } from '../../web/src/api/org-threads'

const reply = (extra: object) => ({ name: 'A1', id: 'rp-1', at: '2026-01-01T10:00:00.000Z', kind: 'ask', from: 'summary', text: 'The shed is faded.', ask: 'Repaint the shed now?', ...extra })
const thread = (replies: object[], askId: string | undefined = 'ask-paint') => ({
  id: 'th-0a1b2c3d4e5f', title: 'The shed', state: 'needs', ask: 'Repaint the shed this week?', ...(askId ? { askId } : {}),
  messages: [{ id: 'tm-0a1b2c3d4e5f', at: '2026-01-01T09:00:00.000Z', text: 'How is the shed?', replies }],
}) as unknown as OrgThread

describe('a chat card gives way to its thread\'s words only for the decision its own message put', () => {
  it('the message stored the decision the thread waits with, whatever either says by now', () => {
    expect(sameAsk(thread([reply({ askId: 'ask-paint', write: 'msg-1' })]), 'msg-1')).toBe(true)
    expect(sameAsk(thread([reply({ askId: 'ask-paint', msgId: 'msg-1' })]), 'msg-1')).toBe(true)
  })
  it('another decision keeps the card\'s words, the very same question and time included', () => {
    expect(sameAsk(thread([reply({ askId: 'ask-beds', write: 'msg-1', ask: 'Repaint the shed this week?' })]), 'msg-1')).toBe(false)
    expect(sameAsk(thread([reply({ askId: 'ask-paint', write: 'msg-2' })]), 'msg-1')).toBe(false)
  })
  it('with an id missing on either side nobody knows: both are shown', () => {
    expect(sameAsk(thread([reply({ write: 'msg-1' })], undefined), 'msg-1')).toBe(false)
    expect(sameAsk(thread([reply({ askId: 'ask-paint' })]), 'msg-1')).toBe(false)
    expect(sameAsk(thread([reply({ askId: 'ask-paint', write: 'msg-1' })]), undefined)).toBe(false)
  })
})
