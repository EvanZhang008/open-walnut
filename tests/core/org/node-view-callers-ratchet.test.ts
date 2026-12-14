/**
 * Every reader of a node's Threads reads the one shared view (src/core/org/node-view.ts
 * nodeThreadsView), never a computation of its own (2026-12-14: the Threads route, the thread-states
 * route, the status passes, the threads above and the hand-off rows each computed the view again on
 * every read, about 100 ms a read of a busy node, and the few memos there were kept by the task
 * store's list, which every task write replaces).
 *
 * The uncached computation (node-view-compute.ts computeNodeView, nodeView, withTaskAsks) is called
 * only from the short list below, each with why. A new caller in src fails here: read the shared
 * view instead, or add it to the list with the reason its list is no node's stored threads.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')

/** Where the uncached computation is defined, and the store's re-export of it. */
const DEFINED = new Set(['core/org/node-view-compute.ts', 'core/org/threads-store.ts'])

/** The reviewed callers, by file and name, with why each may compute. */
const ALLOWED: Record<string, Record<string, string>> = {
  'core/org/node-view.ts': { computeNodeView: 'the shared view itself: computes a miss, keeps it by its inputs' },
  'web/routes/org-threads-v1.ts': { nodeView: 'a task that keeps no Threads: only the threads opened for its questions, a list that is no node\'s stored threads' },
}

const NAMES = ['computeNodeView', 'nodeView', 'withTaskAsks'] as const

/** The code of a file with its comments and string contents blanked, so a mention in prose is no call. */
function codeOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (m) => m.replace(/[^\n]/g, ' '))
}

function uses(): Array<{ file: string; name: string; line: number }> {
  const out: Array<{ file: string; name: string; line: number }> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.tsx?$/.test(e.name) || /\.d\.ts$/.test(e.name)) continue
      const file = path.relative(SRC, p)
      if (DEFINED.has(file)) continue
      const raw = fs.readFileSync(p, 'utf8')
      if (!NAMES.some((n) => raw.includes(n))) continue
      const lines = codeOf(raw).split('\n')
      lines.forEach((l, i) => {
        for (const name of NAMES) if (new RegExp(`\\b${name}\\b`).test(l)) out.push({ file, name, line: i + 1 })
      })
    }
  }
  walk(SRC)
  return out
}

describe('the uncached Threads view is called only from the reviewed list', () => {
  it('no file in src names computeNodeView, nodeView or withTaskAsks unless listed', () => {
    const extra = uses().filter((u) => !ALLOWED[u.file]?.[u.name]).map((u) => `${u.file}:${u.line} ${u.name}`)
    expect(extra, 'read the shared view (core/org/node-view.ts nodeThreadsView) instead').toEqual([])
  })

  it('each listed caller still calls it (a stale entry is removed, so the list stays short)', () => {
    const seen = new Set(uses().map((u) => `${u.file} ${u.name}`))
    const listed = Object.entries(ALLOWED).flatMap(([file, names]) => Object.keys(names).map((n) => `${file} ${n}`))
    expect(listed.filter((k) => !seen.has(k))).toEqual([])
  })
})
