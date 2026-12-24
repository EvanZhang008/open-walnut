/**
 * Late is a fact its caller states, never one the model infers (src/core/org/thread-late.ts; the
 * second review of the companion's direct sends, N1: a host clock ahead of the leader's made his live
 * answer to a decision read as late, and the card stayed on Needs you). Only a filing made after the
 * fact says `filedLate`: the leader's filing of a send that reached its session without it
 * (org/delivered-send-filing.ts, at the drain of the companion's journal and of a host's). Every live
 * filer (the send path, a card reply, an import) never names it, so it is filed as on main.
 *
 * Every file whose code names `filedLate` is listed below with how often, and what it does with it:
 * a new filer that states it (of fileMessage, or the store's fileThreadMessage under it) fails here
 * until it is reviewed and added.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}
/** A file's code: its comment lines (starting `*`, `//` or `/*`) dropped. */
const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n')

/** The reviewed list: each file naming `filedLate`, how often, and the shape that use must keep. */
const NAMED: Record<string, { n: number; does: string; re: RegExp }> = {
  // The one filer that states it: a send its session already has, filed at the drain.
  'src/core/org/delivered-send-filing.ts': { n: 1, does: 'states it', re: /prepareThreadCapture\(\{[\s\S]*?\(decides \? \{\} : \{ filedLate: nodeTurnEnd \? \{ nodeTurnEnd \} : \{\} \}\),[\s\S]*?\}\)/ },
  // Passes its caller's word on, to the node's own filing and to the two filed elsewhere (moved, popped up).
  'src/core/org/thread-capture.ts': { n: 8, does: 'passes its input on', re: /\.\.\.\(input\.filedLate \? \{ filedLate: input\.filedLate \} : \{\}\)/ },
  'src/core/org/thread-follow.ts': { n: 3, does: 'passes its input on, a file-only filing only', re: /\.\.\.\(input\.fileOnly && input\.filedLate \? \{ filedLate: \{\} \} : \{\}\)/ },
  // Keeps it on a hop to the node a thread moved to (without the session's turn end: another node's).
  'src/core/org/threads-store.ts': { n: 3, does: 'keeps it on a move hop', re: /\.\.\.\(filedLate \? \{ filedLate: \{\} \} : \{\}\)/ },
  // Reads it: only a filing that says so is judged late; and a Follow up filed so is not live (no receipt on its card: reads-nothing.ts sentLive),
  // nor does its box read what it showed (threads_box_input: boxSeen), nor his choice the decision's box (threads_choice_reads_box: choiceSeen).
  'src/core/org/threads-model.ts': { n: 6, does: 'reads it', re: /const late = \(t: OrgThread\): boolean => !!input\.filedLate && isLateFor\([\s\S]*?input\.via === 'follow-up' && \(input\.notLive \|\| input\.filedLate\)/ },
}

describe('only a filing after the fact is judged late', () => {
  it('every file naming filedLate is on the reviewed list, with its count', () => {
    const found: Record<string, number> = {}
    for (const file of sources(path.join(ROOT, 'src'))) {
      const n = [...code(fs.readFileSync(file, 'utf8')).matchAll(/\bfiledLate\b/g)].length
      if (n) found[path.relative(ROOT, file)] = n
    }
    expect(found, 'a new filer states late (or passes it on): review it, then list it here').toEqual(Object.fromEntries(Object.entries(NAMED).map(([f, v]) => [f, v.n])))
  })

  it('each listed file uses it the way its entry says', () => {
    for (const [file, how] of Object.entries(NAMED)) expect(code(fs.readFileSync(path.join(ROOT, file), 'utf8')), `${file} ${how.does}`).toMatch(how.re)
  })

  it('the late rule compares no answer time (a transcript row, a remote host\'s clock)', () => {
    const late = code(fs.readFileSync(path.join(ROOT, 'src/core/org/thread-late.ts'), 'utf8'))
    const fn = late.slice(late.indexOf('export function isLateFor('), late.indexOf('export function placedByTime('))
    expect(fn).not.toMatch(/answer/)
  })
})
