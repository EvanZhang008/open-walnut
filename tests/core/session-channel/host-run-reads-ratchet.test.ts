/**
 * Ratchet for the class of 2026-12-08 (a phone reply showed for a second and vanished, the sent
 * message read Queued): a READ of a session its host runs and judges, asked of the cloud companion
 * while the Mac is away. Every GET route under /api/v1/sessions/:id/... that the companion serves is
 * in READS, saying how it answers such a session then:
 *
 *   listener   from the host's own word, over its listener link (companion-host-ops.ts): its rows,
 *              its `live` state, or a read call on LISTENER_CALLS (listener-wire.ts)
 *   bridge     a read over the host's bridge that its daemon lets the session's Walnut make
 *              (daemon-cloud-bridge.ts bridgeReadsSession), else the copy with a mark that says so
 *   copy       from a copy the Mac pushed, at once
 *   companion  from what the companion holds itself
 *   leader     relayed to the Mac only: answered 503 while it is away (not answered by the host yet;
 *              `why` says what it reads)
 *   test-only  absent on a real install
 *
 * Enumerated from the source: a new GET route on a /api/v1 router that is not listed fails, a listed
 * route that is gone fails, and each row's `proof` must still be in the route's handler (or its file,
 * or the part of the handler its `window` names). The finder reads a path in single or double quotes
 * or a template literal, and a GET of one session (`/sessions/:<param>...`) it cannot classify (a
 * router it finds mounted nowhere, a param other than `:id` on /api/v1, a path built with `${}`)
 * fails it rather than being skipped.
 *
 * Not covered: a route registered through `router.route(...)` or by a helper function that takes the
 * router, and a router mounted by a name other than its own (a re-export under another name).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const ROUTES_DIR = 'src/web/routes'

type Kind = 'listener' | 'bridge' | 'copy' | 'companion' | 'leader' | 'test-only'
/** proofIn: the route's handler (default), its whole file, or another file of ROUTES_DIR that holds its named handler. */
interface Row { file: string; kind: Kind; why: string; proof: RegExp[]; proofIn?: 'handler' | 'file' | `${string}.ts`; window?: { after: RegExp; until: RegExp } }

// A read the host can answer as well as the Mac goes through hostRunRead (web/routes/host-run-read.ts):
// the Mac is asked only while it answers, and for a short deadline, and the host answers when it is
// away, slow or late. The queue's whole answer only the Mac holds: the host answers it only while
// the Mac is away (hostOperated).
const LISTENER = /\bhostRunRead\(/
const LISTENER_AWAY = /\bhostOperated\(/

/** The arguments of every relay call in `src`, a call written over several lines included. */
function relayCalls(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(new RegExp(RELAY.source, 'g'))) {
    let depth = 1
    let i = m.index + m[0].length
    const from = i
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    out.push(src.slice(from, i - 1))
  }
  return out
}
const RELAY = /\b(?:relayControlAction|driveControlRelay|callPrimaryControl|tryControlRelay)\(/

const READS: Record<string, Row> = {
  '/sessions/:id': { file: 'session-lifecycle-v1.ts', kind: 'listener', why: 'the host\'s row and the prompts of its live state (listenedDetail)', proof: [LISTENER, /\blistenedDetail\(/] },
  '/sessions/:id/stream': { file: 'session-stream-v1.ts', kind: 'listener', why: 'the host\'s facts and flow on its link (reading is no authority)', proof: [/\bstreamedByListener\(/] },
  // The proof is the companion's own: after its bridge read and before the copy is read, a missed
  // read sets freshMissed (the Mac's path in the same handler sets it too, before the bridge read).
  '/sessions/:id/transcript': { file: 'api-v1.ts', kind: 'bridge', why: 'the newest page as the host builds it (lifecycle readTranscriptPage, a listener read), else read-history over the host\'s bridge; a live read asked of a host that did not come serves the synced copy marked `degraded` (freshMissed), as the Mac\'s own path marks it', proof: [/\bfreshMissed = /], window: { after: /\bbuildTranscriptViaBridge\(/, until: /\breadSessionTranscript\(/ } },
  '/sessions/:id/queue': { file: 'session-extras-v1.ts', kind: 'listener', why: 'the rows the host keeps parked (lifecycle readParkedRows, a read call on the listener link)', proof: [LISTENER_AWAY, /\bqueueViaHost\(/] },
  '/sessions/:id/controls': { file: 'session-extras-v1.ts', kind: 'listener', why: 'the mode on the host\'s row, changed through the host (POST); an ACP session\'s controls answer 409 (no listener call changes them)', proof: [LISTENER, /\bcontrolsViaHost\(/] },
  '/sessions/:id/model-options': { file: 'session-control-v1.ts', kind: 'copy', why: 'the picker from the model copy the Mac last pushed (model-options-copy.ts), at once', proof: [/\bgetModelCopy\(\)/] },
  '/sessions/:id/messages/:messageId': { file: 'session-stream-v1.ts', kind: 'companion', why: 'a send the companion took: its own send ledger (send-queue.ts sendStatus)', proof: [/\bsendStatus\(/], proofIn: 'session-send-v1.ts' },
  '/sessions/:id/saved': { file: 'session-saved-v1.ts', kind: 'leader', why: 'the Walnut\'s saved messages, a store the Mac keeps, not the session\'s host', proof: [RELAY], proofIn: 'file' },
  '/sessions/:id/chat-earlier': { file: 'api-v1.ts', kind: 'leader', why: 'a chat lane\'s earlier part, which only the Mac assembles: a replica answers it empty', proof: [/\bchatEarlierThanSession\(/] },
  '/sessions/:id/settings': { file: 'session-extras-v1.ts', kind: 'leader', why: 'requested vs applied settings, built from the Mac\'s record', proof: [RELAY] },
  '/sessions/:id/cost': { file: 'session-extras-v1.ts', kind: 'leader', why: 'the cost and budget, kept by the Mac', proof: [RELAY] },
  '/sessions/:id/side-questions': { file: 'session-extras-v1.ts', kind: 'leader', why: 'the side questions the Mac keeps', proof: [RELAY] },
  '/sessions/:id/workflow': { file: 'session-extras-v1.ts', kind: 'leader', why: 'a workflow\'s progress, rebuilt by the Mac', proof: [RELAY] },
  '/sessions/:id/plan': { file: 'session-extras-v1.ts', kind: 'leader', why: 'a plan session\'s plan, read by the Mac', proof: [RELAY] },
  '/sessions/:id/subagent/:agentId/history': { file: 'session-extras-v1.ts', kind: 'leader', why: 'a subagent lane\'s rich history, built by the Mac', proof: [RELAY] },
  '/sessions/:id/history': { file: 'session-lifecycle-v1.ts', kind: 'leader', why: 'the rich history (tool detail, lanes), built by the Mac; the phone\'s chat reads the transcript', proof: [RELAY] },
  '/sessions/:id/changes': { file: 'session-lifecycle-v1.ts', kind: 'leader', why: 'the files the session changed, read by the Mac', proof: [RELAY] },
  '/sessions/:id/changes/file': { file: 'session-lifecycle-v1.ts', kind: 'leader', why: 'one changed file, read by the Mac', proof: [RELAY] },
  '/sessions/:id/changes/refs': { file: 'session-lifecycle-v1.ts', kind: 'leader', why: 'the branches and commits of its repo, read by the Mac', proof: [RELAY] },
  '/sessions/:id/thread-ai-calls': { file: 'session-lifecycle-v1.ts', kind: 'test-only', why: 'exists only while the thread AI stub is set', proof: [/THREAD_AI_STUB_ENV/] },
}

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir)
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return walk(rel)
    return /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [rel] : []
  })
}

/** Code without comments, so a comment naming a call is no proof. */
function code(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
/** Where a router is mounted: under /api/v1 (by name, or by its module's export), under another path, or nowhere the scan sees. */
function mountOf(router: string): 'v1' | 'other' | 'unknown' {
  const at = (prefix: string) => new RegExp(`app\\.use\\(\\s*'${prefix}',\\s*(?:${router}|\\(await import\\([^)]*\\)\\)\\.${router})\\s*\\)`)
  if (at('/api/v1').test(server)) return 'v1'
  return at('/[^\']*').test(server) ? 'other' : 'unknown'
}

/** A GET of a session path, its path in single or double quotes or a template literal. */
const ROUTE = /\b(\w+)\.get\(\s*(['"`])(\/sessions\/[^'"`]*)\2/g
/** The next registration on a router: where a handler's code ends (a `req.get(...)` inside one is not). */
const NEXT_ROUTE = /\b\w+Router\.(?:get|post|put|patch|delete|use)\(/g

interface Found { file: string; handler: string; text: string }
/** The session read routes of one file's code, and the GETs of one session it cannot classify. */
function scanRoutes(text: string, file: string): { found: Map<string, Found>; unclassified: string[] } {
  const found = new Map<string, Found>()
  const unclassified: string[] = []
  for (const m of text.matchAll(ROUTE)) {
    const [, router, , route] = m as unknown as [string, string, string, string]
    // A list route (/sessions/recent, /sessions/list-dirs ...) is of no one session.
    if (!route.startsWith('/sessions/:') && !route.includes('${')) continue
    const mount = mountOf(router)
    if (mount === 'other') continue
    if (mount === 'unknown' || route.includes('${') || !/^\/sessions\/:id(?:\/|$)/.test(route)) {
      unclassified.push(`${file}: ${router}.get(${route})${mount === 'unknown' ? ' on a router mounted nowhere the scan sees' : ''}`)
      continue
    }
    const from = m.index ?? 0
    NEXT_ROUTE.lastIndex = from + m[0].length
    const next = NEXT_ROUTE.exec(text)
    found.set(route, { file: path.basename(file), handler: text.slice(from, next ? next.index : text.length), text })
  }
  return { found, unclassified }
}

const found = new Map<string, Found>()
const unclassified: string[] = []
for (const file of walk(ROUTES_DIR)) {
  const r = scanRoutes(code(file), file)
  for (const [k, v] of r.found) found.set(k, v)
  unclassified.push(...r.unclassified)
}

/** The part of `text` from `w.after` to the next `w.until` after it ('' when `after` is not there). */
function windowOf(text: string, w: { after: RegExp; until: RegExp }): string {
  const at = text.search(w.after)
  if (at < 0) return ''
  const rest = text.slice(at)
  const end = rest.slice(1).search(w.until)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

describe('every companion read of a host-run session says how it answers while the Mac is away', () => {
  it('finds the session read routes (the scan itself works)', () => {
    expect(found.size).toBeGreaterThanOrEqual(15)
    expect(found.get('/sessions/:id/transcript')?.file).toBe('api-v1.ts')
  })

  it('the finder reads double-quoted and template-literal paths, and refuses what it cannot classify', () => {
    const r = scanRoutes([
      'sessionExtrasV1Router.get("/sessions/:id/fixture-double", h)',
      'sessionExtrasV1Router.get(`/sessions/:id/fixture-template`, h)',
      'sessionExtrasV1Router.get(`/sessions/:id/${part}`, h)',
      'sessionExtrasV1Router.get(\'/sessions/:sessionId/fixture-param\', h)',
      'fixtureUnmountedRouter.get(\'/sessions/:id/fixture-nowhere\', h)',
      'sessionExtrasV1Router.get(\'/sessions/fixture-list\', h)',
      'usageRouter.get(\'/sessions/:sid\', h)',
    ].join('\n'), 'fixture.ts')
    expect([...r.found.keys()].sort()).toEqual(['/sessions/:id/fixture-double', '/sessions/:id/fixture-template'])
    expect(r.unclassified).toHaveLength(3)
    expect(r.unclassified.join('\n')).toMatch(/\$\{part\}/)
    expect(r.unclassified.join('\n')).toMatch(/:sessionId/)
    expect(r.unclassified.join('\n')).toMatch(/fixtureUnmountedRouter/)
  })

  it('no GET of one session is left unclassified', () => {
    expect(unclassified, 'a GET of one session the scan cannot place: mount its router as server.ts mounts the others, or name its param :id').toEqual([])
  })

  it('every GET /api/v1/sessions/:id/... route is listed, and every listed route still exists', () => {
    expect([...found.keys()].filter((r) => !READS[r]).sort(), 'a new session read route: add it to READS with how a host-run session answers it while the Mac is away').toEqual([])
    expect(Object.keys(READS).filter((r) => !found.has(r)).sort(), 'listed but gone: remove it from READS').toEqual([])
  })

  it('each route is in the file it names, and its proof is still in its code', () => {
    for (const [route, row] of Object.entries(READS)) {
      const got = found.get(route)!
      expect(got.file, route).toBe(row.file)
      const whole = row.proofIn === 'file' ? got.text : row.proofIn && row.proofIn !== 'handler' ? code(path.join(ROUTES_DIR, row.proofIn)) : got.handler
      const where = row.window ? windowOf(whole, row.window) : whole
      if (row.window) expect(where, `${route}: ${row.window.after} not found`).not.toBe('')
      for (const re of row.proof) expect(re.test(where), `${route} (${row.kind}): ${row.why}; missing ${re}`).toBe(true)
    }
  })

  // The class of 2026-12-10: the Mac heard and connected but not answering (a deploy restart), and a
  // read of a host-run session waited the relay's whole deadline, 10 to 30 s each.
  it('no read the host answers waits a relay\'s whole deadline for a Mac that is heard but slow', () => {
    for (const [route, row] of Object.entries(READS)) {
      if (row.kind !== 'listener' || route.endsWith('/stream')) continue
      const h = found.get(route)!.handler
      if (row.proof.includes(LISTENER_AWAY)) {
        // Only the Mac's answer is whole: a slow Mac is not asked at all, one that answers is asked
        // with a deadline of the route's own, never the relay's default.
        expect(h, `${route}: asks whether the Mac is slow before it relays`).toMatch(/\bmacSlow\(/)
        const calls = relayCalls(h)
        expect(calls.length, `${route}: relays to the Mac`).toBeGreaterThan(0)
        for (const args of calls) {
          const deadline = args.match(/\b[A-Z_]+_TIMEOUT_MS\b/)?.[0]
          expect(deadline, `${route}: a relay with the default 30 s deadline: (${args})`).toBeDefined()
          expect(deadline, `${route}: the relay's own 30 s by name`).not.toBe('CONTROL_RELAY_TIMEOUT_MS')
        }
        continue
      }
      const at = h.search(LISTENER)
      expect(at, `${route}: answers a host-run session through hostRunRead`).toBeGreaterThan(-1)
      // No relay to the Mac before it: the first thing such a session's read meets is the bounded one.
      expect(RELAY.test(h.slice(0, at)), `${route}: a relay to the Mac before hostRunRead would wait its whole deadline`).toBe(false)
      expect(LISTENER_AWAY.test(h), `${route}: hostOperated answers only while the Mac is away; this read uses hostRunRead`).toBe(false)
    }
    // The helper reads a call over several lines, and every relay function.
    expect(relayCalls('await tryControlRelay(\n  \'queue\',\n  sid,\n  undefined,\n)\nrelayControlAction(res, f(x), sid, undefined, 200, QUEUE_PRIMARY_TIMEOUT_MS)')).toEqual([
      '\n  \'queue\',\n  sid,\n  undefined,\n',
      'res, f(x), sid, undefined, 200, QUEUE_PRIMARY_TIMEOUT_MS',
    ])
    // The transcript's relay is skipped for a Mac away or slow.
    expect(found.get('/sessions/:id/transcript')!.handler).toMatch(/\bhostRunSkipsMac\(/)
  })

  it('the transcript\'s fresh read on the companion marks a fallback the way the Mac\'s own path does', () => {
    const h = found.get('/sessions/:id/transcript')!.handler
    const cloud = h.indexOf('buildTranscriptViaBridge(')
    expect(cloud).toBeGreaterThan(-1)
    // After the cloud read: a miss sets freshMissed, which the copy's answer carries as `degraded`.
    expect(h.slice(cloud).search(/freshMissed = /)).toBeGreaterThan(-1)
    expect(h.slice(cloud).search(/degraded: degradedMark\(transcript\.exportedAt, freshMissed\)/)).toBeGreaterThan(-1)
  })

  it('a listener read or row action asks the host only for what LISTENER_CALLS lets it call', async () => {
    const { LISTENER_CALLS } = await import('../../../src/core/session-channel/listener-wire.js')
    const { HOST_CALL_ALLOWLIST } = await import('../../../src/core/session-channel/host-calls.js')
    const members = LISTENER_CALLS['/host-api/sessions/call'] ?? []
    // Each is a lifecycle member the host already answers its leader for such a row.
    for (const m of ['readParkedRows', 'discardQueuedRow', 'sendQueuedRowNow', 'readTranscriptPage', 'answerVoiceAside']) {
      expect(members, m).toContain(m)
      expect((HOST_CALL_ALLOWLIST.lifecycle as readonly string[]).includes(m), m).toBe(true)
    }
  })
})
