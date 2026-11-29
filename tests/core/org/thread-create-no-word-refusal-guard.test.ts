/**
 * Guard: no thread is refused at its creation, or as a merge target, for sharing words with another
 * (2026-11-29: on the user's real threads the copy rule refused 20 and 9 wrongly, and the title rule
 * refused 17 with 2 wrong while missing most real repeats). thread_create's answer lists the node's
 * other open threads instead (threads-held.ts), and the thread check reads new threads soon
 * (thread-audit-buffer.ts).
 *
 * Read from the source: every throw of `same_subject` under src/, by the function that throws it.
 * One stays, and why: `refuseSameSubjectAsk`, a thread_update that hands the user a decision a task
 * around already asks on its own card (one decision, one card); it refuses an ask, never an open or
 * a merge. A new thrower fails here until it is named with its reason.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(ROOT, 'src')

/** The throwers that stay, each with why it is no creation or merge refusal. */
const STAYS: Record<string, string> = {
  'src/core/org/thread-same-subject.ts refuseSameSubjectAsk': 'thread_update handing him a decision a task around already asks on its own card: an ask, never an open or a merge',
}

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(ts|tsx|mjs)$/.test(e.name) ? [p] : []
  })
}
const code = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

/** The name of the function a position is in: the nearest `function name(` before it. */
function enclosing(text: string, at: number): string {
  const all = [...text.slice(0, at).matchAll(/function\s+([A-Za-z_$][\w$]*)\s*[(<]/g)]
  return all.at(-1)?.[1] ?? '?'
}

describe('no thread is refused for sharing words with another', () => {
  it('every thrower of same_subject under src/ is named, and only the ask refusal stays', () => {
    const found: string[] = []
    for (const file of files(SRC)) {
      const text = code(file)
      for (const m of text.matchAll(/new\s+ThreadError\(\s*'same_subject'/g)) found.push(`${path.relative(ROOT, file)} ${enclosing(text, m.index!)}`)
    }
    expect(found.sort()).toEqual(Object.keys(STAYS).sort())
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
