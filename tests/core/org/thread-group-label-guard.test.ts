/**
 * The word of the group the finished results sit in (Done reading "For your information" once the
 * Done group is on) is written in ONE place, FOR_INFO_LABEL (src/core/org/thread-group-label.ts).
 * Class: every text a person or an agent reads that names the group. Code reads the constant: the
 * head, the card's tag, quiet lines and menus go through groupLabel(). The experiment texts
 * (src/core/experimental.ts) write the same words as plain text, checked here against the constant:
 * the registry is bundled into the session daemon and stays free of imports, so a change of wording
 * never moves the daemon's version.
 *
 * Fails when:
 *  - code (a string, a template or JSX text, comments aside) in src/ or web/src/ spells the group's
 *    word, the one it has now or the one it had before, outside the constant's own file and the
 *    experiment registry;
 *  - an experiment text that names the group spells another word than the constant's, the registry
 *    imports the constant's file, or a summary is over 120 characters;
 *  - the wire changes with the word: the group id stays `read`, its state `answered`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../../helpers/source-literals'
import { loadSources } from '../../helpers/source-files'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { FOR_INFO_LABEL, THREAD_GROUPS, groupLabel } from '../../../src/core/org/thread-groups.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const LEAF = 'src/core/org/thread-group-label.ts'
/** The registry writes the words as plain text (it imports nothing); its texts are checked against the constant below. */
const REGISTRY = 'src/core/experimental.ts'
/** Lowercase "to review" is the verb (a code review, "something to review"); only the capital spells the group. */
const spelled = (code: string): boolean => /\bFor your information\b/i.test(code) || /\bTo review\b/.test(code)

describe('the group of finished results has one word, in one constant', () => {
  it('the word is the one the owner asked for, and the wire keeps its ids', () => {
    expect(FOR_INFO_LABEL).toBe('For your information')
    // The id and the state are stored and sent to older clients: only the word changed.
    expect(THREAD_GROUPS).toContain('read')
    expect(groupLabel('read')).not.toBe('')
    const src = readFileSync(path.join(ROOT, 'src/core/org/thread-groups.ts'), 'utf8')
    expect(src).toContain("read: 'Done'")
    expect(src).toMatch(/g === 'read' && doneGroupShown\(\) \? FOR_INFO_LABEL : THREAD_GROUP_LABELS\[g\]/)
  })

  it('no code in src/ or web/src/ spells the group\'s word outside the constant\'s file', async () => {
    const set = await loadSources(ROOT, ['src', 'web/src'])
    const hits: string[] = []
    for (const f of set.filesWith(/For your information|To review/i)) {
      if (f === LEAF || f === REGISTRY) continue
      const code = blankComments(readFileSync(path.join(ROOT, f), 'utf8'))
      if (!spelled(code)) continue
      code.split('\n').forEach((line, i) => { if (spelled(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`) })
    }
    expect(hits, 'read FOR_INFO_LABEL (src/core/org/thread-group-label.ts) instead of writing the word').toEqual([])
  })

  it('the scan sees a spelled word in a string, a template and JSX text, and none in a comment', () => {
    const body = (s: string) => spelled(blankComments(s))
    expect(body("const a = 'To review'")).toBe(true)
    expect(body('const a = `reads For your information`')).toBe(true)
    expect(body('const a = <span>For your information</span>')).toBe(true)
    expect(body("// Done reads To review\nconst a = 1")).toBe(false)
    expect(body("/** For your information */ const a = 'to review the diff'")).toBe(false)
  })

  it('the experiment texts that name the group spell the constant\'s words, and a summary stays short', () => {
    const named = EXPERIMENTAL_FEATURES.filter((e) => [e.description, 'summary' in e ? e.summary : ''].some((t) => t.includes(FOR_INFO_LABEL)))
    // threads_done_group and threads_fold_by_state name it today; a new one that does is welcome.
    expect(named.map((e) => e.id)).toEqual(expect.arrayContaining(['threads_done_group', 'threads_fold_by_state']))
    const source = readFileSync(path.join(ROOT, 'src/core/experimental.ts'), 'utf8')
    // Bundled into the session daemon: an import here would put the label's file in the daemon's version.
    expect(source).not.toMatch(/thread-group-label/)
    // Every spelling of the group's word in the registry is the constant's, letter for letter.
    const spellings = source.match(/for your information/gi) ?? []
    expect(spellings.length).toBeGreaterThanOrEqual(2)
    for (const w of spellings) expect(w).toBe(FOR_INFO_LABEL)
    expect(source).not.toMatch(/\bTo review\b/)
    for (const e of EXPERIMENTAL_FEATURES) {
      const summary = 'summary' in e ? e.summary : ''
      expect(summary.length, `${e.id} summary`).toBeLessThanOrEqual(120)
      expect(`${e.description} ${summary}`, `${e.id} spells the group's word`).not.toMatch(/"To review"/)
    }
  })
})
