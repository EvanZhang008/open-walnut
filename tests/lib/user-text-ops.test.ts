/**
 * Class guard of the one list of words a session's op hands the user (src/lib/user-text-ops.ts),
 * which the reply-language send gate and the link note read. Every core write op that takes prose
 * (an argument named like words someone reads: text, title, message, summary, ...) is listed there or
 * exempt with why, a new op included; every prose argument of a listed op is one it reads or one it
 * says why not, a new argument included.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { opInputJsonSchema, listOpEntries, getOp } from '../../src/ops/registry.js'
import { USER_TEXT_EXEMPT, USER_TEXT_OPS, opUserText } from '../../src/lib/user-text-ops.js'

/** The last segment of an argument path that names words someone reads. */
const PROSE = /^(text|title|subject|markdown|html|message|reply|summary|latest|next|note|content|ask|ask_more|ask_new|detail|why|description|result|prompt|label|question|instructions|start_message|new|since_you_wrote|not_done|user_kind_why|user_request|user_words|user_kind_words|waiting_on)$/

/** Every string argument path of an op's JSON schema (arrays walked, enums and constants left out). */
function stringPaths(schema: unknown, at = '', out: string[] = []): string[] {
  const s = schema as { type?: unknown; enum?: unknown; const?: unknown; anyOf?: unknown[]; oneOf?: unknown[]; items?: unknown; properties?: Record<string, unknown> } | null
  if (!s || typeof s !== 'object') return out
  for (const alt of [...(s.anyOf ?? []), ...(s.oneOf ?? [])]) stringPaths(alt, at, out)
  if (s.type === 'string' && s.enum === undefined && s.const === undefined && at) out.push(at)
  if (s.type === 'array') stringPaths(s.items, at, out)
  if (s.properties) for (const [k, v] of Object.entries(s.properties)) stringPaths(v, at ? `${at}.${k}` : k, out)
  return out
}

const prosePaths = (name: string): string[] =>
  [...new Set(stringPaths(opInputJsonSchema(getOp(name)!)))].filter((p) => PROSE.test(p.split('.').pop()!))

/** Ops that take prose nobody reads as a session's words to the user, with why. */
const NOT_FOR_THE_USER: Record<string, string> = {}

describe('every op that takes prose is classed for the user\'s words (guard)', () => {
  let core: string[] = []
  beforeAll(async () => {
    await import('../../src/ops/index.js')
    core = listOpEntries().filter((e) => e.owner === 'core' && !e.op.tags.readonly && !e.op.deprecated && prosePaths(e.op.name).length).map((e) => e.op.name)
  })

  it('lists each such op, a new one included', () => {
    const unclassed = core.filter((n) => !USER_TEXT_OPS[n] && !USER_TEXT_EXEMPT[n] && !NOT_FOR_THE_USER[n])
    expect(unclassed, 'add the op to USER_TEXT_OPS (its fields the user reads) or USER_TEXT_EXEMPT (why not)').toEqual([])
  })

  it('every prose argument of a listed op is read or says why not, a new argument included', () => {
    const missing: string[] = []
    for (const [name, spec] of Object.entries(USER_TEXT_OPS)) {
      for (const p of prosePaths(name)) if (!spec.fields.includes(p) && !spec.others?.[p]) missing.push(`${name}.${p}`)
    }
    expect(missing).toEqual([])
  })

  it('every field it names is one the op takes, and is a string', () => {
    const bad: string[] = []
    for (const [name, spec] of Object.entries(USER_TEXT_OPS)) {
      const op = getOp(name)
      if (!op) { bad.push(`${name}: no such op`); continue }
      const all = stringPaths(opInputJsonSchema(op))
      for (const f of [...spec.fields, ...Object.keys(spec.others ?? {})]) if (!all.includes(f)) bad.push(`${name}.${f}`)
    }
    for (const name of Object.keys(USER_TEXT_EXEMPT)) if (!getOp(name)) bad.push(`${name}: no such op`)
    expect(bad).toEqual([])
  })

  it('reads the listed fields, nested and in arrays, and nothing else', () => {
    const t = opUserText('thread_update', { id: 'th-1', reply: 'R', options: [{ id: 'a', label: 'L1' }, { id: 'b', label: 'L2', detail: 'D' }], user_words: 'his' })!
    expect(t.text.split('\n\n').sort()).toEqual(['D', 'L1', 'L2', 'R'])
    expect(opUserText('task_report_set', { id: 't', report: { ask: 'A', user_words: 'his' } })!.text).toBe('A')
    expect(opUserText('note_write', { content: 'x' })).toBeNull()
  })

  // 2026-11-23: a lead's thread_update with a Chinese summary was refused for its English
  // user_kind_why, a line Walnut checks and never shows him (user-kind-letter.ts drops it).
  it('never reads user_kind_why, which the user never sees', () => {
    const why = 'Which of 10 page-header looks he wants is his own taste call on a screen he uses all day.'
    for (const op of ['thread_update', 'thread_create', 'human_inbox_send']) {
      expect(opUserText(op, { reply: 'R', text: 'R', subject: 'R', user_kind_why: why })!.text).not.toContain(why)
    }
    expect(opUserText('task_report_set', { report: { ask: 'A', user_kind_why: why } })!.text).toBe('A')
  })
})

/**
 * Every kind of item a close lists for the user (OwedSource in src/core/sessions/owed-to-user.ts:
 * "Left for you when this task was closed: ...") names the op fields a session writes its words
 * with, and the send gate reads each of them; a frame of Walnut's own is said so. A new kind fails
 * here until it is classed. 2026-11-30: a task note's "[WAIT] You: ..." line reached him in English.
 */
const OWED_WRITERS: Record<string, readonly string[] | string> = {
  progress: ['task_note_write.content'],
  ask: ['task_report_set.report.ask', 'task_update.report.ask'],
  letter: ['human_inbox_send.subject'],
  choice: ['board_set.html', 'board_edit.edits.new'],
  thread: ['thread_update.ask', 'thread_update.reply', 'thread_create.reply'],
  decision: ['task_complete.not_done', 'task_complete.result', 'task_send.not_done', 'task_send.result'],
  held: 'what an earlier hold listed: the items of the kinds above, kept',
}

describe('every item a close lists for the user is gated where it is written (guard)', () => {
  it('names each kind, a new one included', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/sessions/owed-to-user.ts'), 'utf8')
    const union = /export type OwedSource =([^;]+);/.exec(src)![1]
    const kinds = [...union.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort()
    expect(kinds, 'class the new kind in OWED_WRITERS: the op fields its words are written with').toEqual(Object.keys(OWED_WRITERS).sort())
  })

  it('the send gate reads every field it names', () => {
    const unread: string[] = []
    for (const writers of Object.values(OWED_WRITERS)) {
      if (typeof writers === 'string') continue
      for (const w of writers) {
        const [op, ...rest] = w.split('.')
        if (!USER_TEXT_OPS[op]?.fields.includes(rest.join('.'))) unread.push(w)
      }
    }
    expect(unread).toEqual([])
  })
})

/**
 * An op exempt because no screen of the user's shows its words stays so: each names the stored
 * field its words land in, and no web, phone or Mac app source reads that field. A screen that starts
 * showing it fails here: put the op back in USER_TEXT_OPS. 2026-12-21: 43 of 346 refusals in a week
 * were task_not_done_settle notes, read only by the tasks above (task_get).
 */
const UNSHOWN_FIELD: Record<string, { field: string; reader: RegExp }> = {
  task_not_done_settle: { field: 'result_report.settled.note', reader: /\bsettled[?!]?\.note\b|\bsettled\??\[['"]note['"]\]/ },
}
const UNSHOWN = 'no screen of the user\'s shows it'

describe('ops exempt as shown on no screen stay unshown (guard)', () => {
  const ROOT = path.resolve(__dirname, '../..')
  const SKIP = new Set(['node_modules', 'tests', 'WalnutTests', 'WalnutUITests', 'build', 'dist'])
  const walk = (dir: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, out) }
      else if (/\.(ts|tsx|swift)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
    }
    return out
  }

  it('each such exemption names the field its words land in', () => {
    const claimed = Object.entries(USER_TEXT_EXEMPT).filter(([, why]) => why.includes(UNSHOWN)).map(([op]) => op).sort()
    expect(claimed).toEqual(Object.keys(UNSHOWN_FIELD).sort())
  })

  it.each(Object.keys(UNSHOWN_FIELD))('no screen reads the words of %s', (op) => {
    const { field, reader } = UNSHOWN_FIELD[op]!
    const readers: string[] = []
    for (const dir of ['web/src', 'ios-native', 'desktop']) {
      for (const f of walk(path.join(ROOT, dir))) {
        if (reader.test(fs.readFileSync(f, 'utf8'))) readers.push(path.relative(ROOT, f))
      }
    }
    expect(readers, `${field} is shown there: move ${op} back to USER_TEXT_OPS`).toEqual([])
    expect(USER_TEXT_OPS[op]).toBeUndefined()
  })

  it('the reader pattern finds a reader', () => {
    expect(UNSHOWN_FIELD.task_not_done_settle!.reader.test('<p>{report.settled?.note}</p>')).toBe(true)
    expect(UNSHOWN_FIELD.task_not_done_settle!.reader.test('Text(report.settled!.note ?? "")')).toBe(true)
    expect(UNSHOWN_FIELD.task_not_done_settle!.reader.test('if report.settled == nil {')).toBe(false)
  })
})
