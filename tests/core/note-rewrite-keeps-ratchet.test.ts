/**
 * Guard, the class "Walnut rewrites what someone else wrote and a detail is gone without the writer
 * knowing". 2026-12-15: an agent appended dated entries to its task note; the turn-end summary (a hidden
 * question the session answers, src/core/session-hooks/builtins.ts runTriage) folded them, and the lines
 * of the sections it shortened were kept nowhere.
 *
 * Four scans of the source, each failing when a new member appears:
 *  1. An entry joins a task note only through appendNoteEntry (src/core/note-sections.ts), which puts it
 *     in the kept entries no summary rewrites: no other code joins text onto a note.
 *  2. Every caller of a task note writer is listed with what it is: an entry, the person's own edit, a
 *     replace that keeps the entries, or the summary, which keeps the lines it leaves out first.
 *  3. Every file that asks a model a hidden question or calls the fast model says here what its answer
 *     becomes: Walnut's own text or a verdict (`own`), or text that replaces what others wrote, with the
 *     function that keeps what it leaves out (`keeps`). A new caller fails until listed; there is no
 *     third kind: a rewrite of others' text ships with its keep (the two gaps the first version named,
 *     a project SKILL.md body and a task's title, were closed 2026-12-16).
 *  4. Every call (in no route and no op: those answer their writer) that sets a task's title or rewrites a
 *     skill file through the skill store is listed, by file and count, with why no word of a person's is lost.
 *
 * The limits, said plainly. Scan 1 reads names (`x.note`, `currentNote`, ...): text joined onto a note held
 * in a variable of another name, across several lines, or by a single line break, passes it. Scan 2 reads the three writers of task-manager.ts: a write of
 * the `note` field through a raw row update is not one of them. A replica's and an away host's queued
 * writes are such a write: they go through the one merge (offline-merge/task-fields.ts), held below; a
 * sync plugin's pull is the one left unread. Scan 3 reads the callers of four entry points, and each `own` line rests
 * on that module's own description; a session's own turn writes through ops, which answer their writer. A
 * background job that asks the main model directly (`sendMessage`) and takes no text through one of the four
 * is not seen. Scan 4 reads a `title` key written in the arguments of updateTask or updateTaskRaw: a patch
 * built in a variable (a sync plugin's pull, the merge of a queued write, which cuts a session's long title
 * as online), a quoted key (`{ 'title': x }`), a wrapper of another name, and a SKILL.md written straight to disk (the copies Walnut hands a host) pass it.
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
    'src/core/org/thread-merge-left.ts': 'the earlier note a thread card keeps under its summary, never a task\'s note',
    'src/lib/hybrid-search/chunk.ts': 'a search document\'s fields as the one text its vector is of, never written back',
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
    // entry: the old title, kept before the summary renames the task (keepTitleBeforeRename).
    'src/core/session-hooks/builtins.ts': ['entry', 'summary'],
    'src/core/health-monitor/fix-task.ts': ['entry', 'entry', 'entry'],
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
      else out.push(/keepEntries:\s*(?:true|keepEntries === true)\s*[,}]/.test(args) ? 'keeps' : 'person')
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
    expect(code('src/web/routes/tasks.ts')).toMatch(/updateNote\(id, content, \{ keepEntries: keepEntries === true, expectedHash \}\)/)
    expect(code('src/ops/tasks.ts')).toMatch(/keep_entries: true/)
  })

  it('a replace made away from the main computer keeps the entries, on the host and in the merge', () => {
    // The away host queues the sections with the entries it shows; the flag is read on the console route only.
    const away = code('src/replica/away-writes.ts')
    expect(away).toMatch(/const kept = replaceKeepingEntries\(row\.note as string, value\)\s+return port\.taskUpdate\(w, actor, p\.id!, \{ note: kept \}\)/)
    expect(away, 'the note is queued by its own handler, never as a bare text field').not.toMatch(/textField\('note'\)/)
    expect(away).toMatch(/pattern: '\/tasks\/:id\/note', handle: note\(true\)/)
    expect(away).toMatch(/pattern: '\/v1\/tasks\/:id\/note', handle: note\(false\)/)
    // The merge marks every note write that is not a person's, and reads the mark where it merges and where it merges ahead.
    // (What the mark does to a session's, a device's and an unnamed writer's record: tests/core/offline-merge/drain-correctness.test.ts.)
    expect(code('src/core/offline-merge/apply-fields.ts'))
      .toMatch(/const asSent = ctx\.hostKey === COMPANION_HOST_KEY \|\| record\.person === true \|\| actorRules\(record\.actor\)\.person;\s+fields = \{ \.\.\.fields, note: \{ \.\.\.fields\.note, keepEntries: !asSent \} \}/)
    const merge = code('src/core/offline-merge/task-fields.ts')
    expect(merge).toMatch(/const kept = withMacEntries\(str\(r\.take\), str\(mac\[field\]\)\)/)
    expect(merge.match(/noteWriteKeepingEntries\(fields\[field\], mac\[field\]\)/g)?.length).toBe(2)
    expect(merge.match(/\bnoteParts\(/g)?.length, 'the note merges by its parts in resolveOne and in premergeTexts').toBe(3)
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

  const USES: Record<string, Use> = {
    'src/core/session-hooks/builtins.ts': {
      kind: 'keeps', writes: 'the task note\'s sections, the task\'s own MEMORY.md and the task\'s title',
      by: ['keepNoteLinesLeftOut(', 'applyAgentMemoryAnswer(', 'noteShrinkRejected(', 'keepTitleBeforeRename('],
    },
    'src/core/sessions/status-question.ts': {
      kind: 'keeps', writes: 'the status lines and the node\'s thread cards (an unread result stays whole under new words)',
      by: ['applyThreadLines('],
    },
    'src/core/overview-maintainer.ts': {
      kind: 'keeps', writes: 'the body of a project SKILL.md, which the user and agents also write',
      by: ['keptBodyLinesLeftOut(', 'keepSkillLinesLeftOut('],
    },
    'src/core/sessions/working-status.ts': { kind: 'own', writes: 'the task\'s own words on its work (Task.work_words), over its earlier answer to the same question' },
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
    'src/core/sessions/voice-ack.ts': { kind: 'own', writes: 'nothing: one sentence returned to the voice client, which says it aloud; it joins no message, note or history' },
    'src/core/sessions/unclear-ask.ts': { kind: 'own', writes: 'a verdict on whether a task\'s ask reads on its own' },
    'src/core/same-ask-meaning.ts': { kind: 'own', writes: 'a verdict: two asks are one decision' },
    'src/core/org/thread-audit-call.ts': { kind: 'own', writes: 'verdicts on which cards are one subject (a merge they lead to carries the words: tests/core/org/thread-merge-callers-guard.test.ts)' },
    'src/core/org/done-has-result.ts': { kind: 'own', writes: 'a verdict: a Done card holds something for him' },
    'src/core/org/thread-readable-write.ts': { kind: 'own', writes: 'a title and summary stored beside his words, which stay as typed' },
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

  it('the skill body rewrite keeps first: the body is written only after its left-out lines are kept', () => {
    const src = code('src/core/overview-maintainer.ts')
    expect(src.match(/\bupdateSkill\(/g)?.length, 'a second skill write in the maintainer: keep what it leaves out first').toBe(1)
    expect(src).toMatch(/const gone = bodyLinesLeftOut\(skillBody\(skill\.content\), answer\.skill\);\s+if \(keptBodyLinesLeftOut\(location, gone\)\) \{[\s\S]{0,400}?await updateSkill\(key, md\)/)
    const keeper = src.slice(src.indexOf('function keptBodyLinesLeftOut('))
    expect(keeper.indexOf('keepSkillLinesLeftOut(')).toBeGreaterThan(0)
    expect(keeper.indexOf('return false')).toBeGreaterThan(keeper.indexOf('keepSkillLinesLeftOut('))
    // The log says so only after the body is written.
    expect(src.indexOf('sayBodyRewritten(location, gone.length)')).toBeGreaterThan(src.indexOf('await updateSkill(key, md)'))
  })

  it('the title rename keeps first: the title is written only after the old one is a kept entry', () => {
    const src = code('src/core/session-hooks/builtins.ts')
    const keep = src.indexOf('if (!(await keepTitleBeforeRename(taskId, fresh.title, next, fresh.note))) return')
    const write = src.indexOf("await updateTask(taskId, { title: next }, { source: 'title-drift' })")
    expect(keep).toBeGreaterThan(0)
    expect(write).toBeGreaterThan(keep)
    const keeper = src.slice(src.indexOf('async function keepTitleBeforeRename('), src.indexOf('async function applyTitleDirective('))
    expect(keeper).toMatch(/await addNote\(taskId, /)
    expect(keeper).toMatch(/to === old \|\| to\.startsWith\(`\$\{old\} `\)/)
  })
})

describe('every title or skill file that code rewrites is known for what it is', () => {
  const OUTSIDE = SOURCES.filter((rel) => !rel.startsWith('src/web/routes/') && !rel.startsWith('src/ops/'))
  /** How many calls of one of `fns` in a file have arguments `wants` reads as a member (a definition is no call). */
  function callsIn(rel: string, fns: string, wants: (args: string) => boolean): number {
    const src = code(rel)
    return [...src.matchAll(new RegExp(`\\b(?:${fns})\\(`, 'g'))].filter((m) => {
      const line = src.slice(src.lastIndexOf('\n', m.index!) + 1, m.index!)
      return !/\bfunction\s*$/.test(line) && wants(argsAt(src, m.index! + m[0].length - 1))
    }).length
  }
  const counted = (fns: string, wants: (args: string) => boolean): Record<string, number> =>
    Object.fromEntries(OUTSIDE.map((rel) => [rel, callsIn(rel, fns, wants)] as const).filter(([, n]) => n > 0))
  /** A `title` key anywhere in a call's arguments: `{ title }`, `{ a, title: x }`, a callback that returns one. */
  const TITLE_KEY = /[{,]\s*title\b\s*(?::|,|\})/

  it('each call that sets a task title says why no word of a person is lost', () => {
    // Per file: how many such calls, and why each is no silent rewrite.
    const TITLE_WRITERS: Record<string, [number, string]> = {
      'src/core/session-hooks/builtins.ts': [2, 'title-drift keeps the old title first (keepTitleBeforeRename); the auto-title writes only over the placeholder it re-reads'],
      'src/core/sessions/lane-ask-link.ts': [1, 'an ask follows its chat: the person\'s own rename, or over a placeholder or the chat\'s previous automatic title'],
      'src/core/sessions/personal-ai-lane.ts': [1, 'the person files a chat as a task: the title they typed, or the chat\'s own name'],
      'src/core/sessions/quick-start.ts': [1, 'the placeholder of a task this very call just made'],
      'src/core/sessions/session-controls.ts': [1, 'refines only the "Fork of" placeholder Walnut made a moment before'],
      'src/core/sessions/task-title-brake.ts': [1, 'refines only the cut the brake made of a session\'s long title; that session was told (title_shortened_from)'],
      'src/core/sessions/external-session-import.ts': [1, 'an imported session\'s task: only over the import\'s own stale title, read again under the lock'],
      'src/core/org/vp-title-migration.ts': [1, 'renames the legacy title Walnut gave a lead; a title the user changed stays'],
      'src/core/org/org-store.ts': [1, 'the placeholder "Main" becomes Walnut\'s own name for the main task'],
    }
    expect(counted('updateTask|updateTaskRaw', (args) => TITLE_KEY.test(args)),
      'a new write of a task title by code: it writes only over Walnut\'s own text, or keeps the old title first (keepTitleBeforeRename)')
      .toEqual(Object.fromEntries(Object.entries(TITLE_WRITERS).map(([rel, [n]]) => [rel, n])))
  })

  it('the title key is read wherever it stands in a call', () => {
    for (const args of ['id, { title }, { source }', 'id, { phase: \'TODO\', title: next }', 'id, { cwd, ...(x ? {} : { title: y }) }', 'id, (cur) => (ok(cur) ? { title } : null)', 'id, {\n  title,\n  project }']) {
      expect(TITLE_KEY.test(args), args).toBe(true)
    }
    for (const args of ['id, { phase }', 'id, { note: cur.title }', 'id, (cur) => (cur.title === old ? { phase } : null)']) expect(TITLE_KEY.test(args), args).toBe(false)
  })

  it('the one place code rewrites a skill file through the store keeps what it leaves out', () => {
    expect(counted('updateSkill', () => true),
      'a new rewrite of a skill file by code: keep the lines it leaves out first (keepSkillLinesLeftOut)')
      .toEqual({ 'src/core/overview-maintainer.ts': 1 })
  })
})
