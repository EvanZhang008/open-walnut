/**
 * The class guard of thread lines drawn in place (experiment chat_hidden_parts; 2026-12-14: a status
 * block a session wrote, its wrapper tag and the card lines after it, each a bare pink line of its
 * own). With hidden parts shown, every line Walnut hides from a reply as a thread's line is folded
 * into one closed line (hidden-card-lines-model.ts hiddenRuns), never drawn bare. The members are read
 * from the source, so a NEW form fails here until it is folded:
 *   1. every line test the strip makes (src/lib/internal-lines.ts reportView), every line test of the
 *      thread list rule (src/lib/thread-list-lines.ts hideListLines, experiment threads_list_hidden)
 *      and every pattern of a thread's line (src/lib/thread-line-patterns.ts) is a form of
 *      THREAD_LINE_FORMS, or listed below with why the line it tests is no line that is hidden;
 *   2. every form has a sample here, reads as that form, and folds;
 *   3. over the shared cases both clients run (tests/fixtures/internal-lines/cases.json) and the list
 *      rule's cases (list-hidden-cases.json), made-up replies, each split as the server serves it with
 *      the list switch off and on, and the card line forms, every hidden line is folded or is one of
 *      Walnut's other lines (the status report, a version tag), which stay marks as before; a line that is
 *      one of Walnut's own tags always folds (tests/web/hidden-walnut-tags-guard.test.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THREAD_LINE_FORMS, isStatusReportLine, splitInternalLines, stripInternalLines, threadLineForm, type ThreadLineForm } from '../../src/lib/internal-lines'
import { hiddenLinesOf } from '../../src/lib/reply-parts'
import { hiddenItems, hiddenRuns, walnutTagOf } from '../../web/src/components/sessions/hidden-card-lines-model'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const SOURCE = read('src/lib/internal-lines.ts')
const LIST_SOURCE = read('src/lib/thread-list-lines.ts')
const PATTERNS = read('src/lib/thread-line-patterns.ts')

/** The body of one top-level function of a source, to the next top-level declaration. */
function body(name: string, source = SOURCE): string {
  const at = source.indexOf(`\nfunction ${name}(`) >= 0 ? source.indexOf(`\nfunction ${name}(`) : source.indexOf(`\nexport function ${name}(`)
  expect(at, name).toBeGreaterThan(0)
  const next = source.slice(at + 1).search(/\n(?:export )?(?:function|const|interface|type) /u)
  // From its parameters on: its own name is no line test.
  const whole = source.slice(at, next < 0 ? undefined : at + 1 + next)
  return whole.slice(whole.indexOf('(') + 1)
}

/** The patterns a body tests a line with (`X.test(`, `X.exec(`). */
const patternTests = (src: string) => [...src.matchAll(/\b([A-Z][A-Z0-9_]+)\.(?:test|exec)\(/gu)].map((m) => m[1])
/** Every name a source declares (a function, a const, a let), at any depth. */
const declared = (src: string) => new Set([...src.matchAll(/\b(?:function|const|let)\s+([A-Za-z_$][\w$]*)/gu)].map((m) => m[1]))
/** What thread-line-patterns.ts exports: one copy the strip and the list rule both read. */
const PATTERN_EXPORTS = [...PATTERNS.matchAll(/^export const ([A-Za-z_$][\w$]*)/gmu)].map((m) => m[1])
const FORMS = SOURCE.slice(SOURCE.indexOf('export const THREAD_LINE_FORMS'), SOURCE.indexOf('export type ThreadLineForm'))
const unlistedOf = (names: readonly string[]) => [...new Set(names)].filter((n) => !NOT_A_FORM[n] && !new RegExp(`\\b${n}\\b`, 'u').test(FORMS))

/** Line tests the strip makes that are no thread line, with why. */
const NOT_A_FORM: Record<string, string> = {
  FENCE: 'code: a fenced block shows as written',
  INDENTED_CODE: 'code: an indented block shows as written',
  VERSION_TAG: 'an old version tag, cut off the start of a line: a mark of its own',
  STATUS_FIELD_LINE: 'the status report (isField): a mark, as before',
  FIELD_START: 'a field name still coming in: held back, never drawn',
  ABOUT_ONLY_LINE: 'a tasks line, passed over when the strip walks up (every screen takes it off, message-about.ts): never a line it takes',
  BRIEF_FIELD: 'the Brief, a field of the status report',
  WALNUT_TAG_LINE: 'Walnut\'s own self-closing tags (the turn-end marker, the tasks line): folded as tags (hiddenRuns walnutTagOf, hidden-walnut-tags-guard); a wrapper among them is a form',
  TAG_SO_FAR: 'a tag still coming in: held back, never drawn',
  CONTINUATION: 'a line carrying a field or a thread item on: hiddenRuns folds one under a thread line',
  LIST_ITEM: 'used with THREAD_ITEM and CONTINUATION only, never alone',
  LEADING_SPACE: 'measures indent only',
  ENDS_WITH_COLON: 'reads the words before the block (a lead-in), which stay',
  LEAD_IN: 'reads the words before the block (a lead-in), which stay',
  THREAD_ID: 'the id inside the forms status, list and id; alone, a line as far as it has come while streaming: held back',
  THREAD_TAG_LINE: 'a form through status (threadStateOf reads it)',
  TAG_NAME: 'reads a thread tag\'s name, to find its closing line (inThreadTag): the tag\'s lines are the form status',
  WRAPPER_NAME: 'reads a wrapper line\'s name, to pair its opening with its closing line: the lines are the form wrapper',
  SELF_CLOSING: 'tells a self-closing thread tag from one that spans lines; both are the form status',
  isField: 'the status report: a mark, as before',
  isBlock: 'the strip\'s own parameter: strict or item lines, both forms',
  isThreadStatusLine: 'the form status',
  isWrapper: 'the form wrapper',
  isWrapperOpen: 'a wrapper still coming in while streaming, the form wrapper once whole',
  CLIENT_READ_TAGS: 'the tags a client reads back from the text: never a wrapper, never a hidden line',
  isClientReadTagLine: 'keeps a tag a client reads out of the form wrapper: never a hidden line',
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
  // The patterns of a thread's line (thread-line-patterns.ts), each a part of a form or no hidden line.
  THREAD_STATE: 'the state word inside the forms status and list',
  TABLE_OR_QUOTE: 'a table row or a quote: never a thread line (the forms status, list and id say no)',
  ID_FIRST: 'what may stand before the id: a part of the forms status, list and id',
  TITLE_FIRST: 'a title before the id: a part of the forms status and list',
  TITLE_ID_CLOSE: 'the bracket after a title-first id: a part of the forms status and list',
  THREAD_AFTER_ID: 'what may stand after the id: a part of the forms status, list and id',
  EVIDENCE: 'proof a block or a list line holds: decides whether it stays, never a line it hides',
  EVIDENCE_TAIL: 'trims proof only',
  THREAD_ID_SO_FAR: 'a thread line as far as it has come while streaming: held back, never drawn',
  LIST_ID_SO_FAR: 'a list line as far as it has come while streaming: held back, never drawn',
  TITLE_ITEM_SO_FAR: 'a list item as far as it has come while streaming: held back, never drawn',
  ID_SO_FAR_END: 'an id as far as it has come while streaming: held back, never drawn',
  WALNUT_WRAPPER_LINE: 'the form wrapper (isWrapper, isWrapperOpen)',
  CLOSING_TAG: 'the closing line of a wrapper: the form wrapper',
  MADE_UP_WRAPPER_LINE: 'a wrapper tag a session made up (isMadeUpWrapper): the form wrapper',
  isMadeUpWrapper: 'the form wrapper',
  inBlock: 'decides whether a made-up tag pair wraps thread lines (the forms status, item and list), never a line it hides',
  // The line tests of the thread list rule (thread-list-lines.ts hideListLines, withoutEmptiedWrappers).
  isLeadIn: 'reads the words before a list (a lead-in), which stay',
  listEvidenceIn: 'decides whether a list line stays (without its id), never a line it hides',
  waitsFrom: 'a list line as far as it has come while streaming: held back, never drawn',
  listLineWords: 'the words a kept list line is drawn as; the line itself is the form list',
  reportView: 'the strip itself, read again without a last line that is a tag as far as it has come',
  withoutWrapperSoFar: 'a made-up wrapper or a tag as far as it has come at the end while streaming: held back, never drawn',
  fromPool: 'reads which list lines the whole reply kept, for a piece of it: decides whether a list line stays',
  madeUpWrappers: 'decides which tags a session made up around its list (`<thread-status>`) go with it; each such line is the form wrapper (MADE_UP_WRAPPER_LINE)',
  shapeOf: 'reads which lines are list lines, a heading over them and a made-up wrapper (the forms list, heading, wrapper), and whether a lead-in is over one',
  LIST_ITEM_LINE: 'reads a list item above a list line as part of its run, to find its lead-in: never a line it hides',
  introduced: 'walks the lines above a list line to its lead-in: decides whether it stays, never a line it hides',
  introducedAt: 'walks the lines above a list line to its lead-in: decides whether it stays, never a line it hides',
  withoutEmptiedWrappers: 'takes out a wrapper pair the hide emptied: the form wrapper',
  wrapperName: 'reads a wrapper\'s name, to pair it: the form wrapper',
  headingOver: 'a heading over list lines: the form heading',
  headingGoes: 'a heading over list lines: the form heading',
  gone: 'a list line that goes: the form list',
  next: 'walks lines only',
  passOver: 'walks the lines above a list to its lead-in',
  b: 'drops a line end only',
}

const SAMPLES: Record<ThreadLineForm, string> = {
  list: 'th-0a1b2c3d4e5f: waiting | the seed order is placed | known',
  id: 'th-0a1b2c3d4e5f:',
  status: '**th-0a1b2c3d4e5f** (Seed order): waiting, the nursery has not answered',
  item: '- th-0a1b2c3d4e5f (Seed order): placed with the nursery',
  wrapper: '<walnut-turn-status>',
  heading: 'Thread status:',
  rule: '---',
}

describe('every thread line Walnut hides is folded, never drawn bare (experiment chat_hidden_parts)', () => {
  it('every line test of the strip is a form, or listed with why it is none', () => {
    const strip = body('reportView')
    const calls = [...strip.matchAll(/\b((?:is|carries|heading|tag|thread|asks|evidence|wrapped|report|sentence|keep)[A-Za-z]*)\(/gu)].map((m) => m[1])
    expect(unlistedOf([...patternTests(strip), ...calls]), 'a new line test of the strip: add its form to THREAD_LINE_FORMS, or list it here with why it is no thread line').toEqual([])
  })

  it('every line test of the thread list rule is a form, or listed with why it is none', () => {
    const rule = body('hideListLines', LIST_SOURCE) + body('shapeOf', LIST_SOURCE) + body('withoutEmptiedWrappers', LIST_SOURCE)
    const known = new Set([...declared(LIST_SOURCE), ...PATTERN_EXPORTS])
    const calls = [...rule.matchAll(/\b([A-Za-z_$][\w$]*)\(/gu)].map((m) => m[1]).filter((n) => known.has(n))
    expect(calls).toContain('isThreadListLine')
    expect(unlistedOf([...patternTests(rule), ...calls]), 'a new line test of the list rule: add its form to THREAD_LINE_FORMS, or list it here with why it is no hidden line').toEqual([])
  })

  it('every pattern of a thread\'s line is a form, or listed with why it is none', () => {
    expect(PATTERN_EXPORTS.length).toBeGreaterThan(15)
    expect(unlistedOf(PATTERN_EXPORTS), 'a new pattern of a thread\'s line: add its form to THREAD_LINE_FORMS, or list it here with why it is no hidden line').toEqual([])
  })

  it('every form has a sample that reads as it and folds', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(THREAD_LINE_FORMS).sort())
    for (const [form, sample] of Object.entries(SAMPLES)) {
      expect(threadLineForm(sample), form).toBe(form)
      expect(hiddenRuns([sample]), form).toEqual([{ folded: true, items: [sample] }])
    }
  })

  it('a wrapper a session made up around its list, and a tag still being written, fold as the form wrapper', () => {
    // QA 2026-12-15: with hidden parts shown, `<garden-status>` and its start while it streamed drew as raw text in the row.
    for (const line of ['<garden-status>', '</garden-status>', '<garden-sta', '</garden', '<']) {
      expect(threadLineForm(line), line).toBe('wrapper')
      expect(hiddenRuns([line]), line).toEqual([{ folded: true, items: [line] }])
    }
    // Markdown and HTML a reply uses stay no thread line.
    for (const line of ['<details>', '<br/>', '- a plain item', 'The beds are dug.']) expect(threadLineForm(line), line).toBeNull()
  })

  it('over the shared cases, every hidden line is folded or is one of Walnut\'s other lines', () => {
    const cases: Array<{ label: string; text: string; streaming?: boolean }> =
      JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/internal-lines/cases.json'), 'utf8'))
    const CARDS = ['<walnut-card open="th-0a1b2c3d4e5f"/>', '<walnut-card thread="th-0a1b2c3d4e5f" state="answered" latest="beds dug"/>', '<walnut-card thread="th-1b2c3d4e5f60" merge="th-0a1b2c3d4e5f"/>',
      '<walnut-card thread="th-2c3d4e5f6071" under="th-0a1b2c3d4e5f" title="Pond"/>', '<walnut-card\n  thread="th-0a1b2c3d4e5f"\n  state="done"\n/>']
    const listCases: Array<{ text: string }> = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/internal-lines/list-hidden-cases.json'), 'utf8'))
    // A status block a session wrapped in a tag of its own, kept (a path the words lack; the whole reply).
    const WRAPPED = ['The beds are dug.\n\n<walnut-turn-status>\nth-0a1b2c3d4e5f: done | the plan is in /srv/garden/plan.txt | known\nth-1b2c3d4e5f60: done | the hedge is cut | known\n</walnut-turn-status>',
      '<walnut-turn-status>\nth-1b2c3d4e5f60: done | the hedge is cut | known\n**th-0a1b2c3d4e5f**: waiting | the seed order | known\n</walnut-turn-status>']
    const replies = [...cases.filter((c) => !c.streaming).map((c) => c.text), ...listCases.map((c) => c.text), ...WRAPPED, ...CARDS.map((c) => `The beds are dug.\n\n${c}`)]
    // Each as the shared strip leaves it, and as the server serves it with the list switch off and on.
    const hiddenOf = [(t: string) => hiddenLinesOf(t, stripInternalLines(t)), (t: string) => splitInternalLines(t).hidden ?? '', (t: string) => splitInternalLines(t, true).hidden ?? '']
    let folded = 0
    for (const [text, hide] of replies.flatMap((t) => hiddenOf.map((h) => [t, h] as const))) {
      const hidden = hide(text)
      // From the Brief's field on, everything is the Brief, the status report (stripReportLines).
      const brief = hidden.includes('FOR_USER_BRIEF')
      for (const run of hiddenRuns(hiddenItems(hidden))) {
        if (run.folded) { folded += run.items.length; continue }
        for (const item of run.items) {
          // A line that is one of Walnut's tags always folds, the Brief's lines too.
          expect(walnutTagOf(item), `a tag of Walnut's drawn bare: ${item}\n  of: ${text.slice(0, 120)}`).toBeNull()
          if (brief) continue
          // Walnut's other lines: the status report and what carries it on, a version tag.
          const other = (isStatusReportLine(item) || /^\s+\S|^\s{0,3}(?:[-*+]|[0-9]+[.)])\s/u.test(item) || /^\s*\[v[0-9a-f]{8}\]/u.test(item))
          expect(other, `${item}\n  of: ${text.slice(0, 120)}`).toBe(true)
        }
      }
    }
    expect(folded).toBeGreaterThan(40)
  })
})
