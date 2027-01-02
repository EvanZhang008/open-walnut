/**
 * By conversation, a swipe draws no conversation. A finger that comes to the list and leaves it is an enter and a leave of its
 * pointer, and each draws the list itself (useThreadsHold.ts: it takes the order on the page, and lets it go). The items under it
 * were handed functions made anew at every draw of the list, so their memo never held: every swipe drew every conversation on
 * the page twice, and the more of them he had scrolled by, the slower the next swipe was.
 *
 * Drawn by the pane's own list over the node's store, and counted by item (render-count.ts 'TimeItem'), on both looks of the
 * card. Made-up garden threads.
 */
import { describe, expect, it } from 'vitest'
import { act } from '../../web/node_modules/react/index.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import { status5Of } from '../../src/core/org/thread-status5'
import { named } from '../../src/core/org/which-message-name'
import { api, at, atRest, byTestId, counts, flags, listDraws, mountPane, replyOn, emit, rig, NODE } from './helpers/threads-pane-rig'

const ID = (n: number) => `th-vine${String(n).padStart(4, '0')}`
/** One card as the server sends it: its summary names the message it is. */
const thread = (n: number, over: Record<string, unknown> = {}): OrgThread => {
  const t = named({
    id: ID(n), title: `Vine row ${n}`, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(100 - n), tasks: [], reply: `Row ${n} is tied.`, replyIs: 'reply', replyAt: at(100 - n),
    messages: [{ id: `tm-vine${String(n).padStart(4, '0')}`, at: at(200), text: `How is vine row ${n}?`, via: 'chat', answer: { text: `Row ${n} is tied.`, at: at(100 - n) } }], ...over,
  })
  return { ...t, status5: status5Of(t as never, Date.now()) } as unknown as OrgThread
}
const BELOW = ID(13)
const items = () => [...rig.host.querySelectorAll('[data-testid="thread-time-item"]')]
/** The items drawn since the last call, each as often as it was. */
const drawn = (): string[] => {
  const c = counts(), out: string[] = []
  for (const k of Object.keys(c).filter((x) => x.startsWith('TimeItem@'))) { for (let i = 0; i < c[k]!; i++) out.push(k.slice('TimeItem@'.length)); delete c[k] }
  return out.sort()
}
const keyOn = (id: string, key: string) => act(async () => { byTestId(rig.host, id)!.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event('keydown', { bubbles: true, cancelable: true }), { key })) })

async function byConversation(light: boolean): Promise<void> {
  for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true
  flags.threads_light_card = light
  api.list = [...Array.from({ length: 12 }, (_, i) => thread(i + 1)), thread(13, { owner: { task_id: 'task-bed-0013', title: 'The lower terrace' } })]
  await mountPane()
  // The switches by their keys: this DOM has no radio a click picks.
  await keyOn('org-threads-view-time', 'Enter')
  await mountPane()
  await keyOn('org-threads-time-conversation', 'End')
  await mountPane()
  expect(items().length, 'each conversation is an item').toBe(12)
  drawn(); listDraws()
}
/** What the browser sends as the pointer comes to what it is over, or leaves the page. */
const pointer = (type: 'pointerover' | 'pointerout', y: number) => act(async () => { items()[3]!.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true }), { clientX: 120, clientY: y, relatedTarget: null, pointerType: 'touch' })) })

describe.each([['the card', false], ['the lighter card', true]] as const)('By conversation, %s', (_look, light) => {
  it('a finger that comes and leaves draws the list and none of its conversations', async () => {
    await byConversation(light)
    for (let swipe = 0; swipe < 3; swipe++) {
      await pointer('pointerover', 400 + swipe)
      await pointer('pointerout', 200)
      await atRest()
    }
    expect(listDraws(), 'the list heard each of them').toBeGreaterThanOrEqual(6)
    // The card of a task below is the list's own card, drawn by what the list knows now.
    expect(drawn().filter((id) => !id.includes(BELOW))).toEqual([])
  })

  it('an answer that came is drawn, after swipes too', async () => {
    await byConversation(light)
    await pointer('pointerover', 400)
    replyOn(ID(5), 'Row 5 needs a new wire.')
    await pointer('pointerout', 200)
    await emit('org-threads:changed', { taskId: NODE })
    await atRest()
    expect(drawn().some((id) => id.includes(ID(5)) || id.includes('tm-vine0005'))).toBe(true)
  })
})
