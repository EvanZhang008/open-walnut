/**
 * Every host read of GET /api/sessions/:id/history answers by the request's ceiling
 * (requestReadWait, POLLED_HOST_READ_MS after the request arrived): past it the read answers "still
 * loading" and goes on, and the page keeps what it shows and asks again, joining the read.
 *
 * 2026-12-01: the route's reads were bounded by progress alone, which lets a read that keeps arriving
 * (or a host that answers pings while it works) hold its request for up to a minute. On clouddev, right
 * after its link came back, the Mac woke or restarted, or its daemon restarted, they held requests 5 to
 * 20 s: 15 slow reads in a day, 10 in the hour of 17:42Z, while the same reads took 0.3 s once warm.
 *
 * The reads are enumerated from src/web/routes/sessions.ts: each bound host read there either passes
 * requestReadWait or is listed below with why it may wait longer, so a new one is decided, not missed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { POLLED_HOST_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { SLOW_READ_MS } from '../../../src/core/usage-watch/record.js'

const ROOT = path.resolve(__dirname, '../../..')
const FILE = 'src/web/routes/sessions.ts'

/** Bound host reads of sessions.ts that may wait past the ceiling, by the function they read through, and why. */
const LONGER_WAITS: Record<string, string> = {
  readFindableHistory: 'GET /:id/find, the search a person types into the whole transcript: asked once, never polled',
  getSessionChanges: 'GET /:id/changes, the Changes panel a person opens: its own route',
  getSessionFileChange: 'GET /:id/changes/file, one file\'s diff a person opens',
  getSessionGitRefs: 'GET /:id/git-refs, the compare picker a person opens',
}

interface Site { line: number; reads: string; ceiled: boolean; text: string }

/** A call's arguments, split at its own commas (not those inside brackets or strings). */
function argsOf(call: string): string[] {
  const open = call.indexOf('(')
  const out: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (const ch of call.slice(open + 1)) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue }
    if ('([{'.includes(ch)) depth++
    if (')]}'.includes(ch)) { if (depth === 0) break; depth-- }
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** The reader a bound read runs: a named function, or the first call of its arrow. */
function readerOf(arg: string): string {
  if (/^\w+$/.test(arg)) return arg
  const body = arg.slice(arg.indexOf('=>') + 2)
  return /(?:new\s+\w+\([^)]*\)\s*\.)?(?:await\s+)?\(?(?:await\s+)?(\w+)\(/.exec(body)?.[1] ?? '?'
}

function boundReads(src: string): Site[] {
  const lines = src.split('\n')
  const sites: Site[] = []
  lines.forEach((line, i) => {
    const m = /\bbound(Shared)?HostRead\(/.exec(line)
    if (!m || /^\s*(\*|\/\/)/.test(line) || /\bimport\b|function bound/.test(line)) return
    const text = lines.slice(i, i + 12).join('\n').slice(m.index)
    const args = argsOf(text)
    const read = args[m[1] ? 2 : 1] ?? ''
    const deps = args[m[1] ? 3 : 2] ?? ''
    sites.push({ line: i + 1, reads: readerOf(read), ceiled: /^(requestReadWait\(requestAt\)|ceiling(\(\))?)$/.test(deps), text: args.join(', ') })
  })
  return sites
}

describe('the history route answers by its request ceiling', () => {
  const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const sites = boundReads(src)

  it('finds the bound host reads, the history route\'s own among them', () => {
    expect(sites.map((s) => s.reads)).toEqual(expect.arrayContaining(['readHistoryReachingAnchor', 'readPage', 'readHistory']))
  })

  it.each(sites.map((s) => [`${FILE}:${s.line} ${s.reads}`, s]))('%s', (_key, site) => {
    if (site.ceiled) return
    expect(LONGER_WAITS[site.reads], `${FILE}:${site.line} reads through ${site.reads} with no request ceiling: pass requestReadWait(requestAt) (a page polls or waits on it), or list it in LONGER_WAITS with why it may hold its request longer\n${site.text}`).toBeDefined()
  })

  it('every listed longer wait still names a real site', () => {
    for (const reads of Object.keys(LONGER_WAITS)) expect(sites.some((s) => s.reads === reads && !s.ceiled), reads).toBe(true)
  })

  it('the history route\'s full read, its delta and a joining older page all pass the ceiling', () => {
    const ceiled = sites.filter((s) => s.ceiled).map((s) => s.reads)
    expect(ceiled.filter((r) => r === 'readHistory')).toHaveLength(2)
    expect(ceiled).toContain('readPage')
    expect(ceiled).toContain('readHistoryReachingAnchor')
  })

  it('the ceiling is counted from the request\'s arrival, under the slow-read line, for a client that joins `loading`', () => {
    expect(POLLED_HOST_READ_MS).toBeLessThan(SLOW_READ_MS)
    const handler = src.slice(src.indexOf("sessionsRouter.get('/:sessionId/history'"))
    const head = handler.slice(0, handler.indexOf('try {'))
    expect(head).toMatch(/const requestAt = Date\.now\(\)/)
    expect(head).toMatch(/const ceiling = \(\)[^\n]*req\.query\.loadingOk === '1' \? requestReadWait\(requestAt\) : \{\}/)
  })

  it('the check tells a read that forgets the ceiling from one that passes it', () => {
    const [a, b] = boundReads([
      '  const x = await boundHostRead(record.host, () => readNewThing(sessionId))',
      '  const y = await boundSharedHostRead(record.host, key, readNewThing, requestReadWait(requestAt))',
    ].join('\n'))
    expect(a).toMatchObject({ reads: 'readNewThing', ceiled: false })
    expect(b).toMatchObject({ reads: 'readNewThing', ceiled: true })
  })
})

describe('the page joins a read still arriving', () => {
  const api = fs.readFileSync(path.join(ROOT, 'web/src/api/sessions.ts'), 'utf8')
  const fnOf = (name: string): string => {
    const at = api.indexOf(`export async function ${name}(`)
    const end = api.indexOf('\nexport ', at + 10)
    return api.slice(at, end === -1 ? undefined : end)
  }

  it('an older page asks with loadingOk and asks again on `loading`', () => {
    const fn = fnOf('fetchSessionHistoryBefore')
    expect(fn).toContain("loadingOk: '1'")
    expect(fn).toMatch(/if \(res\.loading\)/)
  })

  it('every history read asks with loadingOk, and a full read joins `loading` for every caller by time', () => {
    expect(api).toMatch(/if \(!opts\?\.source\) params\.loadingOk = '1'/)
    const fn = fnOf('fetchSessionHistory')
    expect(fn).toMatch(/if \(!result\.loading \|\| opts\?\.signal\?\.aborted \|\| Date\.now\(\) - startedAt >= HISTORY_LOADING_JOIN_BUDGET_MS\) return result/)
    expect(api).toMatch(/HISTORY_LOADING_JOIN_BUDGET_MS = 10 \* 60_000/)
    const hook = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useSessionHistory.ts'), 'utf8')
    expect(hook).not.toMatch(/MAX_LOADING_JOINS/)
  })

  it('only the hook opts out of the join, and it joins itself', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(e.name) && /joinLoading:\s*false/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(ROOT, full))
      }
    }
    walk(path.join(ROOT, 'web/src'))
    expect(offenders).toEqual(['web/src/hooks/useSessionHistory.ts'])
  })
})
