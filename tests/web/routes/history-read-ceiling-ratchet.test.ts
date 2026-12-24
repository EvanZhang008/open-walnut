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

/**
 * The deadlines a bound read of sessions.ts may pass instead of its request's ceiling, and why:
 * readAheadWait() is the read ahead of the next older page (READ_AHEAD_MS, counted from its own start).
 * It starts after its request was answered, whose ceiling, long past by then, left its host reads no
 * time for their copies on disk (2026-12-11), and it is never unbounded.
 */
const OWN_DEADLINE = /^readAheadWait\(\)$/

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
    sites.push({ line: i + 1, reads: readerOf(read), ceiled: /^(requestReadWait\(requestAt\)|ceiling(\((\{ copyHeld \})?\))?)$/.test(deps) || OWN_DEADLINE.test(deps), text: args.join(', ') })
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

  it('each deadline of its own is still passed somewhere', () => {
    expect(sites.some((s) => /, readAheadWait\(\)$/.test(s.text))).toBe(true)
  })

  it('every listed longer wait still names a real site', () => {
    for (const reads of Object.keys(LONGER_WAITS)) expect(sites.some((s) => s.reads === reads && !s.ceiled), reads).toBe(true)
  })

  it('the history route\'s full read (and its rest once no copy shows), its delta and a joining older page all pass the ceiling', () => {
    const ceiled = sites.filter((s) => s.ceiled).map((s) => s.reads)
    expect(ceiled.filter((r) => r === 'readHistory')).toHaveLength(3)
    expect(ceiled).toContain('readPage')
    expect(ceiled).toContain('readHistoryReachingAnchor')
  })

  it('the ceiling is counted from the request\'s arrival, under the slow-read line, for a client that joins `loading`', () => {
    expect(POLLED_HOST_READ_MS).toBeLessThan(SLOW_READ_MS)
    const handler = src.slice(src.indexOf("sessionsRouter.get('/:sessionId/history'"))
    const head = handler.slice(0, handler.indexOf('try {'))
    expect(head).toMatch(/const requestAt = Date\.now\(\)/)
    expect(head).toMatch(/const ceiling = \(o: \{ copyHeld\?: boolean \} = \{\}\)[^\n]*req\.query\.loadingOk === '1' \? \{ \.\.\.requestReadWait\(requestAt\), preferCopy: true, \.\.\.\(o\.copyHeld \? copyHeldWait\(requestAt\) : \{\}\) \} : \{\}/)
  })

  it('a full read whose copy this server holds answers that copy by the short ceiling (COPY_HELD_READ_MS)', () => {
    // 2026-12-10/11: 1 in 7 full reads of clouddev's sessions held their request to the 4.5 s ceiling
    // to serve the copy this server had all along (tests/web/routes/sessions-history-copy-held.test.ts).
    expect(src).toMatch(/boundSharedHostRead\(record\?\.host, readKey, readHistory, ceiling\(\{ copyHeld \}\)\)/)
    expect(src).toMatch(/const copyWanted = [^\n]*req\.query\.since === undefined[^\n]*req\.query\.copyOk === '1'/)
    // A copy in memory the host answered, or after a restart one only on disk that its side record vouches for
    // (history-copy-first.ts; sessions-history-restart-first-read.test.ts).
    expect(src).toMatch(/copyHeld = !!first && await first\.copyMayShow\(sessionId, record, record!\.host!, true, coldRead\)/)
    // The copy itself loads beside the host read, which asks at once (never after a load of MBs).
    expect(src).toMatch(/const lookup = copyHeld \? first!\.historyCopyToShow\(/)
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

/** Where the call that opens at `open` (the index of its `(`) closes. */
function closeOf(src: string, open: number): number {
  let depth = 0
  let quote = ''
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') { if (--depth === 0) return i }
  }
  return src.length
}

/**
 * The readers that reach the session's host (or its ancestors' hosts) from the history route. Each
 * call of one sits inside a bound read with the request's ceiling, inside a first-paint preview bounded
 * by what is left (firstPaintWait), or in a named reader such a bound read runs (readHistory, readPage).
 */
const HOST_READERS = ['readProviderSessionHistory', 'readSessionHistoryTailWindow', 'readSessionHistoryBefore', 'readHistoryReachingAnchor', 'readForkPrefix', 'sourceHoldsEarlier', 'fetchReadyView']

describe('every host reader the history route calls is under its ceiling', () => {
  const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const start = src.indexOf("sessionsRouter.get('/:sessionId/history'")
  const end = src.indexOf('\nsessionsRouter.', start + 10)
  const reach = src.indexOf('async function reachDeltaAnchor(')
  const regions: Array<[number, number]> = [[start, end], [reach, closeOf(src, src.indexOf('{', src.indexOf(')', reach)))]]
  /** Spans a call of `name` covers, its arguments included, when its last argument is a ceiling. */
  const boundSpans: Array<[number, number]> = []
  for (const m of src.matchAll(/\b(bound(?:Shared)?HostRead|boundHistoryPreview|readyViewWithin)\(/g)) {
    const open = m.index! + m[0].length - 1
    const close = closeOf(src, open)
    const args = argsOf(src.slice(m.index!, close + 1))
    const last = args[args.length - 1] ?? ''
    // OWN_DEADLINE: work started after the request was answered, bounded by its own deadline from its start.
    if (/^(ceiling\((\{ copyHeld \})?\)|ceiling|requestReadWait\(requestAt\)|firstPaintWait\([^)]*\))$/.test(last) || OWN_DEADLINE.test(last)) boundSpans.push([m.index!, close])
  }
  // A named reader a ceiled bound read runs: its whole body counts as under that bound.
  for (const name of ['readHistory', 'readPage']) {
    const at = src.indexOf(`const ${name} = `, start)
    if (at === -1 || at > end) continue
    const arrow = src.indexOf('=>', at)
    const body = src.slice(arrow + 2).trimStart()
    const bodyAt = src.indexOf(body.slice(0, 20), arrow)
    const opener = src[bodyAt] === '{' || src[bodyAt] === '(' ? bodyAt : src.indexOf('(', bodyAt)
    boundSpans.push([at, closeOf(src, opener)])
  }
  const inside = (i: number, spans: Array<[number, number]>) => spans.some(([a, b]) => i >= a && i <= b)
  const calls: Array<{ line: number; name: string; bounded: boolean }> = []
  for (const name of HOST_READERS) {
    for (const m of src.matchAll(new RegExp(`\\b${name}\\(`, 'g'))) {
      if (!inside(m.index!, regions)) continue
      const line = src.slice(0, m.index!).split('\n').length
      if (/^\s*(\/\/|\*)/.test(src.split('\n')[line - 1])) continue
      calls.push({ line, name, bounded: inside(m.index!, boundSpans) })
    }
  }

  it('finds the route\'s host readers', () => {
    expect(new Set(calls.map((c) => c.name))).toEqual(new Set(['readProviderSessionHistory', 'readSessionHistoryTailWindow', 'readSessionHistoryBefore', 'readHistoryReachingAnchor', 'readForkPrefix', 'sourceHoldsEarlier']))
  })

  it.each(calls.map((c) => [`${FILE}:${c.line} ${c.name}`, c]))('%s', (_key, c) => {
    expect(c.bounded, `${FILE}:${c.line} calls ${c.name} outside a bound read with the request's ceiling (ceiling(), requestReadWait(requestAt)) or a first paint bounded by firstPaintWait(...)`).toBe(true)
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

  it('only the open whose first paint is short of the window asks for a copy at once (copyOk): every other read keeps the whole ceiling', () => {
    // The other callers show their own copy meanwhile and ignore a loading answer's rows: a cut would only bring their fresh rows later.
    const hook = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useSessionHistory.ts'), 'utf8')
    const asks = hook.split('\n').filter((l) => /copyOk:/.test(l) && !/^\s*\/\//.test(l))
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatch(/fetchJoiningLoad\(sessionId, \{ tail: refreshTail\(p1Count\)[^\n]*copyOk: p1Count < HISTORY_TAIL_LIMIT \}/)
    expect(api).toMatch(/if \(opts\?\.copyOk && !opts\.source && opts\.since === undefined\) params\.copyOk = '1'/)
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
