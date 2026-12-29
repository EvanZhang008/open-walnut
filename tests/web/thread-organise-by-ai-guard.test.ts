/**
 * Guard: no control in the web app lets a person merge, split or move a thread (2026-12-24, the user,
 * paraphrased: merging and moving is done by the AI only, and can be undone). The person has one write
 * on where threads and their messages are: Undo (POST /tasks/:id/threads/:thread/undo: an Organize merge
 * is undone there too).
 *
 * The class is found by the write a control calls, never by a control's name. The doors are read from
 * the server's own routes: every route whose handler organises threads (a merge, a split, a move, a
 * named parent), by its last path part, and every body field that does it on a route that also does
 * other things (`merge_into`, `branch_of`). A call of one of them, or one of the fields, anywhere in
 * web/src fails here with its file.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'

const ROOT = path.resolve(__dirname, '../..')
const ROUTES = path.join(ROOT, 'src/web/routes')
const WEB = path.join(ROOT, 'web/src')

/** A handler that organises threads calls one of these. An undo (`undoThreadChange`, `splitBack`) is none of them. */
const ORGANISES = /\b(?:\w*(?:merge|split|move)\w*Thread\w*|\w+ThreadParent)\(/

interface Doors { paths: string[]; fields: string[] }

/** The doors as the routes' sources say them. Pure over the sources. */
function doorsOf(sources: readonly string[]): Doors {
  const paths = new Set<string>()
  const fields = new Set<string>()
  for (const raw of sources) {
    const src = blankComments(raw)
    if (!/threads|organize/.test(src)) continue
    for (const m of src.matchAll(/str\(b, '((?:merge|branch)_\w+)'\)/g)) fields.add(m[1]!)
    const starts = [...src.matchAll(/^\w+Router\.(?:post|patch|put|delete)\('([^']+)'/gm)]
    starts.forEach((m, i) => {
      const body = src.slice(m.index!, starts[i + 1]?.index ?? src.length).split(/\n\}\)\)\n/)[0]!
      const last = m[1]!.split('/').filter((p) => p && !p.startsWith(':')).pop()!
      // The thread's own PATCH and the list's POST do other things too: their fields are the doors.
      if (ORGANISES.test(body) && last !== 'threads') paths.add(last)
    })
  }
  return { paths: [...paths].sort(), fields: [...fields].sort() }
}

/** The text of each write call of `src` (its arguments). */
function writeCalls(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/\b(?:api(?:Post|Patch|Put|Delete)|keepWrite)(?:<[^(]*>)?\(|\bfetch\(/g)) {
    let depth = 1
    let i = m.index! + m[0].length
    const from = i
    while (i < src.length && depth > 0) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; i++ }
    out.push(src.slice(from, i - 1))
  }
  return out
}

/** What `raw` (a web source) calls that organises threads, each named. Pure. */
function organisesIn(raw: string, doors: Doors): string[] {
  // Most files name none of it: only one that does is read with its comments out.
  if (!/\/threads|\/organize\/|thread-parents|['"`]thread_/.test(raw) && !doors.fields.some((f) => raw.includes(f))) return []
  const src = blankComments(raw)
  const found: string[] = []
  // A board's or a host's own `/move` is no thread's: only a file that names the threads' or Organize's routes calls these.
  if (/\/threads|\/organize\/|thread-parents/.test(src)) {
    for (const call of writeCalls(src)) {
      for (const p of doors.paths) {
        if (!new RegExp(`(?:/|\\}|['"\`])${p}(?=['"\`/?])`).test(call)) continue
        // The question an agent joined to another, a Request of its own again: it takes the agent's join back, and
        // no message leaves its thread (core/org/request-apart.ts).
        if (p === 'split' && /\bwithin\b/.test(call) && !/merge_into|request/.test(call)) continue
        found.push(`a write to .../${p}`)
      }
    }
  }
  for (const f of doors.fields) if (new RegExp(`\\b${f}\\b\\s*\\??:|['"]${f}['"]|\\.${f}\\b`).test(src)) found.push(`the field ${f}`)
  // An agent's op called from the page.
  if (/['"`]thread_(?:split|move|parent|merge)['"`]/.test(writeCalls(src).join('\n'))) found.push('an op that organises threads')
  return found
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? filesUnder(p) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : []
  })
}

const doors = doorsOf(fs.readdirSync(ROUTES).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(ROUTES, f), 'utf8')))

describe('only the AI merges, splits and moves threads', () => {
  it('reads the doors from the routes', () => {
    expect(doors.paths).toEqual(expect.arrayContaining(['move', 'split', 'thread-parents']))
    expect(doors.paths).not.toEqual(expect.arrayContaining(['undo']))
    expect(doors.fields).toEqual(expect.arrayContaining(['branch_of', 'merge_into']))
  })

  it('nothing in the web app calls one', () => {
    const found = filesUnder(WEB).flatMap((p) => organisesIn(fs.readFileSync(p, 'utf8'), doors).map((w) => `${path.relative(ROOT, p)}: ${w}`))
    expect(found, 'A person does not merge, split or move threads: the AI does, and the card has its Undo (web/src/components/org/ThreadUndoLine.tsx)').toEqual([])
  })

  it('the Undo is there: the one write on where threads are', () => {
    const src = blankComments(fs.readFileSync(path.join(WEB, 'api/org-threads.ts'), 'utf8'))
    expect(writeCalls(src).some((c) => /\}\/undo`/.test(c))).toBe(true)
    // The Organize panel presses the same one (useThreadOrganizeMerges.ts): no undo of its own.
    expect(writeCalls(blankComments(fs.readFileSync(path.join(WEB, 'api/org-organize.ts'), 'utf8'))).some((c) => c.includes('merges/'))).toBe(false)
  })

  it('finds a new control of each kind', () => {
    const base = 'const base = (t: string) => `/api/v1/tasks/${t}/threads`;\n'
    const caught: Record<string, string> = {
      split: `${base}await apiPost<{ thread: T }>(\`\${base(task)}/\${enc(id)}/split\`, { message });`,
      'split into another': `${base}await apiPost(\`\${base(task)}/\${id}/split\`, { message, within, merge_into: to });`,
      // Kept in the browser until the server took it (web/src/api/kept-writes.ts): a write all the same.
      'a kept split': `${base}await keepWrite<{ thread: T }>({ method: 'POST', path: \`\${base(task)}/\${enc(id)}/split\`, body: { message }, node: task });`,
      move: `${base}await apiPost(\`\${base(task)}/\${id}/move\`, { to });`,
      'a named parent': "await apiPost(`/api/v1/tasks/${task}/thread-parents`, { name, threads });",
      'merge by field': 'void state.update(t.id, { merge_into: other });',
      'group by field': "void leave.patch({ 'branch_of': '' });",
      'the op': "await apiPost('/api/v1/ops/run', { op: 'thread_move', args });",
    }
    for (const [name, src] of Object.entries(caught)) expect(organisesIn(src, doors), name).not.toEqual([])
    const fine: Record<string, string> = {
      undo: `${base}await apiPost(\`\${base(task)}/\${id}/undo\`, { kind, at });`,
      'a question apart': `${base}await apiPost(\`\${base(task)}/\${id}/split\`, { message, within });`,
      'another host': "await apiPost(`/api/v1/tasks/${id}/move`, { host });",
      'a comment': '// it writes branch_of: "x" on the server\n',
    }
    for (const [name, src] of Object.entries(fine)) expect(organisesIn(src, doors), name).toEqual([])
  })
})
