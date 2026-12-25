/**
 * What the step `words_and_decision` left on a store (made once on every node, 2026-12-24; its code is gone from
 * src/core/org/thread-one-shape-steps.ts), so a test can take it back as it stands on a server that made it: of each write
 * of a thread (`write`), the last question holds the words said before it, and those are gone from the thread.
 */
import type { inShape as InShapeFn } from '../../src/core/org/thread-one-shape-steps.js'

type InShape = typeof InShapeFn
type Raw = Record<string, any>
const headsOf = (t: Raw): Raw[] => [t.opener, ...(t.messages ?? [])].filter((h) => Array.isArray(h?.replies))

function joinedOnce(kept: Raw): { made: Raw; joined: Raw[]; twice: number } {
  const made = structuredClone(kept), joined: Raw[] = []
  let twice = 0
  const all = headsOf(made).flatMap((head) => (head.replies as Raw[]).map((r) => ({ head, r })))
  for (const write of new Set(all.map((x) => x.r?.write).filter(Boolean))) {
    const its = all.filter((x) => x.r.write === write), ask = its.filter((x) => x.r.kind === 'ask').at(-1)
    for (const x of ask ? its.filter((y) => y.r.kind !== 'ask').reverse() : []) {
      const { id, n: _n, told: _t, acted: _a, ...rest } = x.r, { head, r } = ask!
      const one = { ...rest, ...r, from: 'answer', text: r.text.includes(x.r.text) ? r.text : `${x.r.text}\n\n${r.text}` }
      head.replies = head.replies.map((y: Raw) => (y === r ? one : y)); x.head.replies = x.head.replies.filter((y: Raw) => y !== x.r); ask!.r = one
      twice += x.r.text.length + r.text.length - one.text.length
      joined.push({ head: head.id, into: r.id, from: x.head.id, gone: id, unread: true })
    }
  }
  return { made, joined, twice }
}

/** `today` with that step made between the two that still are. */
export const withWordsAndDecision = (today: InShape): InShape => (kept, read, now, steps, named) => {
  if (!steps.includes('words_and_decision')) return today(kept, read, now, steps, named)
  const first = today(kept, read, now, steps.filter((s) => s === 'told'), named), { made, joined, twice } = joinedOnce(first.made)
  const last = today(made, read, now, steps.filter((s) => s === 'said_once'), named), step = 'words_and_decision' as const, its = joined as typeof last.joined
  return {
    ...last, changes: first.changes || !!its.length || last.changes, before: first.before, faults: [...first.faults, ...last.faults], joined: [...its, ...last.joined], twice: twice + last.twice,
    stages: [...first.stages, ...(its.length ? [{ step, made, joined: its }] : []), ...last.stages], by: [[step, { made, joined: its, two: [], twice }], ...last.by],
  }
}
