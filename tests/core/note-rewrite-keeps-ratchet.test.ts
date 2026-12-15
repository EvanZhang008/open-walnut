/**
 * Guard, the class "Walnut rewrites what someone else wrote and a detail is gone without the writer
 * knowing". 2026-12-15: an agent appended dated entries to its task note; the turn-end summary (a hidden
 * question the session answers, src/core/session-hooks/builtins.ts runTriage) folded them, and the lines
 * of the sections it shortened were kept nowhere.
 *
 * Three scans of the source, each failing when a new member appears:
 *  1. An entry joins a task note only through appendNoteEntry (src/core/note-sections.ts), which puts it
 *     in the kept entries no summary rewrites: no other code joins text onto a note.
 *  2. Every caller of a task note writer is listed with what it is: an entry, the person's own edit, a
 *     replace that keeps the entries, or the summary, which keeps the lines it leaves out first.
 *  3. Every file that asks a model a hidden question or calls the fast model says here what its answer
 *     becomes: Walnut's own text or a verdict (`own`), text that replaces what others wrote, with the
 *     function that keeps what it leaves out (`keeps`), or a named gap. A new caller fails until listed.
 *
 * The limits, said plainly. Scan 1 reads names (`x.note`, `currentNote`, ...): text joined onto a note held
 * in a variable of another name, across several lines, or by a single line break, passes it. Scan 2 reads the three writers of task-manager.ts: a write of
 * the `note` field through a raw row update is not one of them (today: a replica's and a host's merged
 * writes, a sync plugin's pull). Scan 3 reads the callers of four entry points, and each `own` line rests
 * on that module's own description; a session's own turn writes through ops, which answer their writer.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, literalEnd } from '../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}

const SOURCES = walk('src')
const read = new Map<string, string>()
/** A source file with its comments blanked, read once. */
const code = (rel: string): string => {
  if (!read.has(rel)) read.set(rel, blankComments(fs.readFileSync(path.join(ROOT, rel), 'utf-8')))
  return read.get(rel)!
}

/** The text of a call's arguments from the `(` at `open`, strings and patterns skipped as the language reads them. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const end = literalEnd(src, i)
    if (end > 0) { i = end - 1; continue }
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

describe('an entry joins a task note only through appendNoteEntry', () => {
  /**
   * A record's `.note` (or a variable named for a task's note), joined to more text across a blank line, on
   * one line: how every append was written before the helper (`t.note + '\n\n' + x`, a template, `+=`, a join, a concat).
   */
  const NAMED = /\.note\b(?!\s*\()|\b(?:currentNote|existingNote|oldNote|prevNote|taskNote)\b/
  const JOINS = /\\n\\n/
  const BY = /\+|\$\{|\.join\(|\.concat\(/
  /** Files with such a line that is no append to a task's note, each with why. */
  const NOT_A_TASK_NOTE_APPEND: Record<string, string> = {
    'src/core/boards/board-delivery.ts': 'a Board reminder\'s note, quoted into a message',
    'src/web/server.ts': 'a task\'s note quoted into a prompt, never written back',
  }

  it('no source file joins text onto a note', () => {
    const hits = SOURCES.filter((rel) => rel !== 'src/core/note-sections.ts'
      && code(rel).split('\n').some((l) => NAMED.test(l) && JOINS.test(l) && BY.test(l)))
    expect(hits.sort(), 'a new append to a note: use appendNoteEntry (note-sections.ts), or list the file here with why it is no task note append')
      .toEqual(Object.keys(NOT_A_TASK_NOTE_APPEND).sort())
  })

  it('the forms an append was once written in are all caught', () => {
    const caught = (l: string): boolean => NAMED.test(l) && JOINS.test(l) && BY.test(l)
    for (const line of [
      "t.note = t.note ? t.note + '\\n\\n' + content : content",
      "const newNote = currentNote ? currentNote + '\\n\\n' + entry : entry",
      'note: cur.note ? `${cur.note}\\n\\n${entry}` : entry,',
      "t.note += '\\n\\n' + entry",
      "t.note = [t.note, entry].join('\\n\\n')",
      "t.note = (t.note ?? '').concat('\\n\\n', entry)",
      'const next = `${t.note ?? \'\'}\\n\\n${entry}`',
    ]) expect(caught(line), line).toBe(true)
  })

  it('the places an append or one of Walnut\'s own lines lands all call a helper', () => {
    for (const rel of ['src/core/task-manager.ts', 'src/core/task-outbox.ts', 'src/core/offline-merge/companion-op.ts']) {
      expect(code(rel), rel).toMatch(/\bappendNoteEntry\(/)
    }
    expect(code('src/hooks/shared.ts')).toMatch(/\bappendToSections\(/)
  })
})

describe('every caller of a task note writer is known for what it is', () => {
  /**
   * The three ways code writes a task's note (src/core/task-manager.ts), and what each caller is:
   *  entry    addNote: the text becomes a kept entry;
   *  walnut   addNote with walnutLine: a notice Walnut writes itself, at the end of the sections;
   *  person   updateNote as the person editing the note wrote it (a route that takes their text);
   *  keeps    updateNote with keepEntries on: the kept entries stay, and entry lines it drops are kept first;
   *  summary  compareAndSetNote: a model's answer, written only after keepNoteLinesLeftOut.
   */
  type Kind = 'entry' | 'walnut' | 'person' | 'keeps' | 'summary'
  const CALLERS: Record<string, Kind[]> = {
    'src/web/routes/tasks.ts': ['entry', 'keeps'],
    'src/web/routes/task-v1.ts': ['entry', 'person'],
    'src/core/routines/run-start-deps.ts': ['walnut'],
    'src/core/pull-requests/pr-watch.ts': ['walnut'],
    'src/core/plugins/plugin-walnut-writes.ts': ['keeps', 'entry'],
    'src/core/session-hooks/builtins.ts': ['summary'],
    'src/core/health-monitor/fix-task.ts': ['entry', 'entry'],
  }
  /** A sync plugin's own updateNote (a push outward) is another function of the same name. */
  const OUTWARD = /\bsync\.updateNote\(|\basync updateNote\(|\bupdateNote\(task: Task/

  function kindsIn(rel: string): Kind[] {
    const out: Kind[] = []
    const src = code(rel)
    for (const m of src.matchAll(/\b(addNote|updateNote|compareAndSetNote)\(/g)) {
      const line = src.slice(src.lastIndexOf('\n', m.index!) + 1, src.indexOf('\n', m.index!))
      if (OUTWARD.test(line) || /\bfunction\s+\w+\(/.test(line)) continue
      // The call's own arguments, to its closing parenthesis (a call may run over two lines).
      const args = argsAt(src, m.index! + m[1]!.length)
      if (m[1] === 'addNote') out.push(/walnutLine:\s*true/.test(args) ? 'walnut' : 'entry')
      else if (m[1] === 'compareAndSetNote') out.push('summary')
      else out.push(/keepEntries:\s*(?:true|keepEntries === true)\s*\}/.test(args) ? 'keeps' : 'person')
    }
    return out
  }

  it('each caller is listed with what it is', () => {
    const found = Object.fromEntries(SOURCES
      .filter((rel) => rel !== 'src/core/task-manager.ts' && !rel.startsWith('src/integrations/'))
      .map((rel) => [rel, kindsIn(rel)] as const).filter(([, k]) => k.length))
    expect(found, 'a new writer of a task note: an append is addNote; a replace by anything but the person editing the note passes keepEntries; a model\'s answer keeps what it leaves out first').toEqual(CALLERS)
  })

  it('the one route an agent\'s replace takes passes the flag on, and only that route takes it from the body', () => {
    expect(code('src/web/routes/tasks.ts')).toMatch(/updateNote\(id, content, \{ keepEntries: keepEntries === true \}\)/)
    expect(code('src/ops/tasks.ts')).toMatch(/keep_entries: true/)
  })

  it('the summary keeps first, and falls back to shortening nothing', () => {
    const src = code('src/core/session-hooks/builtins.ts')
    const keep = src.indexOf('await keptLeftOut(taskId, assembled.leftOut)')
    const write = src.indexOf('await compareAndSetNote(')
    expect(keep).toBeGreaterThan(0)
    expect(write).toBeGreaterThan(keep)
    expect(src.slice(keep, write)).toMatch(/assembleNote\(existingNote, selfReport, \{ cannotKeep: true \}\)/)
    expect(src).toMatch(/await keepNoteLinesLeftOut\(taskId, lines\)/)
  })
})

describe('every hidden question and fast-model call says what its answer becomes', () => {
  type Use =
    | { kind: 'own'; writes: string }
    | { kind: 'keeps'; writes: string; by: string[] }
    | { kind: 'gap'; writes: string; missing: string }

  const USES: Record<string, Use> = {
    'src/core/session-hooks/builtins.ts': {
      kind: 'keeps', writes: 'the task note\'s sections and the task\'s own MEMORY.md (the title it may rewrite is the gap below)',
      by: ['keepNoteLinesLeftOut(', 'applyAgentMemoryAnswer(', 'noteShrinkRejected('],
    },
    'src/core/sessions/status-question.ts': {
      kind: 'keeps', writes: 'the status lines and the node\'s thread cards (an unread result stays whole under new words)',
      by: ['applyThreadLines('],
    },
    'src/core/overview-maintainer.ts': {
      kind: 'gap', writes: 'the body of a project SKILL.md, which the user and agents also write',
      missing: 'the body it replaces is kept nowhere and its writers are not told (only a rewrite under half the old length is refused)',
    },
    'src/core/sessions/session-extras.ts': { kind: 'own', writes: 'nothing: the answer to a side question the user asked is returned to them' },
    'src/core/diff-summary.ts': { kind: 'own', writes: 'Walnut\'s captions of a diff' },
    'src/core/approvals/summary.ts': { kind: 'own', writes: 'Walnut\'s summary on an approval that came with no words of its asker' },
    'src/core/conversation-title.ts': { kind: 'own', writes: 'a conversation tab\'s generated title' },
    'src/core/fork-title.ts': { kind: 'own', writes: 'a fork\'s generated label' },
    'src/core/fast-model-call.ts': { kind: 'own', writes: 'nothing: the entry point itself' },
    'src/core/cheap-model.ts': { kind: 'own', writes: 'nothing: the fast model\'s own entry point' },
    'src/core/hosts/host-learning.ts': { kind: 'own', writes: 'Walnut\'s description of a host' },
    'src/core/memory/working-memory-updater.ts': { kind: 'own', writes: 'working-memory.md, a file only Walnut writes' },
    'src/core/private-tasks/privacy-judge.ts': { kind: 'own', writes: 'a pass or fail verdict' },
    'src/core/project-summary.ts': { kind: 'own', writes: 'Walnut\'s summary of a project' },
    'src/core/quick-task-parse.ts': { kind: 'own', writes: 'the fields of a task being created from one line' },
    'src/core/routines/draft.ts': { kind: 'own', writes: 'a routine draft shown to the user before anything is saved' },
    'src/core/session-organize.ts': { kind: 'own', writes: 'the project a quick-start task is placed in' },
    'src/core/stt/compare/model-call.ts': { kind: 'own', writes: 'a voice comparison\'s verdict and cleaned copy, beside the original' },
    'src/core/task-ledger-desc.ts': { kind: 'own', writes: 'a task\'s generated one-line description for the ledger' },
    'src/core/transfer/brief.ts': { kind: 'own', writes: 'the handoff brief of a transfer' },
    'src/core/sessions/step-translate.ts': { kind: 'own', writes: 'a translation of a progress line, shown where the user reads it' },
    'src/core/sessions/unclear-ask.ts': { kind: 'own', writes: 'a verdict on whether a task\'s ask reads on its own' },
    'src/core/same-ask-meaning.ts': { kind: 'own', writes: 'a verdict: two asks are one decision' },
    'src/core/org/thread-audit-call.ts': { kind: 'own', writes: 'verdicts on which cards are one subject (a merge they lead to carries the words: tests/core/org/thread-merge-callers-guard.test.ts)' },
    'src/core/org/thread-seen-check.ts': { kind: 'own', writes: 'a verdict: he reacted to this answer' },
    'src/core/org/done-has-result.ts': { kind: 'own', writes: 'a verdict: a Done card holds something for him' },
    'src/core/org/thread-readable-write.ts': { kind: 'own', writes: 'a title and summary stored beside his words, which stay as typed' },
    'src/core/org/thread-answered-check.ts': { kind: 'own', writes: 'a verdict: a reply answered his question' },
    'src/core/org/thread-join-check.ts': { kind: 'own', writes: 'a verdict: a message is the thread\'s subject' },
  }

  /** Rewrites of others\' text inside a listed file that keep nothing yet. */
  const OTHER_GAPS = {
    'src/core/session-hooks/builtins.ts applyTitleDirective': 'a title the summary rewrites is replaced; the old one is kept nowhere (a topic is told to the task: noticeTitleTopic)',
  }

  const ASKS = /\b(?:fastCallText|callFastModel|requestTurnCompleteSelfReport|askSideQuestion)\(/
  // The providers define and forward the questions; they write nothing with the answer.
  const callers = SOURCES.filter((rel) => !rel.startsWith('src/providers/') && ASKS.test(code(rel))).sort()

  it('every caller is listed, and nothing listed is gone', () => {
    expect(callers, 'a new hidden question or fast-model call: list the file with what its answer becomes; if it replaces text others wrote, keep what it leaves out')
      .toEqual(Object.keys(USES).sort())
  })

  it('a caller that replaces others\' text calls what keeps the rest', () => {
    for (const [rel, use] of Object.entries(USES)) {
      if (use.kind !== 'keeps') continue
      const src = code(rel)
      for (const fn of use.by) expect(src.includes(fn), `${rel} no longer calls ${fn}`).toBe(true)
    }
  })

  it('the known gaps only shrink', () => {
    const gaps = Object.entries(USES).filter(([, u]) => u.kind === 'gap').map(([rel]) => rel)
    expect(gaps, 'a gap was added: a rewrite of others\' text ships with its keep, never as a new gap').toEqual(['src/core/overview-maintainer.ts'])
    expect(Object.keys(OTHER_GAPS)).toEqual(['src/core/session-hooks/builtins.ts applyTitleDirective'])
  })
})
