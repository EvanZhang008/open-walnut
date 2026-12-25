/** A record of his messages the size of a real lead's: 60 of them, about 20 KB, the oldest 40 on matters that are over. */
import type { UserAsk, UserAsksFile } from '../../src/core/sessions/user-asks-model.js'
import type { OrgThread } from '../../src/core/org/thread-types.js'

export const WORDS_T0 = Date.parse('2026-12-20T08:00:00Z')
export const wordsAt = (min: number): string => new Date(WORDS_T0 + min * 60_000).toISOString()
export const wordsId = (i: number): string => `ua-${String(i).padStart(4, '0')}`

export const askOf = (i: number, text: string, over: Partial<UserAsk> = {}): UserAsk => ({
  id: wordsId(i), at: wordsAt(i * 30), text, via: 'chat', state: 'closed', closedAt: wordsAt(i * 30 + 20), closedBy: 'report', ...over,
})

/** A thread that holds `asks`, one request each, answered; `extra` says how it stands. */
export const threadOf = (tno: number, asks: readonly UserAsk[], extra: Record<string, unknown> = {}, acted?: Record<string, unknown>): OrgThread => ({
  id: `th-${tno}`, tno, title: `Garden matter ${tno}`, state: 'answered', createdAt: asks[0]?.at, updatedAt: asks.at(-1)?.at, by: 'agent',
  messages: asks.map((a, k) => ({
    id: `m-${a.id}`, at: a.at, text: a.text, via: 'chat', answer: { text: 'The beds are planted.', at: a.closedAt ?? a.at }, req: tno * 100 + k, round: 'A',
    replies: [{ name: 'A1', at: a.closedAt ?? a.at, filedAt: a.closedAt ?? a.at, kind: 'answer', text: 'The beds are planted.', from: 'answer', ...(acted ? { acted: { at: wordsAt(60_000), ...acted } } : {}) }],
  })),
  ...extra,
}) as unknown as OrgThread

/** How his press of Acknowledge leaves a card, and what it stores on the result (tests/e2e/user-words-settled.test.ts makes both for real). */
export const ACKED = { state: 'pending', ackedAt: wordsAt(60_000), ackedResult: true }
export const HIS_PRESS = { how: 'ack', by: 'human' }

const LENGTHS = [90, 240, 610, 150, 420, 330, 780, 60, 200, 520]
const LINES = ['Plant the north bed first and keep the old hose where it is.', 'The orchard gate stays open until the last cart is in.',
  'Count the trees again before you order more stakes.', 'Acme delivers the soil, so leave the drive free.']
const wordsOf = (i: number): string => {
  let text = `Message ${i} about the garden.`
  for (let k = 0; text.length < LENGTHS[i % LENGTHS.length]; k++) text += `${k % 3 === 2 ? '\n' : ' '}${LINES[(i + k) % LINES.length]}`
  return `${text} End of ${i}.`
}

/** Messages 0 to 29 stand three to a thread he closed; 30 to 39 on a card each whose result he acknowledged; the rest nothing calls over. */
export function realSizeWords(): { file: UserAsksFile; threads: OrgThread[] } {
  const asks = Array.from({ length: 60 }, (_, i) => askOf(i, wordsOf(i)))
  const threads = Array.from({ length: 10 }, (_, t) => threadOf(t + 1, asks.slice(t * 3, t * 3 + 3), { closed: { how: 'done', at: wordsAt(2_000), by: 'human' } }))
  threads.push(...asks.slice(30, 40).map((a, k) => threadOf(11 + k, [a], ACKED, HIS_PRESS)))
  return { file: { version: 1, taskId: 't1', asks }, threads }
}
