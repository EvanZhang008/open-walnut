/**
 * Guard: no thread is refused at its creation, or as a merge target, for sharing words with another
 * (2026-11-29: on the user's real threads the copy rule refused 20 and 9 wrongly, and the title rule
 * refused 17 with 2 wrong while missing most real repeats). thread_create's answer lists the node's
 * other open threads instead (threads-held.ts).
 *
 * Read from the source: every literal 'same_subject' in quotes under src/ (comments left out), by the
 * function or type it is in, so a refusal built another way (a code in a variable, a helper, a
 * route's own answer) is caught too. None is left (2026-12-26).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(ROOT, 'src')

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(ts|tsx|mjs)$/.test(e.name) ? [p] : []
  })
}
const code = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

/** The name of the function or type a position is in: the nearest `function name(`, `type name =` or `interface name` before it. */
function enclosing(text: string, at: number): string {
  const all = [...text.slice(0, at).matchAll(/(?:function\s+([A-Za-z_$][\w$]*)\s*[(<]|\btype\s+([A-Za-z_$][\w$]*)\s*[=<]|\binterface\s+([A-Za-z_$][\w$]*))/g)]
  const m = all.at(-1)
  return m?.[1] ?? m?.[2] ?? m?.[3] ?? '?'
}

describe('no thread is refused for sharing words with another', () => {
  it('no literal same_subject is left under src/', () => {
    const found = new Set<string>()
    for (const file of files(SRC)) {
      const text = code(file)
      for (const m of text.matchAll(/(['"`])same_subject\1/g)) found.add(`${path.relative(ROOT, file)} ${enclosing(text, m.index!)}`)
    }
    expect([...found]).toEqual([])
  })

  it('the scan sees a refusal written another way', () => {
    const sample = "export function openIt(x: string) {\n  const code = \"same_subject\"\n  throw new ThreadError(code, 409, x)\n}"
    const m = /(['"`])same_subject\1/.exec(sample)
    expect(m && enclosing(sample, m.index)).toBe('openIt')
  })

  it('the open and merge doors read no title words', () => {
    const store = code(path.join(SRC, 'core/org/threads-store.ts'))
    const body = (name: string): string => {
      const at = store.indexOf(`export async function ${name}(`)
      expect(at, name).toBeGreaterThanOrEqual(0)
      const next = store.indexOf('\nexport ', at + 10)
      return store.slice(at, next < 0 ? undefined : next)
    }
    for (const door of ['openNodeThread', 'openNodeThreadChecks', 'mergeThread']) {
      expect(body(door), door).not.toMatch(/thread-same-subject|strongMatch|sameSubjectCandidates|refuseSameSubjectThread/)
    }
    const subject = code(path.join(SRC, 'core/org/thread-same-subject.ts'))
    expect(subject).not.toMatch(/export async function refuseSameSubjectThread|export function copyRefusal|export function sameSubjectRefusal/)
  })
})
