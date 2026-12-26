/** Made-up threads of the requests layer in every shape his messages and their replies take, for a check over all of them. */
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const T0 = Date.now()
export const ago = (min: number): string => new Date(T0 - min * 60_000).toISOString()
/** The words that ask him to read them; one reply filed under two messages is one. */
export const asking = (t: OrgThread): string[] => {
  const of = status5Of(t as never, Date.now()).messages
  const all = t.messages.flatMap((m) => (m as { replies?: Array<{ id: string; text: string }> }).replies ?? [])
  return [...new Set(all.filter((r) => of[r.id] === 'read').map((r) => r.text))].sort()
}

let made = 0
type Kind = 'answer' | 'update'
const reply = (name: string, kind: Kind, min: number, acked = false) => { made += 1; return { id: `rp-${String(made).padStart(12, '0')}`, name, kind, text: `Bed ${made} is dug and warm enough.`, at: ago(min), filedAt: ago(min), from: kind === 'answer' ? 'answer' : 'summary', placed: true, ...(acked ? { acted: { how: 'ack', at: ago(1) } } : {}) } }
/** Messages of his with their replies: `u` an update, `a` an answer, a capital one he acknowledged. */
export const shapedThread = (id: string, shape: readonly string[], state: 'answered' | 'working') => {
  let min = 90
  const messages = shape.map((s, i) => {
    const asked = ago(min -= 3)
    const replies = [...s].map((c, j) => reply(`A${j + 1}`, c.toLowerCase() === 'a' ? 'answer' : 'update', (min -= 3), c !== c.toLowerCase()))
    const own = replies.filter((r) => r.from === 'answer').pop()
    return { id: `tm-${id.slice(-10)}${i}0`, at: asked, text: `When is bed ${i + 1} dug?`, via: 'chat', by: 'human', readsNothing: true, req: i + 1, round: 'A', replies, ...(own ? { answer: { text: own.text, at: own.at, part: true } } : {}) }
  })
  const summary = messages.flatMap((m) => m.replies).filter((r) => r.from === 'summary').pop()
  return { id, title: 'Beds by the wall', titled: true, state, tno: 1, by: 'agent', createdAt: ago(95), updatedAt: ago(1), messages, ...(summary ? { reply: summary.text, replyAt: summary.at } : {}) }
}
export type Shaped = ReturnType<typeof shapedThread>
export const SHAPES = [['a'], ['u'], ['aa'], ['au'], ['ua'], ['uu'], ['aua'], ['Aa'], ['aA'], ['a', 'a'], ['u', 'a'], ['aa', 'u'], ['a', ''], ['ua', 'uu', 'a'], ['A', 'a', 'u']] as const
