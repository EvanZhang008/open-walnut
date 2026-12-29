/**
 * Guard (review round 2, F1): every reader of a thread's reply clock takes the handed work, the one
 * fact "a task this question was handed to is at work" (src/core/org/thread-at-work.ts handedWorkOf).
 * Read from the source:
 *  - every call of threadOverdue, the clock itself, is listed with how it gets the handed work: a
 *    lookup it builds from the tasks it holds, passed as the call's fourth argument, or the
 *    registered reader threadOverdue falls back to (handedWorkNow);
 *  - every file that does its own sums with the reply clock's interval (REPLY_DUE_MS) is listed;
 *  - the registered reader lives in a module with no imports, which the clock reads directly;
 *  - the registered reader is handed in only by the server's feed (started by every server at boot)
 *    and the web's (mounted by the task store's provider).
 * A new reader fails here until it is listed and takes the handed work.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const code = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')
function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? files(rel) : /\.tsx?$/.test(e.name) ? [rel] : []
  })
}
const ALL = [...files('src'), ...files('web/src')]
function fnAt(src: string, at: number): string {
  const all = [...src.slice(0, at).matchAll(/\n(?:export )?(?:async )?function (\w+)[(<]/g)]
  return all.length ? all[all.length - 1][1] : '<top>'
}
/** The arguments of the call whose `(` is at `open`, split at its top level. */
function args(src: string, open: number): string[] {
  const out: string[] = []
  let d = 0, cur = ''
  for (let i = open + 1; i < src.length; i++) {
    const c = src[i]
    if ('([{'.includes(c)) d++
    if (')]}'.includes(c)) { if (d === 0) { out.push(cur.trim()); return out.filter(Boolean) } d-- }
    if (c === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  return out
}

/** Every call of the clock, and how it gets the handed work: `passes` (its own lookup) or `registered`. */
const READERS: Record<string, 'passes' | 'registered'> = {
  'src/core/org/thread-view.ts overdueParts': 'passes',
  'src/core/org/thread-view.ts overdueShown': 'registered',
  'src/core/sessions/status-thread-pick.ts needName': 'registered',
}

describe('every reader of the reply clock takes the handed work', () => {
  it('every call of threadOverdue is listed, and each that has the tasks passes its lookup', () => {
    const found = new Map<string, string[]>()
    for (const f of ALL) {
      const src = code(f)
      // The record's clock and the told one (toldOverdue) are one clock: both take the handed work.
      for (const m of src.matchAll(/\b(?:threadOverdue|toldOverdue)\(/g)) {
        if (/function (?:threadOverdue|toldOverdue)\($/.test(src.slice(Math.max(0, m.index! - 30), m.index! + m[0].length))) continue
        const key = `${f} ${fnAt(src, m.index!)}`
        found.set(key, args(src, m.index! + m[0].length - 1))
      }
    }
    expect([...found.keys()].sort()).toEqual(Object.keys(READERS).sort())
    for (const [key, a] of found) {
      if (READERS[key] === 'passes') expect(a.length, key).toBe(4)
      // A reader on the registered one never hands in a lookup of its own that could be none.
      else expect(a.length, key).toBeLessThan(4)
    }
  })

  it('the clock falls back to the registered reader, built by the one rule', () => {
    expect(code('src/core/org/thread-view.ts')).toMatch(/export function threadOverdue\(.*work: HandedWorkOf \| undefined = handedWorkNow\(\)\): ThreadOverdue \| null \{/)
    // The card passes the lookup of the tasks it holds; the reminder the lookup of its whole list.
    expect(code('web/src/components/org/OrgThreads.tsx')).toMatch(/overdueWords\(t, tasks, name, now\)/)
    expect(code('web/src/components/org/card-clock.tsx')).toMatch(/handedWorkOf\(tasks\)/)
    expect(code('src/core/org/thread-recheck.ts')).toMatch(/handedWorkOf\(tasks\)/)
    for (const m of code('src/core/org/thread-recheck.ts').matchAll(/\bhandedClock\(([^)]*)\)/g)) expect(m[1]).toBe('m, handed')
  })

  // thread-view.ts is bundled by the web: reading the reader through thread-at-work.ts pulled org-tree.ts and,
  // through it, the server's switches in, whose reader then stood in for the web's (a web test caught it).
  it('the clock reads the registered reader from a leaf module, never through thread-at-work.ts', () => {
    expect(code('src/core/org/handed-work-read.ts')).not.toMatch(/^\s*import\b/m)
    expect(code('src/core/org/thread-view.ts')).toMatch(/import \{ handedWorkNow, type HandedWorkOf \} from '\.\/handed-work-read\.js'/)
    expect(code('src/core/org/thread-view.ts')).not.toMatch(/from '\.\/(thread-at-work|org-tree)\.js'/)
  })

  it('only the server\'s feed and the web\'s hand in the registered reader, each from its live tasks', () => {
    const setters = ALL.filter((f) => /\bsetHandedWorkRead\(/.test(code(f).replace(/export function setHandedWorkRead\(/, '')))
    expect(setters.sort()).toEqual(['src/core/org/handed-work-feed.ts', 'web/src/components/org/handed-work-feed.ts'])
    for (const f of setters) expect(code(f), f).toMatch(/handedWorkOf\(/)
    // Read raw: the server file holds globs a comment strip would take for comments.
    expect(fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')).toMatch(/handedWorkHandle = \(await import\('\.\.\/core\/org\/handed-work-feed\.js'\)\)\.startHandedWorkFeed\(\)/)
    expect(code('web/src/contexts/TasksContext.tsx')).toMatch(/useHandedWorkFeed\(rows\)/)
  })

  it('every file that sums with the reply clock\'s interval is listed', () => {
    const uses = ALL.filter((f) => /\bREPLY_DUE_MS\b/.test(code(f)))
    // thread-view.ts defines and runs it; the reminder reads its result only.
    // thread-recheck.ts: the reminder's own sum, from the same start for each message (handedClock).
    expect(uses.sort()).toEqual(['src/core/org/thread-recheck.ts', 'src/core/org/thread-view.ts'])
  })
})
