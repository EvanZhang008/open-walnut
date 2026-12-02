import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SLOW_READ_MS } from '../../../src/core/usage-watch/record.js'
import { SUPERVISION_READ_DEADLINE_MS } from '../../../src/core/sessions/session-supervision.js'
import { POLLED_HOST_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { BUDGET_READ_DEADLINE_MS } from '../../../src/core/usage/session-budget.js'

// 2026-11-23: two polled reads waited on a host longer than the usage watch's slow read: the
// git glance's refresh held its request 8 s for a recompute that also arrives as an event, and the
// supervision read went past the page's own 8 s timeout. A wait a read route holds for a host
// stays under SLOW_READ_MS; a later answer reaches the page another way (an event, the next poll).
// The git glance route no longer waits at all (tests/web/routes/sessions-git-status-route.test.ts).
const ROOT = path.resolve(__dirname, '../../..')

describe('read routes answer before the slow-read line', () => {
  it('the supervision wait stays under SLOW_READ_MS', () => {
    expect(SUPERVISION_READ_DEADLINE_MS).toBeLessThan(SLOW_READ_MS)
  })

  it('the supervision read deadline is under the page\'s own timeout for it', () => {
    const api = fs.readFileSync(path.join(ROOT, 'web/src/api/sessions.ts'), 'utf8')
    const line = api.split('\n').find((l) => l.includes('/supervision`') && l.includes('apiGet'))
    const timeout = Number(/timeoutMs:\s*([\d_]+)/.exec(line ?? '')?.[1]?.replace(/_/g, ''))
    expect(timeout).toBeGreaterThan(0)
    expect(SUPERVISION_READ_DEADLINE_MS).toBeLessThan(timeout)
  })

  it('no route passes a literal host wait at or past SLOW_READ_MS', () => {
    const dir = path.join(ROOT, 'src/web/routes')
    const hits: string[] = []
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      fs.readFileSync(path.join(dir, file), 'utf8').split('\n').forEach((text, i) => {
        for (const m of text.matchAll(/waitMs:[^,}]*?\b(\d[\d_]{3,})\b/g)) {
          if (Number(m[1].replace(/_/g, '')) >= SLOW_READ_MS) hits.push(`${file}:${i + 1}: ${text.trim()}`)
        }
      })
    }
    expect(hits).toEqual([])
  })
})

/**
 * 2026-12-01: the budget panel's poll waited a fixed 10 s on clouddev's daemon that did not answer,
 * 12 slow reads in an hour: its wait sat in a core module, where the route scan above does not look.
 * Every read wrapped in a deadline (`deadline(readX(...), ms)`, `withDeadline(getX(...), ms)`) anywhere
 * in src waits under the slow line, or is listed here with why it may wait longer.
 */
const LONG_READ_WAITS: Record<string, string> = {
  'src/web/routes/engines.ts|readEngineSettings': 'opened on demand from Settings, never polled; it answers 504 at its cap, and a cold remote dial alone takes up to 5 s',
}

/** Calls `<deadline fn>(<read call>(...), <ms>)` in a source text, with the ms argument's text. */
function deadlineReads(src: string): Array<{ call: string; ms: string }> {
  const out: Array<{ call: string; ms: string }> = []
  for (const m of src.matchAll(/\b(?:deadline|withDeadline)\(\s*(?:await\s+)?((?:read|get|load|fetch)\w*)\(/g)) {
    // Walk to the end of the inner call, then read the next argument.
    let i = m.index! + m[0].length
    let depth = 1
    while (i < src.length && depth > 0) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; i++ }
    const ms = /^\s*,\s*([\w.]+)/.exec(src.slice(i))?.[1]
    if (ms) out.push({ call: m[1], ms })
  }
  return out
}

/** A ms argument's value: a literal, or a constant of the same file (one level of alias). */
function msValue(src: string, text: string): number | undefined {
  const literal = /^\d[\d_]*$/.test(text) ? Number(text.replace(/_/g, '')) : undefined
  if (literal !== undefined) return literal
  const def = new RegExp(`const ${text}\\s*(?::[^=]+)?=\\s*([\\w_]+)`).exec(src)?.[1]
  if (!def) return undefined
  if (/^\d[\d_]*$/.test(def)) return Number(def.replace(/_/g, ''))
  return def === 'POLLED_HOST_READ_MS' ? POLLED_HOST_READ_MS : undefined
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(full))
    else if (e.name.endsWith('.ts')) out.push(full)
  }
  return out
}

describe('every read wrapped in a deadline waits under the slow line', () => {
  const sites: Array<{ key: string; file: string; call: string; ms: number | undefined; text: string }> = []
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8')
    const rel = path.relative(ROOT, file)
    for (const r of deadlineReads(src)) sites.push({ key: `${rel}|${r.call}`, file: rel, call: r.call, ms: msValue(src, r.ms), text: r.ms })
  }

  it('finds the deadline-wrapped reads, the budget read among them', () => {
    expect(sites.map((s) => s.key)).toContain('src/core/usage/session-budget.ts|readPolledBudget')
  })

  it.each(sites.map((s) => [s.key, s]))('%s', (_key, site) => {
    if (LONG_READ_WAITS[site.key]) return
    expect(site.ms, `${site.key}: its wait ${site.text} must resolve to a number here (a literal or a const of the same file)`).toBeDefined()
    expect(site.ms!, `${site.key} waits ${site.ms} ms: keep it under SLOW_READ_MS (POLLED_HOST_READ_MS for a polled read), or list it in LONG_READ_WAITS with why`).toBeLessThan(SLOW_READ_MS) // wall-clock-ok: site.ms is a deadline constant parsed from source text, nothing is timed
  })

  it('every listed long wait still names a real site', () => {
    for (const key of Object.keys(LONG_READ_WAITS)) expect(sites.some((s) => s.key === key), key).toBe(true)
  })

  it('the polled host reads share one wait, under the slow line and the pages\' own timeouts', () => {
    expect(POLLED_HOST_READ_MS).toBeLessThan(SLOW_READ_MS)
    expect(SUPERVISION_READ_DEADLINE_MS).toBe(POLLED_HOST_READ_MS)
    expect(BUDGET_READ_DEADLINE_MS).toBe(POLLED_HOST_READ_MS)
    const usage = fs.readFileSync(path.join(ROOT, 'web/src/api/session-usage.ts'), 'utf8')
    const line = usage.split('\n').find((l) => l.includes('/api/usage/sessions/') && l.includes('apiGet'))
    const timeout = Number(/timeoutMs:\s*([\d_]+)/.exec(line ?? '')?.[1]?.replace(/_/g, ''))
    expect(timeout).toBeGreaterThan(BUDGET_READ_DEADLINE_MS)
  })

  // 2026-12-02: the budget poll waited its whole POLLED_HOST_READ_MS on the dial `link().connect()`
  // ran while clouddev was away, about a hundred times (the route's p95 4.8 s). A polled host read
  // asks the pool first: one not connected now answers at once (tests/core/usage/session-budget-poll-no-dial.test.ts).
  it('every module that waits a polled host read asks the pool first, never waits on a dial', () => {
    const users: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (e.name.endsWith('.ts') && !full.endsWith('polled-read-wait.ts') && /\b(POLLED_HOST_READ_MS|requestReadWait)\b/.test(fs.readFileSync(full, 'utf8'))) users.push(full)
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(users.map((f) => path.relative(ROOT, f)).sort()).toEqual(expect.arrayContaining(['src/core/usage/session-budget.ts', 'src/core/sessions/session-supervision.ts']))
    for (const file of users) {
      const src = fs.readFileSync(file, 'utf8')
      expect(/\bbound(Shared)?HostRead\(|\bgetConnectedDaemonConnection\(/.test(src), `${path.relative(ROOT, file)} waits a polled host read: run it through boundHostRead (answers at once while the host dials or is down) or read only a connection the pool holds (getConnectedDaemonConnection)`).toBe(true)
    }
  })
})
