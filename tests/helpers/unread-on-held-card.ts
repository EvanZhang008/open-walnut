/** The card of a decision letter or a Board choice with an answer of its agent he has not read, and what the card says of it. */
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { status5Of } from '../../src/core/org/thread-status5.js'

type Raw = Record<string, any>
const ANSWER = 'rp-0000000000a1', WORDS = 'The soil is dry a hand deep.'

const change = (node: string, id: string, f: (t: Raw) => Raw) =>
  writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? f(t) as typeof t : t)) }, out: null }))

/** He asked on the card, and its agent answered in words. */
export function putUnread(node: string, id: string): Promise<unknown> {
  const at = new Date(Date.now() - 60_000).toISOString()
  return change(node, id, (t) => ({ ...t, messages: [...t.messages, {
    id: 'tm-0000000000a1', at, text: 'Is the soil dry?', asks: 'Is the soil dry?', via: 'follow-up', req: 7, round: 'G', answer: { text: WORDS, at },
    replies: [{ name: 'G1', id: ANSWER, at, filedAt: at, kind: 'answer', text: WORDS, from: 'answer', placed: true }],
  }] }))
}

const BESIDE = 'rp-0000000000a2';
/** An update he has not read in the very Request of the card's item, under its first post. */
export function putBeside(node: string, id: string): Promise<unknown> {
  const at = new Date(Date.now() - 50_000).toISOString()
  return change(node, id, (t) => ({ ...t, opener: { ...t.opener, replies: [...(t.opener.replies ?? []), { name: 'A9', id: BESIDE, at, filedAt: at, kind: 'update', text: 'The stakes are cut.', from: 'answer', placed: true }] } }))
}
/** What that update says, and the answer of the other Request (putUnread). */
export async function besideSays(node: string, id: string): Promise<{ beside: string; other: string; decide: number }> {
  const t = (await readThreads(node)).threads.find((x) => x.id === id)! as Raw, s = status5Of(t as never, Date.now()).messages as Raw
  return { beside: s[BESIDE], other: s[ANSWER], decide: waitingOnCard(t as never).length }
}

/** The close every such card got until 2026-12-28, whatever was unread on it. */
export const closedAsBefore = (node: string, id: string): Promise<unknown> =>
  change(node, id, (t) => ({ ...t, closed: { how: 'acked', at: t.replyAt, by: 'human', why: t.reply, reacted: true, told: true } }))

/** The card's word, its unread answer's, how many decisions wait on it, the choice he pressed, and how many questions it holds. */
export async function cardSays(node: string, id: string): Promise<Raw> {
  const t = (await readThreads(node)).threads.find((x) => x.id === id)! as Raw, s = status5Of(t as never, Date.now())
  const asks = [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.ask)
  return {
    head: s.thread, answer: (s.messages as Raw)[ANSWER], decide: waitingOnCard(t as never).length,
    picks: asks.map((r: Raw) => r.acted?.pick?.label), closed: !!t.closed,
  }
}
