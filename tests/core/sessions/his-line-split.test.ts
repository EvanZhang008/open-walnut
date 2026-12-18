/**
 * The one split of a user line into his words and Walnut's (core/sessions/his-rows-own.ts
 * splitHisLine), and the readers that hand owed lines on as "from the user" (2026-12-18 audit: 52% of
 * his lines in a day's sample also held Walnut's notices, which the CLI joins into his line).
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { personLinesOwn, splitHisLine } from '../../../src/core/sessions/his-rows-own.js'
import { resendNoteText as fullResend } from '../../../src/core/sessions/context-full-recovery.js'
import { carryNoteText, resendNoteText as safeguardResend } from '../../../src/core/sessions/safeguard-stop.js'

const NOTICE = '<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes of tasks you follow, not a work request">\nA task you follow changed its status:\n- "Prune the roses" (t-roses): Completed.\n</walnut-message>'
const HIS = 'order the compost, the big bags'
const AT = '2026-12-18 09:00 UTC'

describe('splitHisLine', () => {
  it('his words, with a notice after and before them: his part alone, the notices whole', () => {
    for (const line of [`${HIS}\n\n${NOTICE}`, `${NOTICE}\n\n${HIS}`]) {
      expect(splitHisLine(line)).toEqual({ his: HIS, rest: NOTICE })
    }
  })

  it('a line of Walnut\'s notices alone has no words of his', () => {
    expect(splitHisLine(NOTICE)).toEqual({ his: '', rest: NOTICE })
    expect(splitHisLine(`${NOTICE}\n\n${NOTICE}`).his).toBe('')
    expect(personLinesOwn([{ text: NOTICE, sentBy: 'person' as const, at: AT }])).toEqual([{ text: NOTICE, sentBy: 'agent', at: AT }])
  })

  it('a line with nothing beside his words is his whole', () => {
    expect(splitHisLine(HIS)).toEqual({ his: HIS, rest: '' })
  })

  it('personLinesOwn: a person\'s line becomes Walnut\'s part, then his; another sender\'s stays', () => {
    const rows = [{ text: `${HIS}\n\n${NOTICE}`, sentBy: 'person' as const, at: AT }, { text: NOTICE, sentBy: 'agent' as const, at: AT }]
    expect(personLinesOwn(rows)).toEqual([
      { text: NOTICE, sentBy: 'agent', at: AT }, { text: HIS, sentBy: 'person', at: AT }, { text: NOTICE, sentBy: 'agent', at: AT },
    ])
  })
})

describe('a resend hands on only his words as "from the user"', () => {
  const owed = [{ text: `${HIS}\n\n${NOTICE}`, sentBy: 'person' as const, at: AT }]
  const userItems = (note: string) => [...note.matchAll(/--- Message \d+ of \d+, from the user, at [^\n]* ---\n([\s\S]*?)(?=\n\n--- Message|$)/g)].map((m) => m[1]!.trim())

  it('after the context filled (context-full-recovery.ts)', () => {
    const note = fullResend(owed, undefined)
    expect(userItems(note)).toEqual([HIS])
    expect(note).toContain('from Walnut or another task')
  })

  it('after a safeguard switch (safeguard-switch.ts hands safeguard-stop.ts the split rows)', () => {
    expect(userItems(safeguardResend('Opus', 'Fable', 1, undefined, personLinesOwn(owed)))).toEqual([HIS])
    expect(userItems(carryNoteText(personLinesOwn(owed)))).toEqual([HIS])
  })
})
