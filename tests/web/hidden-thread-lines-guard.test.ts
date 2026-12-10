/**
 * The class guard of thread lines drawn in place (experiment chat_hidden_parts; 2026-12-14: a status
 * block a session wrote, its wrapper tag and the card lines after it, each a bare pink line of its
 * own). With hidden parts shown, every line Walnut hides from a reply as a thread's line is folded
 * into one closed line (hidden-card-lines-model.ts hiddenRuns), never drawn bare. The members are read
 * from the source, so a NEW form fails here until it is folded:
 *   1. every line test the thread-block strip makes (src/lib/internal-lines.ts stripReportLines) is a
 *      form of THREAD_LINE_FORMS, or listed below with why the line it tests is no thread line;
 *   2. every form has a sample here, reads as that form, and folds;
 *   3. over the shared cases both clients run (tests/fixtures/internal-lines/cases.json, made-up
 *      replies) and the card line forms, every hidden line is folded or is one of Walnut's other
 *      lines (the status report, its own self-closing tags), which stay marks as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREAD_LINE_FORMS, hiddenLinesOf, isStatusReportLine, stripInternalLines, threadLineForm, type ThreadLineForm } from '../../src/lib/internal-lines'
import { hiddenItems, hiddenRuns } from '../../web/src/components/sessions/hidden-card-lines-model'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/lib/internal-lines.ts'), 'utf8')

/** The body of one top-level function of the source, to the next top-level declaration. */
function body(name: string): string {
  const at = SOURCE.indexOf(`function ${name}(`)
  expect(at, name).toBeGreaterThan(0)
  const next = SOURCE.slice(at + 1).search(/\n(?:export )?(?:function|const|interface|type) /u)
  return SOURCE.slice(at, next < 0 ? undefined : at + 1 + next)
}

/** Line tests the strip makes that are no thread line, with why. */
const NOT_A_FORM: Record<string, string> = {
  FENCE: 'code: a fenced block shows as written',
  INDENTED_CODE: 'code: an indented block shows as written',
  VERSION_TAG: 'an old version tag, cut off the start of a line: a mark of its own',
  STATUS_FIELD_LINE: 'the status report (isField): a mark, as before',
  FIELD_START: 'a field name still coming in: held back, never drawn',
  BRIEF_FIELD: 'the Brief, a field of the status report',
  WALNUT_TAG_LINE: 'Walnut\'s own self-closing tags (the turn-end marker, the tasks line): marks, as before; a wrapper among them is a form',
  TAG_SO_FAR: 'a tag still coming in: held back, never drawn',
  CONTINUATION: 'a line carrying a field or a thread item on: hiddenRuns folds one under a thread line',
  LIST_ITEM: 'used with THREAD_ITEM and CONTINUATION only, never alone',
  LEADING_SPACE: 'measures indent only',
  ENDS_WITH_COLON: 'reads the words before the block (a lead-in), which stay',
  LEAD_IN: 'reads the words before the block (a lead-in), which stay',
  THREAD_ID: 'a line as far as it has come while streaming: held back, never drawn',
  THREAD_TAG_LINE: 'a form through status (threadStateOf reads it)',
  TAG_NAME: 'reads a thread tag\'s name, to find its closing line (inThreadTag): the tag\'s lines are the form status',
  SELF_CLOSING: 'tells a self-closing thread tag from one that spans lines; both are the form status',
  isField: 'the status report: a mark, as before',
  isBlock: 'the strip\'s own parameter: strict or item lines, both forms',
  isThreadStatusLine: 'the form status',
  isWrapper: 'the form wrapper',
  isWrapperOpen: 'a wrapper still coming in while streaming, the form wrapper once whole',
  threadLineSoFar: 'a thread line as far as it has come while streaming: held back, never drawn',
  headingSoFar: 'a heading as far as it has come while streaming: held back, never drawn',
  tagComing: 'a tag still coming in while streaming: held back, never drawn',
  asksHim: 'decides whether the block stays, never a line it hides',
  evidenceIn: 'decides whether the block stays, never a line it hides',
  carriesField: 'a continuation of a field: the status report',
  carriesThread: 'a continuation under a thread item: folded by hiddenRuns (CONTINUATION)',
  wrappedFrom: 'decides whether the block stays, never a line it hides',
  reportStart: 'the strip itself',
  sentenceCount: 'reads the words before the block, which stay',
  above: 'walks lines only',
  indent: 'measures indent only',
  bare: 'drops a line end only',
  keepTag: 'Walnut\'s own tags kept after the report',
}

const SAMPLES: Record<ThreadLineForm, string> = {
  status: 'th-0a1b2c3d4e5f: waiting | the seed order is placed | known',
  item: '- th-0a1b2c3d4e5f (Seed order): placed with the nursery',
  wrapper: '<walnut-turn-status>',
  heading: 'Thread status:',
  rule: '---',
}

describe('every thread line Walnut hides is folded, never drawn bare (experiment chat_hidden_parts)', () => {
  it('every line test of the thread-block strip is a form, or listed with why it is none', () => {
    const strip = body('stripReportLines')
    const tests = [...strip.matchAll(/\b([A-Z][A-Z0-9_]+)\.(?:test|exec)\(/gu)].map((m) => m[1])
    const calls = [...strip.matchAll(/\b((?:is|carries|heading|tag|thread|asks|evidence|wrapped|report|sentence|keep)[A-Za-z]*)\(/gu)].map((m) => m[1])
    const forms = SOURCE.slice(SOURCE.indexOf('export const THREAD_LINE_FORMS'), SOURCE.indexOf('export type ThreadLineForm'))
    const unlisted = [...new Set([...tests, ...calls])].filter((n) => !NOT_A_FORM[n] && !new RegExp(`\\b${n}\\b`, 'u').test(forms))
    expect(unlisted, 'a new line test of the strip: add its form to THREAD_LINE_FORMS, or list it here with why it is no thread line').toEqual([])
  })

  it('every form has a sample that reads as it and folds', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(THREAD_LINE_FORMS).sort())
    for (const [form, sample] of Object.entries(SAMPLES)) {
      expect(threadLineForm(sample), form).toBe(form)
      expect(hiddenRuns([sample]), form).toEqual([{ threads: true, items: [sample] }])
    }
  })

  it('over the shared cases, every hidden line is folded or is one of Walnut\'s other lines', () => {
    const cases: Array<{ label: string; text: string; streaming?: boolean }> =
      JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/internal-lines/cases.json'), 'utf8'))
    const CARDS = ['<walnut-card open="th-0a1b2c3d4e5f"/>', '<walnut-card thread="th-0a1b2c3d4e5f" state="answered" latest="beds dug"/>', '<walnut-card thread="th-1b2c3d4e5f60" merge="th-0a1b2c3d4e5f"/>',
      '<walnut-card thread="th-2c3d4e5f6071" under="th-0a1b2c3d4e5f" title="Pond"/>', '<walnut-card\n  thread="th-0a1b2c3d4e5f"\n  state="done"\n/>']
    const replies = [...cases.filter((c) => !c.streaming).map((c) => c.text), ...CARDS.map((c) => `The beds are dug.\n\n${c}`)]
    let folded = 0
    for (const text of replies) {
      const hidden = hiddenLinesOf(text, stripInternalLines(text))
      // From the Brief's field on, everything is the Brief, the status report (stripReportLines).
      const brief = hidden.includes('FOR_USER_BRIEF')
      for (const run of hiddenRuns(hiddenItems(hidden))) {
        if (run.threads) { folded += run.items.length; continue }
        for (const item of run.items) {
          if (brief) continue
          // Walnut's other lines: the status report and what carries it on, its own self-closing tags, a version tag.
          const other = isStatusReportLine(item) || /^\s+\S|^\s{0,3}(?:[-*+]|[0-9]+[.)])\s/u.test(item) || /^\s{0,3}<walnut-[a-z-]+[^>]*\/>\s*$/u.test(item) || /^\s*\[v[0-9a-f]{8}\]/u.test(item)
          expect(other, `${item}\n  of: ${text.slice(0, 120)}`).toBe(true)
        }
      }
    }
    expect(folded).toBeGreaterThan(40)
  })
})
