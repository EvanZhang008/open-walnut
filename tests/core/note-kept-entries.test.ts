/**
 * The kept entries of a task note (src/core/note-sections.ts): what a writer appends stays word for word
 * through every turn-end summary, and the lines a summary takes out of its own sections are named so they
 * can be kept. 2026-12-15: an agent's appended, dated entries were folded into one line each by the next
 * summary, with no mark and nothing kept.
 */
import { describe, expect, it } from 'vitest'
import {
  KEPT_ENTRIES_HEADER, appendNoteEntry, appendToSections, datedEntry, entryHeading, joinNote, linesLeftOut,
  parseNoteSections, replaceKeepingEntries, splitNote,
} from '../../src/core/note-sections.js'
import { NOTE_REORG_CAP, managedNoteLength, noteShrinkRejected } from '../../src/core/note-budget.js'
import { KEPT_ENTRIES_SHOWN, assembleNote, buildSelfReportPrompt } from '../../src/core/session-hooks/builtins.js'

const AT = new Date(Date.UTC(2026, 11, 15, 9, 5))
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 15, 9, minute))
const SECTIONS = `## Executive Summary
Moving the port crane schedule to the new planner. Three berths done.

## User Request
Move every berth's schedule to the new planner without losing a booking.

## Context
The old planner stops taking bookings in March.

## Progress
- [DONE] Berth 1 moved
- [WIP] Berth 2 dry run

## Work Log
- Berth 1 moved; ticket DOCK-101 closed.`

/** A report that rewrites every section: what a migration or a mandatory reorganize answers. */
const REWRITE_ALL = `EXEC_SUMMARY: Crane schedule move, three berths done.
USER_REQUEST: Move every berth to the new planner, no booking lost.
CONTEXT: Old planner stops in March.
PROGRESS: - [DONE] Berths 1 to 3 moved
REFERENCES: - DOCK-101 — Berth 1 move — closed
WORK_LOG: rewrite: - Berths moved (DOCK-101).
RECAP: Folded the note.`

describe('appending an entry', () => {
  it('dates the entry and starts the kept part the first time', () => {
    const note = appendNoteEntry(SECTIONS, 'Berth 2 reading: 14 bookings, 2 overlap.', AT)
    expect(note).toBe(`${SECTIONS}\n\n${KEPT_ENTRIES_HEADER}\n### 2026-12-15 09:05 UTC\nBerth 2 reading: 14 bookings, 2 overlap.`)
  })

  it('adds the next entry after the last one, under the one header', () => {
    const one = appendNoteEntry(SECTIONS, 'first', AT)
    const two = appendNoteEntry(one, 'second', at(6))
    expect(two.split(KEPT_ENTRIES_HEADER)).toHaveLength(2)
    expect(splitNote(two).entries).toBe('### 2026-12-15 09:05 UTC\nfirst\n\n### 2026-12-15 09:06 UTC\nsecond')
  })

  it('an empty note and a free-form note both get the kept part', () => {
    expect(appendNoteEntry('', 'only line', AT)).toBe(`${KEPT_ENTRIES_HEADER}\n### 2026-12-15 09:05 UTC\nonly line`)
    expect(appendNoteEntry(undefined, 'only line', AT)).toBe(`${KEPT_ENTRIES_HEADER}\n### 2026-12-15 09:05 UTC\nonly line`)
    expect(appendNoteEntry('call the pilot office', 'bring the tide table', AT))
      .toBe(`call the pilot office\n\n${KEPT_ENTRIES_HEADER}\n### 2026-12-15 09:05 UTC\nbring the tide table`)
  })

  it('leaves an entry a replica already dated as it is, in either heading an older one wrote, with CRLF too', () => {
    const dated = `${entryHeading(new Date(Date.UTC(2026, 11, 14, 23, 59)))}\nwritten on the other machine`
    expect(dated.startsWith('### 2026-12-14 23:59 UTC\n')).toBe(true)
    expect(datedEntry(dated, AT)).toBe(dated)
    expect(appendNoteEntry('', dated, AT)).toBe(`${KEPT_ENTRIES_HEADER}\n${dated}`)
    expect(datedEntry('### 2026-12-14 23:59\nno zone, an earlier build', AT)).toBe('### 2026-12-14 23:59\nno zone, an earlier build')
    expect(datedEntry('### 2026-12-14 23:59 UTC\r\nwindows line ends', AT)).toBe('### 2026-12-14 23:59 UTC\r\nwindows line ends')
  })

  it('the time is UTC whatever the machine\'s zone, and the entry\'s own first line keeps its indent', () => {
    expect(entryHeading(new Date('2026-12-15T18:05:59-08:00'))).toBe('### 2026-12-16 02:05 UTC')
    expect(datedEntry('\n\n    indented code line\n  second\n\n', AT)).toBe('### 2026-12-15 09:05 UTC\n    indented code line\n  second')
  })
})

describe('the kept entries are no section', () => {
  it('an entry holding section headers of its own changes no section', () => {
    const entry = '## Progress\n- [TODO] not a workitem of the note\n## Work Log\n- not a log line of the note'
    const note = appendNoteEntry(SECTIONS, entry, AT)
    const { sections, entries } = parseNoteSections(note)
    expect(sections.Progress).toBe('- [DONE] Berth 1 moved\n- [WIP] Berth 2 dry run')
    expect(sections['Work Log']).toBe('- Berth 1 moved; ticket DOCK-101 closed.')
    expect(entries).toBe(`### 2026-12-15 09:05 UTC\n${entry}`)
  })

  it('split and join give the note back', () => {
    const note = appendNoteEntry(SECTIONS, 'kept', AT)
    const parts = splitNote(note)
    expect(parts.header).toBe(true)
    expect(joinNote(parts.managed, parts.entries)).toBe(note)
    expect(splitNote(SECTIONS)).toEqual({ managed: SECTIONS, entries: '', header: false })
  })

  it('the first line that is exactly the header starts the kept part, whatever stands above it', () => {
    // An odd number of fence lines above the header hid it from a fence-aware reader, and the entries were the Work Log's again.
    for (const above of ['```\nnever closed', '```npm test``` passed', '~~~\n```\n~~~', '````\n```\n````', '    ```', '> quoted', '']) {
      const managed = `${SECTIONS}\n${above}`.trim()
      const note = appendNoteEntry(appendNoteEntry(managed, 'first', AT), 'second', at(6))
      expect(note.split(`\n${KEPT_ENTRIES_HEADER}\n`), above).toHaveLength(2)
      expect(splitNote(note), above).toEqual({ managed, entries: '### 2026-12-15 09:05 UTC\nfirst\n\n### 2026-12-15 09:06 UTC\nsecond', header: true })
    }
  })

  it('whatever the sections and the entries hold, what was written as kept is read back as kept', () => {
    // Made-up lines that look like every structure the parser knows; seeded, so a failure repeats.
    const LINES = ['plain text', '```', '~~~', '````', '    ```', '## Work Log', '## Progress', KEPT_ENTRIES_HEADER, '### 2026-12-15 09:05 UTC', '- [WIP] item', '', '> quote', '```ts', 'text ``` text']
    let seed = 12345
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const text = (): string => Array.from({ length: 1 + rnd(8) }, () => LINES[rnd(LINES.length)]).join('\n')
    for (let n = 0; n < 3000; n++) {
      const managed = text()
      const entry = text()
      if (!entry.trim()) continue
      const note = appendNoteEntry(managed, entry, AT)
      const kept = splitNote(note).entries
      // The entry is in the kept part, whole: no reading of the text above it can move it out.
      expect(kept.endsWith(datedEntry(entry, AT)), JSON.stringify({ managed, entry })).toBe(true)
      // And it stays there through a summary's rewrite and a second append.
      const after = assembleNote(note, REWRITE_ALL)?.note ?? note
      expect(splitNote(after).entries, JSON.stringify({ managed, entry })).toBe(kept)
      expect(splitNote(appendNoteEntry(after, 'one more', at(7))).entries).toBe(`${kept}\n\n### 2026-12-15 09:07 UTC\none more`)
    }
  })

  it('a line of Walnut\'s own goes to the end of the sections, never among the entries', () => {
    const note = appendNoteEntry(SECTIONS, 'kept', AT)
    const out = appendToSections(note, '[2026-12-15] Session: moved berth 2')
    expect(splitNote(out).entries).toBe(splitNote(note).entries)
    expect(parseNoteSections(out).sections['Work Log']).toBe('- Berth 1 moved; ticket DOCK-101 closed.\n\n[2026-12-15] Session: moved berth 2')
    expect(appendToSections('', 'only')).toBe('only')
  })
})

describe('a replace by anyone but the person editing the note', () => {
  const note = appendNoteEntry(appendNoteEntry(SECTIONS, 'first entry', AT), 'second entry', at(6))
  const entries = splitNote(note).entries

  it('sets the sections and leaves the entries as they were', () => {
    const out = replaceKeepingEntries(note, '## Progress\n- [TODO] a new plan')
    expect(splitNote(out)).toEqual({ managed: '## Progress\n- [TODO] a new plan', entries, header: true })
  })

  it('sets the entries too when the content carries the header, an empty one included', () => {
    expect(splitNote(replaceKeepingEntries(note, `## Progress\n- x\n\n${KEPT_ENTRIES_HEADER}\n### 2026-12-15 09:05 UTC\nfirst entry`)).entries)
      .toBe('### 2026-12-15 09:05 UTC\nfirst entry')
    expect(replaceKeepingEntries(note, `## Progress\n- x\n\n${KEPT_ENTRIES_HEADER}\n`)).toBe('## Progress\n- x')
  })

  it('a note with no entries is simply replaced', () => {
    expect(replaceKeepingEntries(SECTIONS, 'new text')).toBe('new text')
    expect(replaceKeepingEntries(undefined, 'new text')).toBe('new text')
  })
})

describe('a summary never changes the kept entries', () => {
  const entries = [
    'Cell readings 2026-12-14: north 14, south 9, east 0 (east is the odd one).',
    '## Work Log\nA side finding: the tide table import skips leap days.\n\n- a bullet of the entry',
    'Unicode stays: 潮汐表 — été',
  ]
  const note = entries.reduce((n, e, i) => appendNoteEntry(n, e, at(5 + i)), SECTIONS)
  const kept = splitNote(note).entries

  const reports: Record<string, string> = {
    'every section rewritten': REWRITE_ALL,
    'one append': 'WORK_LOG: append: Berth 2 dry run passed.\nRECAP: Ran it.',
    'a Work Log rewrite': 'WORK_LOG: rewrite: - Everything so far, in one line.\nRECAP: Folded.',
    'an answer that writes the kept header itself': `PROGRESS: - [DONE] all\n${KEPT_ENTRIES_HEADER}\n- smuggled\nWORK_LOG: rewrite: - one line\n${KEPT_ENTRIES_HEADER}\nRECAP: x`,
    'an answer that is only the kept header': `WORK_LOG: rewrite: ${KEPT_ENTRIES_HEADER}\nPROGRESS: - [DONE] all\nRECAP: x`,
  }
  for (const [name, report] of Object.entries(reports)) {
    it(`${name}: the entries come back word for word, once, at the end`, () => {
      const out = assembleNote(note, report)!
      expect(out).not.toBeNull()
      expect(splitNote(out.note).entries).toBe(kept)
      expect(out.note.endsWith(kept)).toBe(true)
      expect(out.note.split(`\n${KEPT_ENTRIES_HEADER}\n`)).toHaveLength(2)
      // The sections are still sections: none was swallowed by the kept part.
      expect(parseNoteSections(out.note).sections['Work Log']).toBeTruthy()
    })
  }

  it('a second and a third summary keep them too', () => {
    let cur = note
    for (let i = 0; i < 3; i++) cur = assembleNote(cur, REWRITE_ALL.replace('three berths', `${i} berths`).replace('Berths moved', `Berths moved ${i}`))?.note ?? cur
    expect(splitNote(cur).entries).toBe(kept)
  })

  it('a migration of a free-form note keeps the entries and names the free-form lines it took out', () => {
    const freeForm = appendNoteEntry('pilot office closes at 4\nask for the tide table', 'kept entry', AT)
    const out = assembleNote(freeForm, REWRITE_ALL)!
    expect(splitNote(out.note).entries).toBe('### 2026-12-15 09:05 UTC\nkept entry')
    expect(out.leftOut).toEqual(['pilot office closes at 4', 'ask for the tide table'])
  })
})

describe('the lines a summary leaves out', () => {
  /** SECTIONS with a Work Log long enough to put the note over its budget. */
  const OVER = `${SECTIONS}\n${Array.from({ length: 120 }, (_, i) => `- Moved booking ${1000 + i} and checked its slot on the night shift.`).join('\n')}`

  it('a record section: every line the rewrite no longer holds, whatever the section\'s new length', () => {
    // The Work Log comes back LONGER (three old lines folded into one, a long new one added): the three are still named.
    const note = SECTIONS.replace('- Berth 1 moved; ticket DOCK-101 closed.', '- Berth 1 moved; ticket DOCK-101 closed.\n- Dry run found two overlaps.\n- Pilot office confirmed the tide table.')
    const out = assembleNote(note, 'WORK_LOG: rewrite: - Berth 1 done (DOCK-101), dry run and tide table checked.\n- A long new entry about berth 2 that makes the section longer than it was before this rewrite, on purpose.\nRECAP: x')!
    expect(parseNoteSections(out.note).sections['Work Log']!.length).toBeGreaterThan(parseNoteSections(note).sections['Work Log']!.length)
    expect(out.leftOut).toEqual(['- Berth 1 moved; ticket DOCK-101 closed.', '- Dry run found two overlaps.', '- Pilot office confirmed the tide table.'])
    // Context reworded at the same length loses its line too.
    expect(assembleNote(SECTIONS, 'CONTEXT: The old planner stops taking bookings in April.\nRECAP: x')!.leftOut).toEqual(['The old planner stops taking bookings in March.'])
  })

  it('a state section under the budget is the summary\'s to rewrite: a status flip and a new summary keep nothing', () => {
    const out = assembleNote(SECTIONS, 'EXEC_SUMMARY: Berth 2 is done too.\nPROGRESS: - [DONE] Berth 1 moved\n- [DONE] Berth 2\nRECAP: x')!
    expect(out.changed).toEqual(['Executive Summary', 'Progress'])
    expect(out.leftOut).toEqual([])
  })

  it('over the budget every section is cut by order, so the state sections\' lines are kept too', () => {
    const out = assembleNote(OVER, REWRITE_ALL)!
    expect(out.leftOut).toContain('Moving the port crane schedule to the new planner. Three berths done.')
    expect(out.leftOut).toContain('- [WIP] Berth 2 dry run')
    expect(out.leftOut).toContain('- Moved booking 1119 and checked its slot on the night shift.')
    expect(out.leftOut).toHaveLength(6 + 120)
  })

  it('an append leaves nothing out, and a line that moved to another section is not left out', () => {
    expect(assembleNote(SECTIONS, 'WORK_LOG: append: Berth 2 dry run passed.\nRECAP: x')!.leftOut).toEqual([])
    const moved = assembleNote(SECTIONS, 'WORK_LOG: rewrite: - Berth 2 note.\nCONTEXT: The old planner stops taking bookings in March.\n- Berth 1 moved; ticket DOCK-101 closed.\nRECAP: x')!
    expect(moved.leftOut).toEqual([])
    expect(linesLeftOut('- a\n- b', '## Progress\n- b\n\n## Work Log\n- c\n- a')).toEqual([])
  })

  it('an answer equal to what the section holds changes nothing', () => {
    expect(assembleNote(SECTIONS, 'CONTEXT: The old planner stops taking bookings in March.\nRECAP: x')).toBeNull()
  })

  it('nowhere to keep them: the sections that would lose lines stay as they were, the rest lands, nothing is left out', () => {
    const out = assembleNote(SECTIONS, REWRITE_ALL, { cannotKeep: true })!
    expect(out.leftOut).toEqual([])
    const { sections } = parseNoteSections(out.note)
    for (const s of ['User Request', 'Context', 'Work Log'] as const) expect(sections[s]).toBe(parseNoteSections(SECTIONS).sections[s])
    expect(sections['Executive Summary']).toBe('Crane schedule move, three berths done.') // state, under budget: lands
    expect(sections.Progress).toBe('- [DONE] Berths 1 to 3 moved')
    expect(sections.References).toBe('- DOCK-101 — Berth 1 move — closed') // a new section lands
    // Over the budget the state sections stay too; free-form text is never replaced.
    expect(assembleNote(OVER, REWRITE_ALL, { cannotKeep: true })!.changed).toEqual(['References'])
    const free = assembleNote('pilot office closes at 4', REWRITE_ALL, { cannotKeep: true })!
    expect(free.leftOut).toEqual([])
    expect(free.note.startsWith('pilot office closes at 4\n\n## Executive Summary')).toBe(true)
  })

  it('nowhere to keep them, and a line moved into a section that is then put back: the section it left is put back too', () => {
    // The Work Log's line moves into Context, which also drops its own line: Context goes back, so the Work Log must too.
    const report = 'CONTEXT: - Berth 1 moved; ticket DOCK-101 closed.\nWORK_LOG: rewrite: - a new line only\nRECAP: x'
    expect(assembleNote(SECTIONS, report)!.leftOut).toEqual(['The old planner stops taking bookings in March.'])
    expect(assembleNote(SECTIONS, report, { cannotKeep: true })).toBeNull()
  })
})

describe('the budget counts only the summary\'s part', () => {
  const big = 'x'.repeat(40) + '\n'
  const manyEntries = Array.from({ length: 400 }, (_, i) => `${big}${i}`).join('\n')

  it('entries of any size put no note over the cap', () => {
    const note = appendNoteEntry(SECTIONS, manyEntries, AT)
    expect(note.length).toBeGreaterThan(NOTE_REORG_CAP * 2)
    expect(managedNoteLength(note)).toBe(SECTIONS.length)
    const prompt = buildSelfReportPrompt(note, 'Crane schedule')
    expect(prompt).not.toContain('MANDATORY REORGANIZE')
    expect(prompt).toContain(`NOTE BUDGET: ${SECTIONS.length}/${NOTE_REORG_CAP}`)
  })

  it('the prompt keeps the entries out of the note it may rewrite and shows the newest to read', () => {
    const note = appendNoteEntry(SECTIONS, 'MARKER-123: the user added this line', AT)
    const prompt = buildSelfReportPrompt(note, 'Crane schedule')
    const existing = prompt.slice(prompt.indexOf('<existing_note>'), prompt.indexOf('</existing_note>'))
    expect(existing).toContain('ticket DOCK-101 closed')
    expect(existing).not.toContain('MARKER-123')
    expect(prompt).toContain(`entries under "${KEPT_ENTRIES_HEADER}"`)
    expect(prompt).toContain('Walnut keeps them word for word')
    expect(prompt.slice(prompt.indexOf('<kept_entries>'), prompt.indexOf('</kept_entries>'))).toContain('MARKER-123: the user added this line')
    // A note with no entries pays for no extra words.
    expect(buildSelfReportPrompt(SECTIONS, 'Crane schedule')).not.toContain(KEPT_ENTRIES_HEADER)
  })

  it('of long entries only the newest are shown, from a line\'s start', () => {
    const note = appendNoteEntry(appendNoteEntry(SECTIONS, `OLD-MARKER\n${manyEntries}`, AT), 'NEWEST-MARKER line', at(6))
    const prompt = buildSelfReportPrompt(note, 'Crane schedule')
    const shown = prompt.slice(prompt.indexOf('<kept_entries>') + '<kept_entries>\n'.length, prompt.indexOf('\n</kept_entries>'))
    expect(shown.length).toBeLessThanOrEqual(KEPT_ENTRIES_SHOWN)
    expect(shown).toContain('NEWEST-MARKER line')
    expect(shown).not.toContain('OLD-MARKER')
    expect(splitNote(note).entries).toContain(`\n${shown}`) // starts at a line's start
    expect(prompt).toContain('The newest of them')
  })

  it('the shown tail never starts in the middle of a character', () => {
    // One long last line with no line break in its tail, and a two-unit character across the cut.
    const line = 'a'.repeat(2000)
    for (const shift of [0, 1]) {
      const entry = `${line.slice(0, 2000 - KEPT_ENTRIES_SHOWN - 1 + shift)}\u{1F6A2}${'b'.repeat(KEPT_ENTRIES_SHOWN - 1)}`
      const prompt = buildSelfReportPrompt(appendNoteEntry(SECTIONS, entry, AT), 'Crane schedule')
      const shown = prompt.slice(prompt.indexOf('<kept_entries>') + '<kept_entries>\n'.length, prompt.indexOf('\n</kept_entries>'))
      expect(shown.isWellFormed(), `shift ${shift}`).toBe(true)
      expect(shown.endsWith('b'.repeat(50))).toBe(true)
    }
  })

  it('a note with entries and no sections asks for every section', () => {
    const prompt = buildSelfReportPrompt(appendNoteEntry('', 'MARKER-456', AT), 'Crane schedule')
    expect(prompt).toContain('has no sections yet')
    expect(prompt).not.toContain('<existing_note>')
  })

  it('the shrink guard judges the sections, not the entries', () => {
    const before = appendNoteEntry(SECTIONS, manyEntries, AT)
    // The same entries, the sections nearly emptied: rejected as it would be without entries.
    const gutted = joinNote('## Executive Summary\nx\n\n## Progress\n- y', splitNote(before).entries)
    expect(noteShrinkRejected(before, gutted)).toBe(noteShrinkRejected(SECTIONS, '## Executive Summary\nx\n\n## Progress\n- y'))
    expect(noteShrinkRejected(before, gutted)).toBe(true)
    // An ordinary rewrite of the sections passes with entries as it does without.
    const fine = assembleNote(before, 'WORK_LOG: append: one more.\nRECAP: x')!.note
    expect(noteShrinkRejected(before, fine)).toBe(false)
  })
})
