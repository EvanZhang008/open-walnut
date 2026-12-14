/**
 * Guard: every write the task store holds as an optimistic edit says what its rows held before it.
 *
 * A held edit's `before` (LocalEdit, web/src/hooks/task-list-merge.ts) is how a server status
 * derived for the row from before the page's write is told apart from a newer one
 * (statusOlderThanEdit). A write of a status input (phase, status, start_date, wait_until) held
 * without it judges every status for its row by the echo rule alone (2026-12-14 review:
 * patchTasksLocal, the move and the group writes recorded none).
 *
 * The class, enumerated from the source: every call of the store's `noteLocalEdits(` wrapper and
 * of the merge module's `noteLocalEdits` (imported as `noteEdits`) outside comments. Each passes
 * the befores argument. A call without it fails, whatever fields it writes today: a patch the
 * caller supplies (patchTasksLocal) can carry any of them.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const WEB_SRC = join(__dirname, '../../web/src')
const STORE = 'hooks/useTasks.ts'
const MERGE = 'hooks/task-list-merge.ts'

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Blank out comments (keeping offsets and newlines) so a call named in prose is no call. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length))
}

/** The top-level arguments of the call whose `(` is at `open`. */
function callArgs(src: string, open: number): string[] {
  const args: string[] = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(' || ch === '{' || ch === '[') depth++
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth--
      if (depth === 0) { args.push(src.slice(start, i).trim()); break }
    } else if (ch === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1 }
  }
  return args.filter((a) => a.length > 0)
}

const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length

describe('every optimistic edit the task store holds records what its rows held before', () => {
  const store = stripComments(readFileSync(join(WEB_SRC, STORE), 'utf8'))

  it('the wrapper hands its befores to the merge module', () => {
    const calls = [...store.matchAll(/\bnoteEdits\(/g)]
    expect(calls.length, 'noteEdits calls in the store').toBe(1)
    const args = callArgs(store, calls[0].index! + 'noteEdits'.length)
    expect(args, 'noteEdits(edits, patches, pending, at, befores)').toHaveLength(5)
    expect(args[4]).toBe('befores')
    // The wrapper takes befores as a required argument, so a caller cannot leave it out.
    expect(store).toMatch(/const noteLocalEdits = \(patches: Record<string, Partial<Task>>, pending: boolean, befores: Record<string, Partial<Task>>\) =>/)
  })

  it('every call of the wrapper passes befores', () => {
    const calls = [...store.matchAll(/\bnoteLocalEdits\(/g)]
    expect(calls.length, 'noteLocalEdits calls').toBeGreaterThanOrEqual(5)
    for (const m of calls) {
      const args = callArgs(store, m.index! + 'noteLocalEdits'.length)
      expect(args, `${STORE}:${lineOf(store, m.index!)} noteLocalEdits(patches, pending, befores)`).toHaveLength(3)
      expect(args[2], `${STORE}:${lineOf(store, m.index!)}`).not.toMatch(/^(undefined|\{\s*\})$/)
    }
  })

  it('no other module holds an edit of its own', () => {
    // An edit made anywhere else (a second wrapper, a direct write to the map) would skip the rule.
    for (const file of sourceFiles(WEB_SRC)) {
      const rel = relative(WEB_SRC, file)
      const src = stripComments(readFileSync(file, 'utf8'))
      if (rel !== STORE && rel !== MERGE) expect(src, rel).not.toMatch(/\bnoteLocalEdits\b|\blocalEdits\.current\.set\(/)
    }
    expect(store).not.toMatch(/\blocalEdits\.current\.set\(/)
    const merge = stripComments(readFileSync(join(WEB_SRC, MERGE), 'utf8'))
    expect([...merge.matchAll(/\bedits\.set\(/g)], 'edits.set in the merge module (noteLocalEdits only)').toHaveLength(1)
  })
})
