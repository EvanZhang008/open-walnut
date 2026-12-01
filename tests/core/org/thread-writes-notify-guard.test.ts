/**
 * Every write of Walnut's own to a node's threads (threads-store.ts writeThreadsFor) says which
 * thread changed, so the pages hear it (org-threads:changed) and draw it at once. 2026-12-01: the
 * turn end cleared a thread's `forNow` mark (thread-for-now.ts writeMarks) without saying so, and
 * Threads only kept the card in Pending triage until something else made the page read again.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(process.cwd(), 'src')

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}

/** The body of each writeThreadsFor( ... ) call: from the call to its matching close paren. */
function calls(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/writeThreadsFor\(/g)) {
    if (src.slice(Math.max(0, m.index! - 30), m.index).includes('function ')) continue
    let depth = 0
    for (let i = m.index! + 'writeThreadsFor'.length; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) { out.push(src.slice(m.index!, i + 1)); break }
    }
  }
  return out
}

describe('a write of Walnut\'s own to the threads tells the pages', () => {
  it('every writeThreadsFor call hands back `changed`', () => {
    const silent: string[] = []
    for (const file of walk(ROOT)) {
      const src = fs.readFileSync(file, 'utf8')
      for (const c of calls(src)) {
        if (/\bchanged\s*[:,}]/.test(c)) continue
        // A write handed to a named function of the file: that function's signature or body names it.
        const fn = c.match(/=>\s*(\w+)\(/)?.[1]
        const at = fn ? src.indexOf(`function ${fn}(`) : -1
        if (at >= 0 && /\bchanged\s*[:,}]/.test(src.slice(at, at + 1500))) continue
        silent.push(`${path.relative(process.cwd(), file)}: ${c.slice(0, 80)}`)
      }
    }
    expect(silent, 'return { ..., changed: { kind, threadId } } from the write, so org-threads:changed fires').toEqual([])
  })
})
