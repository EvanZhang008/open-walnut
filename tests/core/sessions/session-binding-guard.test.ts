/**
 * What a session is bound to changes in one place: src/core/sessions/session-binding.ts
 * (bindSession), which writes the lane, the task and the project on the server that judges the
 * session. On a session its host judges those are the host's fields, and a leader's own record
 * update of them is left out without an error (2026-12-25: a side question's lane rename and a
 * promote's task were both lost that way, and the thread was retired under its question).
 *
 * This reads the source: a record update whose arguments name one of those fields.
 *   lane              none. A row is born with its lane; a change goes through bindSession.
 *   taskId, project   only the files listed, as they stood on 2026-12-25. Whether each can meet a
 *                     row a host judges was not checked then; a new writer binds through
 *                     bindSession, or is added here with what was checked.
 * Not seen here: a patch built in a variable (the binding's own tests cover its one writer), a
 * batch update, and a helper that writes the row for its caller (a session linked to a
 * task). Whether each of those can meet a row a host judges was not checked on 2026-12-25. A value
 * named like a field in a ternary (`x ? lane : y`) reads as a key: stricter, never looser.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { callsOf } from '../../helpers/source-calls'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

/** Files whose record updates name a task or a project directly (see the header). */
const KNOWN_TASK_WRITERS = [
  'src/core/session-tracker.ts',
  'src/core/sessions/adopt-search-session.ts',
  'src/core/sessions/folder-gone.ts',
  'src/core/sessions/split-multi-session-tasks.ts',
  'src/core/sessions/task-session-claim.ts',
  'src/core/task-manager.ts',
]

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** The text of every `updateSessionRecord(...)` and `updateSessionRecordConditionally(...)` in `source`, to its closing bracket. */
function recordUpdates(source: string): string[] {
  const calls: string[] = []
  const open = /updateSessionRecord(?:Conditionally)?\(/g
  for (let m = open.exec(source); m; m = open.exec(source)) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < source.length && depth > 0) {
      const c = source[i]
      if (c === '(') depth++
      else if (c === ')') depth--
      i++
    }
    calls.push(source.slice(m.index, i))
  }
  return calls
}

/** Does the call name `field` as a key of its patch (`field: x`, or the shorthand `field,` / `field }`)? */
function names(call: string, field: string): boolean {
  return new RegExp(`(?<![\\w.'"\`])${field}\\s*[:,}]`).test(call)
}

function filesNaming(fields: readonly string[]): string[] {
  const hit = new Set<string>()
  for (const file of sourceFiles(SRC)) {
    const calls = recordUpdates(fs.readFileSync(file, 'utf8'))
    if (calls.some((call) => fields.some((f) => names(call, f)))) hit.add(path.relative(ROOT, file).split(path.sep).join('/'))
  }
  return [...hit].sort()
}

describe('what a session is bound to changes through bindSession', () => {
  it('reads a record update the way it is written', () => {
    const calls = recordUpdates('await updateSessionRecord(sid, {\n  lane,\n  title: f(x),\n});\nvoid updateSessionRecordConditionally(a.taskId, { archived: true }, (r) => !!r.lane);')
    expect(calls).toHaveLength(2)
    expect(names(calls[0]!, 'lane')).toBe(true)
    expect(names(calls[0]!, 'taskId')).toBe(false)
    // A field read off an object is no key of the patch.
    expect(names(calls[1]!, 'taskId')).toBe(false)
    expect(names(calls[1]!, 'lane')).toBe(false)
    expect(names('updateSessionRecord(sid, { taskId: task.id, project })', 'project')).toBe(true)
  })

  it('no record update names a lane', () => {
    expect(filesNaming(['lane'])).toEqual([])
  })

  it('only the files known on 2026-12-25 name a task or a project in a record update', () => {
    expect(filesNaming(['taskId', 'project'])).toEqual([...KNOWN_TASK_WRITERS].sort())
  })

  it('raw SQL that writes a session\'s task tells the host that runs it (a deleted or merged task)', () => {
    const raw = sourceFiles(SRC)
      .filter((file) => /UPDATE sessions SET[^;'"`]*\btask_id\b/i.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    // A new raw writer of the task tells the hosts too (host-task-told.ts hostTasksChanged), then joins this list.
    expect(raw).toEqual(['src/core/session-tracker.ts'])
    const tracker = fs.readFileSync(path.join(ROOT, raw[0]!), 'utf8')
    expect(tracker.match(/UPDATE sessions SET[^;'"`]*\btask_id\b/gi)).toHaveLength(1)
    // The function that writes it, read whole: it holds the raw write and tells the hosts.
    const writer = ts.createSourceFile(raw[0]!, tracker, ts.ScriptTarget.Latest, true).statements
      .find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'retaskSessionRows')
    expect(writer?.getText()).toMatch(/UPDATE sessions SET task_id/)
    expect(callsOf(writer!.getText(), 'hostTasksChanged')).toHaveLength(1)
  })

  it('both callers bind through bindSession, and only the binding asks a host to', () => {
    for (const caller of ['core/sessions/side-thread-manager.ts', 'core/sessions/side-thread-promote.ts']) {
      expect(fs.readFileSync(path.join(SRC, caller), 'utf8'), caller).toContain('bindSession(')
    }
    const asking = sourceFiles(SRC)
      .filter((file) => /onJudgingHost\([^)]*'bindSession'/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    expect(asking).toEqual(['src/core/sessions/session-binding.ts'])
  })
})
