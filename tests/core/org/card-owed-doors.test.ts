/**
 * Guard (src/core/org/card-owed.ts, card-owed-doors.ts): every door that reads a card that asks the
 * user (card-whole.ts WholeDoor, and every caller of cardNotWholeRefusal) has a registered way to
 * read its stored card again and to tell its writer, and arms the owed read after its write
 * (2026-12-04: a task's ask the model gave no answer for at its door stood unread for three days).
 * A new door fails here until it registers both. Read from the source; nothing runs.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { OWED_DOORS } from '../../../src/core/org/card-owed-doors.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8')
function walk(dir: string, out: Array<{ f: string; s: string }> = []): Array<{ f: string; s: string }> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push({ f: path.relative(SRC, p).split(path.sep).join('/'), s: fs.readFileSync(p, 'utf8') })
  }
  return out
}
const all = walk(SRC)

/**
 * Each file that reads a card at its door, the file whose write arms the owed read after it, and the
 * face builder the door and the later read share (one builder of each door's face).
 */
const DOOR_FILES: Record<string, { door: string; arms: string; face: string }> = {
  'core/org/threads-store.ts': { door: 'thread', arms: 'core/org/threads-store.ts', face: 'askFaceFor' },
  'core/sessions/report-set.ts': { door: 'report', arms: 'core/sessions/report-set.ts', face: 'reportFace' },
  'core/human-inbox/user-kind-letter.ts': { door: 'letter', arms: 'core/human-inbox/letter-ops.ts', face: 'letterFace' },
  'core/boards/choice-same-ask.ts': { door: 'choice', arms: 'web/routes/board-v1.ts', face: 'choiceFace' },
}

describe('every door of a card that asks him can read its stored card again and tell its writer', () => {
  it('the doors of card-whole.ts are exactly the doors registered, each with its three ways back', () => {
    const union = /export type WholeDoor = ([^;]+);/.exec(read('core/org/card-whole.ts'))?.[1] ?? ''
    const doors = [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
    expect(doors.length).toBeGreaterThan(0)
    expect(Object.keys(OWED_DOORS).sort(), 'a new WholeDoor registers its owed read in card-owed-doors.ts').toEqual(doors)
    for (const [door, d] of Object.entries(OWED_DOORS)) {
      for (const way of ['card', 'standing', 'keep'] as const) expect(typeof d[way], `${door}.${way}`).toBe('function')
    }
  })

  it('every caller of cardNotWholeRefusal is a listed door, reads with its door\'s face builder, and arms the owed read after its write', () => {
    const callers = all.filter(({ f, s }) => f !== 'core/org/card-whole.ts' && /(?<!function )\bcardNotWholeRefusal\(/.test(s))
    expect(callers.map((c) => c.f).sort(), 'a new door: list it here, register it in card-owed-doors.ts, arm afterDoorWrite after its write').toEqual(Object.keys(DOOR_FILES).sort())
    const owed = read('core/org/card-owed-doors.ts')
    for (const { f, s } of callers) {
      const { door, arms, face } = DOOR_FILES[f]!
      // The door literal it reads under.
      expect(s, f).toMatch(new RegExp(`cardNotWholeRefusal\\([\\s\\S]{0,400}?'${door}'`))
      // The face it reads is the one the later read rebuilds from the stored card.
      expect(s, `${f} reads its card with ${face}`).toMatch(new RegExp(`cardNotWholeRefusal\\(\\s*(?:face|${face}\\()`))
      if (face !== 'askFaceFor') expect(s, `${f} defines ${face}`).toMatch(new RegExp(`export function ${face}\\(`))
      expect(owed, `card-owed-doors.ts rebuilds the ${door} card with ${face}`).toContain(face)
      // After the write: a card with no verdict is read again soon.
      expect(read(arms), `${arms} arms the owed read`).toMatch(new RegExp(`afterDoorWrite\\('${door}'`))
    }
    // threads-store reads its face with askFaceFor right before the call.
    expect(read('core/org/threads-store.ts')).toMatch(/const face = await askFaceFor\(taskId, t\);\s*\/\/[^\n]*\n\s*const read = await cardNotWholeRefusal\(face, 'thread'/)
  })

  it('the owed read tells the writer in the door\'s own words, and the clocks call it', () => {
    const owed = read('core/org/card-owed.ts')
    expect(owed).toMatch(/notWholeGap\(door, missing, full, places\)/)
    // After the turn the writer runs (thread-audit-tell.ts sends its notes so).
    expect(owed).toMatch(/sendMessageToSession\([\s\S]{0,600}?afterTurn: true/)
    // The needs re-check's clock starts the pass and never waits on it.
    expect(read('core/sessions/needs-recheck.ts')).toMatch(/void import\('\.\.\/org\/card-owed\.js'\)\.then\(\(m\) => m\.runOwedReads\(\)\)/)
    // Neither re-check waits on a model call before its note (2026-12-04 review: one pass could outlast its tick).
    for (const f of ['core/sessions/needs-recheck.ts', 'core/sessions/letter-recheck.ts']) expect(read(f), f).not.toMatch(/\breadOwed\w*\(/)
  })
})
