/**
 * Guard for the class "a card line the turn accepted is listed on its reply whether or not it changed
 * the thread, whichever attempt wrote it" (src/core/org/turn-wrote.ts withTurnMarks, markTurnLines;
 * reply-card.ts writeCards calls it at the turn's end). A property over seeded random turns: threads
 * open and closed, attempts of the reply whose writes change some threads and repeat others (the
 * store marks only a change, withTurnWrites), then the end's listing of the accepted lines. After it
 * the reply row the mark names lists exactly the accepted open threads and the ones a write changed,
 * once each; a refused line (never passed in) and a closed thread are listed nowhere; a second
 * listing changes nothing.
 */
import { describe, it, expect } from 'vitest'
import { turnReplyRows, withTurnMarks, withTurnWrites, TURN_WRITES_MAX, type TurnRow, type TurnWrite } from '../../../src/core/org/turn-wrote.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

/** A small seeded generator (mulberry32): the same seed gives the same turns. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SID = 'sess-garden'
const T0 = Date.UTC(2026, 0, 1, 9, 0, 0)
const iso = (s: number) => new Date(T0 + s * 1000).toISOString()

function thread(id: string, closed: boolean, reply: string): OrgThread {
  return { id, title: id, state: 'answered', reply, messages: [], ...(closed ? { closed: iso(0) } : {}) } as unknown as OrgThread
}

describe('every accepted card line of a turn is listed on its reply', () => {
  it('over attempts, repeats, changes, refusals and closed threads (500 seeded turns)', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed)
      const n = 2 + Math.floor(r() * 5)
      let file: ThreadsFile = { taskId: 'lead', threads: Array.from({ length: n }, (_, i) => thread(`th-${seed}-${i}`, r() < 0.2, `kept ${i}`)) } as unknown as ThreadsFile
      const turn: TurnWrite = { sid: SID, at: iso(100), row: 'msg-reply' }
      const changed = new Set<string>()
      // One to three attempts of the reply (a Stop hook sent the earlier ones back), each writing through the store.
      const attempts = 1 + Math.floor(r() * 3)
      for (let a = 0; a < attempts; a++) {
        const made = { ...file, threads: file.threads.map((t) => (r() < 0.4 ? { ...t, reply: `${t.reply} +${a}` } : t)) }
        for (const t of made.threads) if (!t.closed && t.reply !== file.threads.find((x) => x.id === t.id)!.reply) changed.add(t.id)
        file = withTurnWrites(file, made, turn)
      }
      // The end's lines: each thread named or not; a named one accepted or refused (and then never passed in).
      const accepted = file.threads.filter(() => r() < 0.6).filter(() => r() < 0.8).map((t) => t.id)
      file = withTurnMarks(file, accepted, turn).file
      const listed = new Set([...accepted, ...changed].filter((id) => !file.threads.find((t) => t.id === id)!.closed))
      // Each listed thread holds the turn's mark once; no other thread holds it.
      for (const t of file.threads) {
        const mine = (t.turnWrites ?? []).filter((w) => w.sid === SID && w.at === turn.at)
        expect(mine.length, `seed ${seed} ${t.id}`).toBe(listed.has(t.id) ? 1 : 0)
        expect((t.turnWrites ?? []).length).toBeLessThanOrEqual(TURN_WRITES_MAX)
      }
      // Read as the chat reads it: the reply row the mark names lists exactly those.
      const rows: TurnRow[] = [
        { role: 'user', text: 'his message', timestamp: iso(90) },
        { role: 'assistant', text: 'The reply, after its rewrite.', timestamp: iso(99), msgId: 'msg-reply' },
      ]
      const marks = file.threads.flatMap((t) => (t.turnWrites ?? []).map((w) => ({ atMs: Date.parse(w.at), value: t.id, row: w.row })))
      const placed = turnReplyRows(rows, marks, { fromStart: true })
      expect((placed.get(1) ?? []).sort(), `seed ${seed}`).toEqual([...listed].sort())
      expect([...placed.keys()].filter((k) => k !== 1)).toEqual([])
      // A second listing (the same end heard again) changes nothing.
      const again = withTurnMarks(file, accepted, turn)
      expect(again.marked).toEqual([])
      expect(again.file).toBe(file)
    }
  })
})
