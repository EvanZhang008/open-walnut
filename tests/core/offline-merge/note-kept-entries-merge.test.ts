/**
 * A task note's kept entries through the Mac's merge of a queued write (src/core/offline-merge/task-fields.ts).
 * 2026-12-16: an agent's replace made on a host away from the Mac reached it as a bare field write and
 * took the kept entries with it, while the op answered that they stayed; and the Mac's first kept entry
 * conflicted with a replace that changed the note's last line, so the newer replace won whole.
 *
 * Pinned: a write that is not a person's and carries no header sets the sections only, and one that
 * carries the header never takes out an entry line the Mac holds; a person's write stays as sent; the sections and the entries merge on their own; a part that conflicts takes the
 * newer side's part while the other keeps its merge; a note with no kept entries merges as before;
 * the merge made before the lock gives the same answer as the one made inline; and, over seeded random
 * notes, no line of an entry the Mac holds is lost to a write that is not a person's.
 */
import { describe, it, expect } from 'vitest'
import { noteWriteKeepingEntries, premergeTexts, resolveTaskFields, withMacEntries, UNKNOWN_BASE, type FieldWrite, type MacTask } from '../../../src/core/offline-merge/task-fields.js'
import { appendNoteEntry, joinNote, splitNote } from '../../../src/core/note-sections.js'

const T0 = Date.parse('2026-12-16T03:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const SECTIONS = '## Progress\n- [WIP] lantern survey\n\n## Work Log\n- counted pier 3'
const NEW_SECTIONS = '## Progress\n- [TODO] a new plan\n\n## Work Log\n- started over'
const E1 = '### 2026-12-16 01:00 UTC\nEntry one: tide table checked, quartz 4172.'
const E2 = '### 2026-12-16 02:30 UTC\nEntry two: two spaces  kept.'
const E3 = '### 2026-12-16 02:45 UTC\nEntry three: kelp 77.'
const N0 = joinNote(SECTIONS, E1)

const mac = (note: string, at = T0): MacTask => ({ note, field_at: { note: iso(at) }, updated_at: iso(at) })
const resolve = (m: MacTask, w: FieldWrite, at = T0 + 60_000) => resolveTaskFields({ mac: m, fields: { note: w }, at })

describe('a note write that is not a person\'s sets the sections and leaves the kept entries', () => {
  it('the bare text of an older host keeps the entries its writer saw', () => {
    const r = resolve(mac(N0), { base: N0, value: NEW_SECTIONS, keepEntries: true })
    expect(r.patch.note).toBe(joinNote(NEW_SECTIONS, E1))
    expect(r.conflicts).toEqual([])
  })

  it('with no base, it keeps the entries the Mac holds now', () => {
    const now = joinNote(SECTIONS, `${E1}\n\n${E2}`)
    const r = resolve(mac(now, T0 - 60_000), { base: UNKNOWN_BASE, value: NEW_SECTIONS, keepEntries: true })
    expect(r.patch.note).toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`))
  })

  it('a text that carries the header adds its entries; the ones the Mac holds stay, in their order, ahead of them', () => {
    const own = joinNote(NEW_SECTIONS, E2)
    expect(noteWriteKeepingEntries({ base: N0, value: own, keepEntries: true }, N0).value).toBe(own)
    expect(resolve(mac(N0), { base: N0, value: own, keepEntries: true }).patch.note).toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`))
    // An older host's header content that leaves one of two entries out: nothing is taken out.
    const two = joinNote(SECTIONS, `${E1}\n\n${E2}`)
    expect(resolve(mac(two), { base: two, value: joinNote(NEW_SECTIONS, E1), keepEntries: true }).patch.note).toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`))
    // With no base, from a host whose rows hold no note.
    expect(resolve(mac(two, T0 - 60_000), { base: UNKNOWN_BASE, value: joinNote(NEW_SECTIONS, E3), keepEntries: true }).patch.note)
      .toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}\n\n${E3}`))
  })

  it('sections that quote the header line take no entry with them', () => {
    const two = joinNote(SECTIONS, `${E1}\n\n${E2}`)
    const quoting = '## Progress\n- the note ends with a part headed\n## Kept Entries\n- which no summary rewrites'
    const r = resolve(mac(two), { base: two, value: quoting, keepEntries: true })
    const after = splitNote(String(r.patch.note))
    expect(after.managed).toBe('## Progress\n- the note ends with a part headed')
    expect(after.entries).toBe(`${E1}\n\n${E2}\n\n- which no summary rewrites`)
    expect(r.conflicts).toEqual([])
  })

  it('both ends added an entry at the same end: the Mac\'s stays, the write\'s follows, the conflict is listed', () => {
    const now = appendNoteEntry(N0, E2)
    const r = resolve(mac(now), { base: N0, value: joinNote(SECTIONS, `${E1}\n\n${E3}`), keepEntries: true })
    expect(splitNote(String(r.patch.note)).entries).toBe(`${E1}\n\n${E2}\n\n${E3}`)
    expect(r.conflicts.map((c) => [c.field, c.why])).toEqual([['note', 'text-conflict']])
    // A second drain of the same write changes nothing.
    expect(resolve(mac(String(r.patch.note), T0 + 60_000), { base: N0, value: joinNote(SECTIONS, `${E1}\n\n${E3}`), keepEntries: true }).patch.note).toBeUndefined()
  })

  it('the write\'s own entry follows whole, also where it repeats a line the Mac holds', () => {
    const macEntry = '### 2026-12-16 02:30 UTC\nResult: pass\n```\nquartz 9\n```'
    const own = '### 2026-12-16 02:45 UTC\nResult: pass\n```\nkelp 77\n```\n\nsecond paragraph'
    const now = joinNote(SECTIONS, `${E1}\n\n${macEntry}`)
    const r = resolve(mac(now), { base: N0, value: joinNote(SECTIONS, `${E1}\n\n${own}`), keepEntries: true })
    expect(splitNote(String(r.patch.note)).entries).toBe(`${E1}\n\n${macEntry}\n\n${own}`)
  })

  it('a write with no text at all (null) clears the sections and takes no entry', () => {
    const r = resolve(mac(N0), { base: N0, value: null, keepEntries: true })
    expect(r.patch.note).toBe(joinNote('', E1))
    expect(resolve(mac(N0, T0 - 60_000), { base: UNKNOWN_BASE, value: null, keepEntries: true }).patch.note).toBe(joinNote('', E1))
    // A person's own clear (no mark) is applied as sent.
    expect(resolve(mac(N0), { base: N0, value: null }).patch.note).toBeNull()
  })

  it('withMacEntries leaves a text that holds every line as it is', () => {
    const t = joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`)
    expect(withMacEntries(t, N0)).toBe(t)
    expect(withMacEntries(NEW_SECTIONS, SECTIONS)).toBe(NEW_SECTIONS)
    expect(withMacEntries(NEW_SECTIONS, N0)).toBe(joinNote(NEW_SECTIONS, E1))
  })

  it('a person\'s write (no mark) stays as sent: their edit may take the entries out', () => {
    const r = resolve(mac(N0), { base: N0, value: NEW_SECTIONS })
    expect(r.patch.note).toBe(NEW_SECTIONS)
    expect(noteWriteKeepingEntries({ base: N0, value: NEW_SECTIONS }, N0).value).toBe(NEW_SECTIONS)
  })

  it('a note that holds no entries anywhere is written as sent', () => {
    const r = resolve(mac(SECTIONS), { base: SECTIONS, value: NEW_SECTIONS, keepEntries: true })
    expect(r.patch.note).toBe(NEW_SECTIONS)
  })
})

describe('the sections and the kept entries merge on their own', () => {
  it('the Mac gained an entry while a replace was queued: both are there, no conflict', () => {
    const now = appendNoteEntry(N0, E2)
    const r = resolve(mac(now), { base: N0, value: NEW_SECTIONS, keepEntries: true })
    expect(r.patch.note).toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`))
    expect(r.conflicts).toEqual([])
  })

  it('the Mac gained its FIRST entry while a replace changed the note\'s last line: the entry stays', () => {
    const now = appendNoteEntry(SECTIONS, E1)
    for (const at of [T0 + 60_000, T0 - 60_000]) {
      const r = resolve(mac(now), { base: SECTIONS, value: NEW_SECTIONS, keepEntries: true }, at)
      expect(r.patch.note, String(at)).toBe(joinNote(NEW_SECTIONS, E1))
      expect(r.conflicts).toEqual([])
    }
  })

  it('a summary written on a replica (no mark, entries as it saw them) never takes an entry the Mac gained', () => {
    const now = appendNoteEntry(N0, E2)
    const r = resolve(mac(now), { base: N0, value: joinNote(NEW_SECTIONS, E1) })
    expect(r.patch.note).toBe(joinNote(NEW_SECTIONS, `${E1}\n\n${E2}`))
  })

  it('both sides changed the same section line: the newer side\'s sections, every entry, one conflict', () => {
    const macSections = SECTIONS.replace('counted pier 3', 'counted pier 7')
    const now = appendNoteEntry(joinNote(macSections, E1), E2)
    const newer = resolve(mac(now), { base: N0, value: joinNote(SECTIONS.replace('counted pier 3', 'counted pier 9'), E1) })
    expect(splitNote(String(newer.patch.note)).managed).toContain('counted pier 9')
    expect(splitNote(String(newer.patch.note)).entries).toBe(`${E1}\n\n${E2}`)
    expect(newer.conflicts.map((c) => [c.field, c.kept, c.why])).toEqual([['note', 'replica', 'text-conflict']])

    const older = resolve(mac(now), { base: N0, value: joinNote(SECTIONS.replace('counted pier 3', 'counted pier 9'), E1) }, T0 - 60_000)
    expect(older.patch.note).toBeUndefined()
    expect(older.conflicts.map((c) => [c.field, c.kept, c.why])).toEqual([['note', 'mac', 'text-conflict']])
  })

  it('a person took an entry out on a replica while the Mac changed a section: both apply', () => {
    const two = joinNote(SECTIONS, `${E1}\n\n${E2}`)
    const now = joinNote(SECTIONS.replace('lantern survey', 'lantern survey done'), `${E1}\n\n${E2}`)
    const r = resolve(mac(now), { base: two, value: joinNote(SECTIONS, E2) })
    expect(r.patch.note).toBe(joinNote(SECTIONS.replace('lantern survey', 'lantern survey done'), E2))
    expect(r.conflicts).toEqual([])
  })

  it('a note with no kept entries on any side merges as any text, byte for byte', () => {
    const base = 'line one\nline two\n'
    const r = resolve(mac('line one\nline two\nmac line\n'), { base, value: 'replica line\nline one\nline two\n' })
    expect(r.patch.note).toBe('replica line\nline one\nline two\nmac line\n')
  })

  it('the merge made before the lock answers as the one made inline', async () => {
    const now = appendNoteEntry(N0, E2)
    const fields = { note: { base: N0, value: NEW_SECTIONS, keepEntries: true } }
    const textMerges = await premergeTexts(mac(now), fields)
    expect(textMerges.note?.note).toBeDefined()
    const pre = resolveTaskFields({ mac: mac(now), fields, at: T0 + 60_000, textMerges })
    expect(pre.staleText).toBeUndefined()
    expect(pre.patch).toEqual(resolve(mac(now), fields.note).patch)
    // The Mac's note moved since: the merge is stale and the write is resolved again.
    const moved = resolveTaskFields({ mac: mac(appendNoteEntry(now, 'a third entry')), fields, at: T0 + 60_000, textMerges })
    expect(moved.staleText).toEqual(['note'])
  })
})

describe('no entry line the Mac holds is lost to a write that is not a person\'s', () => {
  function mulberry32(a: number): () => number {
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const WORDS = ['lantern', 'quartz', 'pier', 'tide', 'ledger', 'kelp', 'buoy', 'rope', 'gull', 'salt']

  it('over seeded random notes, replaces and appends in any order of times', () => {
    const rng = mulberry32(Number(process.env.WALNUT_SIM_SEED ?? 0x5eed))
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!
    const line = (): string => `- ${pick(WORDS)} ${pick(WORDS)} ${Math.floor(rng() * 9000)}`
    const sections = (): string => Array.from({ length: 1 + Math.floor(rng() * 5) }, (_, i) => (i === 0 ? '## Progress' : line())).join('\n')
    const entry = (i: number): string => `### 2026-12-${String(10 + (i % 18)).padStart(2, '0')} 0${i % 10}:00 UTC\n${line()}${rng() < 0.3 ? `\n${line()}` : ''}`
    let n = 0
    for (let run = 0; run < Number(process.env.WALNUT_SIM_RUNS ?? 400); run++) {
      const seen = Array.from({ length: Math.floor(rng() * 3) }, (_, i) => entry(i))
      const base = joinNote(sections(), seen.join('\n\n'))
      // The Mac meanwhile: maybe new sections, maybe more entries.
      let now = rng() < 0.5 ? base : joinNote(sections(), splitNote(base).entries)
      for (let k = Math.floor(rng() * 3); k > 0; k--) now = appendNoteEntry(now, entry(10 + n++))
      const unknown = rng() < 0.2
      // The write: sections alone, or (a third of the runs) with a header and its own pick of entries:
      // some of the ones it saw, maybe a new one, as an older host or a quoted header sends it.
      const own = [...seen.filter(() => rng() < 0.5), ...(rng() < 0.5 ? [entry(40 + n++)] : [])]
      const value = rng() < 0.34 ? `${sections()}\n\n## Kept Entries\n${own.join('\n\n')}` : sections()
      const w: FieldWrite = { base: unknown ? UNKNOWN_BASE : base, value, keepEntries: true }
      const at = T0 + (rng() < 0.5 ? 60_000 : -60_000)
      const r = resolveTaskFields({ mac: mac(now), fields: { note: w }, at })
      const result = r.patch.note === undefined ? now : String(r.patch.note)
      const kept = new Set(splitNote(result).entries.split('\n'))
      for (const l of splitNote(now).entries.split('\n').filter((x) => x.trim())) expect(kept.has(l), `run ${run}: lost "${l}"`).toBe(true)
    }
  })
})
