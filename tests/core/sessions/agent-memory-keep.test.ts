/**
 * What a whole rewrite of an agent's own MEMORY.md leaves out (src/core/sessions/agent-memory-keep.ts).
 * 2026-11-29, the org reflection: two VPs compacting their files dropped rules other agents had given
 * them, silently, and repeated the mistakes the rules were for.
 */
import { describe, it, expect } from 'vitest'
import { guardOf, keepGuarded, KEPT_HEADING, rewriteLeft, stillLeft, writerTag } from '../../../src/core/sessions/agent-memory-keep.js'

const RULE = '  - Housekeeping alarms get agent-ack. So do reports that ask nothing of him: a subtask result I handled, an audit he already read.'
const SO_DO = 'So do reports that ask nothing of him: a subtask result I handled, an audit he already read.'
const AUDIT = '- One audit = one message: the final report, never one per finding.'

// A lead's file as they grow: a few sections, long lines, a table and a code block (about 3,500 characters).
function bigFile(extra: string[]): string {
  const lines = [
    '# Garden lead memory',
    '## Open',
    '- The fence supplier answers by Friday; if not, call the second supplier on the list in notes/suppliers.md.',
    '- The watering timer on the north bed skips Sundays since the last firmware update; the vendor ticket is still open.',
    '- Tomato seedlings move outside once the night stays above ten degrees for a week; check the forecast each Monday.',
    '## Rules',
    ...extra,
    '- Every bed change goes on the board with its date, so the weekly digest can say what moved.',
    '- A task that waits on the weather parks with a trigger on the forecast, never a reminder to the user.',
    '## Facts',
    '| Bed | Plant | Planted |',
    '|---|---|---|',
    '| north | tomatoes | 2026-04-02 |',
    '| south | beans | 2026-04-10 |',
    '```sh',
    'garden-cli water --bed north --minutes 12 && garden-cli log --since yesterday',
    '```',
  ]
  for (let i = 0; i < 20; i++) lines.push(`- Note ${i}: the compost bin number ${i} was turned on day ${i * 3} and its temperature logged in the sheet for week ${i}.`)
  return lines.join('\n')
}

describe('a rewrite of MEMORY.md', () => {
  it('names a sentence it rewrote away, not one it kept in other words', () => {
    // The 11-27 shape: the line kept its first sentence and lost the second.
    expect(rewriteLeft(RULE, '  - Housekeeping alarms (watches, status changes) get agent-ack.').dropped).toEqual([SO_DO])
    expect(rewriteLeft(RULE, RULE.toUpperCase()).dropped).toEqual([])
    // Two lines merged into one, said shorter: kept.
    expect(rewriteLeft('- The supplier answers by Friday.\n- The supplier is Acme Corp in Ohio.', '- Supplier Acme Corp (Ohio) answers by Friday.').dropped).toEqual([])
    // A moderate rewording keeps it.
    expect(rewriteLeft(AUDIT, '- One audit is one message: the final report, never a message per finding.').dropped).toEqual([])
    // Chinese text is read by character pairs: "one audit sends only one message, the final report".
    expect(rewriteLeft('- \u4e00\u6b21\u5ba1\u8ba1\u53ea\u53d1\u4e00\u6761\u6d88\u606f\uff0c\u5c31\u662f\u6700\u540e\u7684\u62a5\u544a\u3002', '- \u522b\u7684\u4e8b\u60c5\u5df2\u7ecf\u5b8c\u6210').dropped).toHaveLength(1)
    // Headings, table rules and code are never listed.
    expect(rewriteLeft('# A heading of many words here\n|---|---|\n```\nconst x = one two three\n```', '').dropped).toEqual([])
  })

  // 2026-11-29 review: shared filler pairs and clause tails let a dropped rule count as kept.
  it('a short rule beside a kept line on the same subject, or a clause after ";", is still named', () => {
    expect(rewriteLeft('- Audit reports go to the thread as one message. Audit reports never go to the inbox.', '- Audit reports go to the thread as one message.').dropped)
      .toEqual(['Audit reports never go to the inbox.'])
    expect(rewriteLeft('- So do reports that ask nothing of him.', '- Reports go to the board; nothing that is routine goes to the user.').dropped).toHaveLength(1)
    expect(rewriteLeft('- Housekeeping alarms get agent-ack; reports asking nothing get it too.', '- Housekeeping alarms get agent-ack.').dropped)
      .toEqual(['reports asking nothing get it too.'])
    expect(rewriteLeft('- Send one digest for the whole team today. 2 audits on one day go in one message.', '- Send one digest for the whole team today.').dropped)
      .toEqual(['2 audits on one day go in one message.'])
  })

  it('a listed sentence put back since is not asked for again; the count of more stays', () => {
    expect(stillLeft(['One audit is one message: the final report.', 'The gate sticks in the rain.', '(and 3 more)'], '- 2026-11-29: One audit is one message, the final report.'))
      .toEqual(['The gate sticks in the rain.', '(and 3 more)'])
    const many = Array.from({ length: 20 }, (_, i) => `- Rule number ${i} about bed ${i} watering on day ${i}.`).join('\n')
    const left = rewriteLeft(many, '# empty').dropped
    expect(left).toHaveLength(12)
    expect(left[11]).toBe('(and 9 more)')
  })

  it('in a realistic file, finds exactly the two rules a compaction dropped, whatever else stays', () => {
    const before = bigFile([RULE, AUDIT])
    expect(before.length).toBeGreaterThan(3000)
    // The compaction: drops the 20 compost notes for one line, keeps the first sentence of RULE, loses AUDIT.
    const after = bigFile(['  - Housekeeping alarms get agent-ack.'])
      .split('\n').filter((l) => !l.startsWith('- Note ')).concat('- Compost bins 0 to 19 were turned and logged; see the sheet.').join('\n')
    const left = rewriteLeft(before, after).dropped
    expect(left).toContain(SO_DO)
    expect(left).toContain('One audit = one message: the final report, never one per finding.')
    // The notes it folded into one line are listed too (each is a sentence that left), capped.
    expect(left.length).toBeLessThanOrEqual(12)
    // Nothing that stayed is named.
    expect(left.join('\n')).not.toMatch(/fence supplier|watering timer|weekly digest/)
  })

  it('guards a line another writer or the user wrote, and one holding his words; never one of the owner\'s own', () => {
    const other = `- 2026-11-29 ${writerTag({ by: 'task:x', by_name: 'the Walnut VP' })}: One audit is one message.`
    expect(other).toContain('(by the Walnut VP)')
    expect(guardOf(other)).toBe('another')
    expect(guardOf(`- 2026-11-29 ${writerTag({ by: 'human' })}: Keep the blue paint.`)).toBe('another')
    // A writer name with brackets cannot break the mark.
    expect(guardOf(`- 2026-11-29 ${writerTag({ by: 'task:y', by_name: 'the task "Fix (north) fence"' })}: x y z`)).toBe('another')
    expect(guardOf('- His words: "never water the roses at noon".')).toBe('his_words')
    expect(guardOf('- The user said the fence can wait until spring.')).toBe('his_words')
    expect(guardOf('- \u4ed6\u7684\u539f\u8bdd\uff1a\u4e0d\u8981\u95ee\u6211')).toBe('his_words')
    expect(guardOf('- The user (2026-11-20): "one audit, one message".')).toBe('his_words')
    expect(guardOf("- In user's own words, the fence waits.")).toBe('his_words')
    // Only right after the date: "(by the way)" later in a line is no writer.
    expect(guardOf('- 2026-11-29: the gate sticks (by the way) in the rain.')).toBeNull()
    expect(guardOf(RULE)).toBeNull()
    expect(rewriteLeft(`${other}\n${RULE}`, '# empty').guarded).toEqual([other])
  })

  // 2026-12-17 audit: a VP's rewrite let 13 lines of the user's words go, each written as a quote with no
  // "he said". Every way a node writes a quote down is his words; a quoted word inside a sentence is not.
  it.each([
    ['a label, a date and a colon before it', '- Paint (03-12): "keep the blue paint on the north gate"'],
    ['a date and a colon', '- 04-16: "why are the beans not in yet"'],
    ['curly quotes', '- Compost (04-12): \u201cturn the bins every third day\u201d'],
    ['corner brackets and a full-width colon', '- \u8bf4\u660e (03-12)\uff1a\u300c\u4e0d\u8981\u95ee\u6211\u4e86\u300d'],
    ['a line that opens with a quote', '- "the south bed gets the beans this year"'],
    ['a quote in brackets after its words', '- Shed: the old mower is idle ("lend it to the neighbours"); sent on'],
    ['a full date', '- Shed (2026-04-12): "lend the mower to the neighbours"'],
  ])('a quote written as %s is his words', (_how, line) => {
    expect(guardOf(line)).toBe('his_words')
  })

  it.each([
    ['a quoted word in a sentence', '  - Queues: an HTTP 200 with a "Rate exceeded" body is a throttled read.'],
    ['a short quoted token after a dated label', '- Error (04-12): "x"'],
    ['an undated label before a quote, often the writer\'s own', '- Status: "waiting on review"'],
    ['an unclosed quote', '- Paint (03-12): "keep the blue'],
    ['a quoted command a sentence goes on about', '- "make land" runs the guards first'],
    ['a call\'s quoted argument', '- call log.info("readback stated") once'],
    ['no quote at all', '- The south bed is planted; beans since April.'],
  ])('%s is not his words', (_how, line) => {
    expect(guardOf(line)).toBeNull()
  })

  // 2026-12-17 fuzz: a dropped quote of his counted as kept by another quote of his that shared most of its words.
  it('a line quoting him is kept only while each of its quotes stays word for word', () => {
    const a = '- Paint (03-12): "keep the blue paint on the north gate fence"'
    const b = '- Gate (03-14): "paint the north gate fence blue again in spring"'
    expect(rewriteLeft(`${a}\n${b}`, b).guarded).toEqual([a])
    // Merged into one line of his with both quotes word for word: kept; a merged line that no longer reads as his is not.
    expect(rewriteLeft(`${a}\n${b}`, '- Paint (03-12): "keep the blue paint on the north gate fence"; gate (03-14): "paint the north gate fence blue again in spring"').guarded).toEqual([])
    expect(rewriteLeft(`${a}\n${b}`, '- Paint and gate (03-12, 03-14): "keep the blue paint on the north gate fence"; "paint the north gate fence blue again in spring"').guarded).toEqual([a, b])
    // A short quote first never makes the gap after it a quote: the long one must stay.
    const short = '- He said "no" to "talk to the subtasks first"'
    expect(rewriteLeft(short, '- The gate is done; we talk to the supplier.').guarded).toEqual([short])
    // A quote's words in a line that is no quote of his, or in code, keep nothing.
    expect(rewriteLeft(a, '- We will not keep the blue paint on the north gate fence shut.').guarded).toEqual([a])
    expect(rewriteLeft(a, '```\n"keep the blue paint on the north gate fence"\n```').guarded).toEqual([a])
    // The same quote said again in a line of his: kept, never put back twice.
    expect(keepGuarded(a, '* again Paint (03-12): "keep the blue paint on the north gate fence"').kept).toEqual([])
    // His own append is his words: kept word for word, its bullet and end mark aside.
    const own = '- 2026-11-29 (by the user): Keep the blue paint on the gate.'
    expect(rewriteLeft(own, '- 2026-11-29 (by the user): keep the blue paint, gate too.').guarded).toEqual([own])
    expect(rewriteLeft(own, '* 2026-11-29 (by the user): Keep the blue paint on the gate').guarded).toEqual([])
    // His words told without a quote stay as the line was: said shorter, the line is kept too; a new bullet or end mark is the same line.
    expect(rewriteLeft('- The user said the fence waits.', '* The user said the fence waits').guarded).toEqual([])
    expect(rewriteLeft('- The user said the fence can wait until spring.', '- The user said the fence waits until spring.').guarded).toEqual(['- The user said the fence can wait until spring.'])
    expect(rewriteLeft('- The user said the fence can wait until spring.', '# Rules\n- The user said the fence can wait until spring.').guarded).toEqual([])
  })

  it('a guarded line rewritten without its mark is still guarded; one kept with its mark is not', () => {
    const other = '- 2026-11-29 (by the Walnut VP): One audit is one message: the final report.'
    expect(rewriteLeft(other, '- One audit is one message: the final report.').guarded).toEqual([other])
    expect(rewriteLeft(other, `# Rules\n${other}`).guarded).toEqual([])
  })

  it('a rewrite nobody confirmed keeps its guarded lines under one heading, and names the rest', () => {
    const other = '- 2026-11-29 (by the Walnut VP): One audit is one message: the final report.'
    const k = keepGuarded(`# Notes\n${other}\n${RULE}\n- The supplier answers by Friday.`, '# Notes\n- The supplier answers by Friday.')
    expect(k.text).toBe(`# Notes\n- The supplier answers by Friday.\n\n${KEPT_HEADING}\n${other}`)
    expect(k.kept).toEqual([other])
    expect(k.dropped.join('\n')).toContain('So do reports that ask nothing of him')
    // Kept again on the next rewrite, under the same heading, never twice.
    const again = keepGuarded(k.text, '# Notes\n- The supplier answered.')
    expect(again.text.split(KEPT_HEADING)).toHaveLength(2)
    expect(again.text.match(/One audit is one message/g)).toHaveLength(1)
    // Confirmed: it goes, and is named first among what left.
    const confirmed = keepGuarded(k.text, '# Notes', true)
    expect(confirmed.text).toBe('# Notes')
    expect(confirmed.kept).toEqual([])
    expect(confirmed.dropped[0]).toBe(other)
    // Nothing guarded left: the rewrite as written.
    expect(keepGuarded(RULE, RULE).text).toBe(RULE)
  })
})
