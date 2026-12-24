/**
 * Browser specs set the server's experimental flags and put them back only through
 * tests/e2e/browser/server-flags.ts, because two hand-made ways leave a flag behind on the shared fixture:
 *
 * - Reading the flags off the top level of GET /api/config. The answer is `{ config: { experimental } }`,
 *   so such a read gets nothing, and a "put back" of nothing merges no flag. 2026-11-26, CI 45784774186:
 *   threads-turn-end-still left every_experiment on, quiet_rail took Routines off the rail, and three
 *   trigger specs waited on its rail link until their test timeout.
 * - Putting back a map read before (`experimental: flagsBefore`, `{ ...now, flag: on }`). The write merges
 *   flag by flag and removes only a flag sent as null, so a flag the map never had stays as the spec set
 *   it. 2026-11-26: resize-observer-loop.webkit left every_experiment and chat_glass_edges on for every
 *   WebKit spec after it, and change-status, topics, org-leaders, stt-compare and
 *   action-needed-everywhere left their own experiment on.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { APIRequestContext } from '@playwright/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withRunExperiments } from '../../src/core/config-manager.js'
import { writeConfigSection } from '../../src/core/config-section-write.js'
import { experimentalEnabled, withoutRunMark, type ExperimentalFlags } from '../../src/core/experimental.js'
import { holdServerFlags, setServerFlags } from '../e2e/browser/server-flags'

const DIR = path.resolve(__dirname, '../../tests/e2e/browser')

// The GET's JSON (`(await request.get('/api/config')).json()`, with or without the outer
// parentheses), then the flags taken at its top level: a cast naming them there, or `.experimental`.
const WRONG_LEVEL = /\.get\(\s*[`'"][^`'"\n]*\/api\/config[`'"]\s*\)\s*\)\s*\.json\(\)\s*\)?\s*(as\s*\{\s*experimental\b|\.experimental\b)/

// A file that reads the stored flags (GET /api/config's `config.experimental`) ...
const READS_FLAGS = /\bconfig\??\.experimental\b|config\??:\s*\{\s*experimental\b/
// ... and writes back a map, not the flags it names: `experimental: <name>` or `experimental: { ...<map>`.
const MAP_WRITE = /\.put\(\s*[`'"][^`'"\n]*\/api\/config[`'"]\s*,\s*\{\s*data:\s*\{\s*experimental:\s*(\{\s*\.\.\.|[A-Za-z_$][\w$]*\s*\})/

function offenders(file: string, text: string): string[] {
  const reads = READS_FLAGS.test(text)
  return text.split('\n').flatMap((line, i) => (WRONG_LEVEL.test(line) || (reads && MAP_WRITE.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : []))
}

/** The fixture server's config: Threads on by the run where the file chose nothing, a write merged as the server merges it. */
function fixtureConfig(chosen: ExperimentalFlags = {}) {
  const at = { stored: chosen }
  const answer = (body: unknown) => ({ ok: () => true, status: () => 200, text: async () => JSON.stringify(body), json: async () => structuredClone(body) })
  const read = () => withRunExperiments(at.stored)!
  const request = {
    get: async () => answer({ config: { experimental: read() } }),
    put: async (_url: string, { data }: { data: { experimental: ExperimentalFlags } }) => {
      at.stored = writeConfigSection('experimental', at.stored, withoutRunMark(data.experimental)) as ExperimentalFlags
      return answer({ ok: true })
    },
  } as unknown as APIRequestContext
  return { at, read, request }
}

describe('a spec that sets the switch `threads` itself', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  // The run turns Threads on where nobody chose them and marks it so. Put back as a choice, `threads:
  // true` stood in the file with no mark, and every part of the set was on for each spec after it.
  it.each([
    ['holdServerFlags', async (r: APIRequestContext, home: string) => holdServerFlags(r, home, { threads: true, threads_card_boxes: true })],
    ['setServerFlags', async (r: APIRequestContext) => setServerFlags(r, { threads: true, threads_card_boxes: true })],
  ])('%s leaves the server as it found it: Threads on by the run alone', async (_name, take) => {
    vi.stubEnv('WALNUT_EXPERIMENTS_ON', 'threads')
    const { at, read, request } = fixtureConfig()
    const before = read()
    const home = `/nowhere/server-flags-${process.pid}-${Math.random().toString(36).slice(2)}`
    await (await take(request, home))(request)
    expect(at.stored).toEqual({})
    expect(read()).toEqual(before)
    expect(experimentalEnabled(read(), 'threads_card_boxes')).toBe(false)
  })

  it('puts a choice the config did make back', async () => {
    vi.stubEnv('WALNUT_EXPERIMENTS_ON', 'threads')
    const { at, request } = fixtureConfig({ threads: true })
    await (await setServerFlags(request, { threads: false }))(request)
    expect(at.stored).toEqual({ threads: true })
  })
})

describe('server experimental flags in browser specs', () => {
  it('no spec reads them off the top level of the GET /api/config answer, or puts back a map it read', () => {
    const found = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && f !== 'server-flags.ts')
      .flatMap((f) => offenders(f, fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(found, 'set and put back server flags with serverFlags() or setServerFlags() from tests/e2e/browser/server-flags.ts').toEqual([])
  })

  it('catches a map put back over the flags it read, and leaves a write of named flags alone', () => {
    const read = `const cfg = await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }\n`
    const flag = (line: string, text = read) => offenders('x.spec.ts', text + line).length > 0
    expect(flag(`  if (flagsBefore) await request.put('/api/config', { data: { experimental: flagsBefore } })`)).toBe(true)
    expect(flag(`  const res = await request.put('/api/config', { data: { experimental: { ...now, [FLAG]: on } } })`)).toBe(true)
    expect(flag(`  await request.put(\`\${API}/api/config\`, { data: { experimental: restore } })`)).toBe(true)
    expect(flag(`  const res = await request.put('/api/config', { data: { experimental: { threads_pop_up: on } } })`)).toBe(false)
    // A map of new values in a file that never reads the stored flags is a write, not a put back.
    expect(flag(`  const res = await request.put('/api/config', { data: { experimental: { ...more, project_first_start: on } } })`, '')).toBe(false)
  })

  it('catches each form of the wrong read and leaves the right one alone', () => {
    const flag = (line: string) => offenders('x.spec.ts', line).length > 0
    expect(flag(`const cfg = await (await request.get('/api/config')).json() as { experimental?: Record<string, boolean> }`)).toBe(true)
    expect(flag(`x = ((await (await request.get('/api/config')).json()) as { experimental?: Record<string, boolean> }).experimental ?? {}`)).toBe(true)
    expect(flag('const f = (await (await page.request.get(`${API}/api/config`)).json()).experimental')).toBe(true)
    expect(flag(`const cfg = await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }`)).toBe(false)
    expect(flag(`const on = (await (await request.get('/api/config')).json()).config.experimental`)).toBe(false)
  })

  // A switch written to the shared server by hand turns it for every other spec's page too, and its
  // "put back" turns it off under them (2026-12-02: thread-layers-auto turned threads_layers_auto off
  // and on, then threads_layers and brief_off off, under thread-layers' 800-wide walk). A switch that
  // chooses what the page draws is pinned on the page (page-flags.ts pinPageFlags); one the server
  // acts on is held (server-flags.ts holdServerFlags). These files still write by hand: the list only shrinks.
  it('no new spec writes experiment switches to the shared server by hand', () => {
    const handWrites = (fs.readdirSync(DIR, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && f !== 'server-flags.ts')
      .filter((f) => HAND_WRITE.test(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(handWrites.filter((f) => !HAND_WRITERS.has(f)), 'pin what the page draws with pinPageFlags (page-flags.ts); hold what the server acts on with holdServerFlags (server-flags.ts)').toEqual([])
    expect([...HAND_WRITERS].filter((f) => !handWrites.includes(f)), 'this file no longer writes by hand: take it off HAND_WRITERS').toEqual([])
  })

  // The ledger (serverFlags, setServerFlags) puts back what the flags were before ITS first write: with
  // two workers, the one that set first puts them back while the other still runs (2026-12-06:
  // card-stream.spec's afterAll in one worker turned threads_reply_tag and threads_card_stream off while
  // the other's turn ended, so the server wrote no card for it and the page dropped its live words; one
  // run in six). A spec run with two workers is a second worker of itself, so this holds within one file
  // too. A switch the server acts on is held (holdServerFlags); one the page draws by is pinned
  // (pinPageFlags). These files still take switches with the ledger: the list only shrinks.
  it('no new spec takes server switches with the set-and-put-back ledger', () => {
    const takers = (fs.readdirSync(DIR, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && f !== 'server-flags.ts')
      .filter((f) => LEDGER_TAKE.test(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(takers.filter((f) => !LEDGER_TAKERS.has(f)), 'hold what the server acts on with holdServerFlags (server-flags.ts); pin what the page draws with pinPageFlags (page-flags.ts)').toEqual([])
    expect([...LEDGER_TAKERS].filter((f) => !takers.includes(f)), 'this file no longer takes switches with the ledger: take it off LEDGER_TAKERS').toEqual([])
  })

  it('reads each ledger take and leaves a hold alone', () => {
    expect(LEDGER_TAKE.test(`restoreFlags = await setServerFlags(request, { threads_reply_tag: true })`)).toBe(true)
    expect(LEDGER_TAKE.test(`const flagLedger = serverFlags()`)).toBe(true)
    expect(LEDGER_TAKE.test(`release = await holdServerFlags(request, walnutHome, { threads_reply_tag: true })`)).toBe(false)
    expect(LEDGER_TAKE.test(`import { holdServerFlags, type RestoreServerFlags } from './server-flags'`)).toBe(false)
  })

  it('reads each hand write: request.put, a send helper, a whole-config map', () => {
    expect(HAND_WRITE.test(`await request.put('/api/config', { data: { experimental: { brief_off: false } } })`)).toBe(true)
    expect(HAND_WRITE.test(`await send(request, 'put', '/api/config', { experimental: { threads_layers_auto: false } })`)).toBe(true)
    expect(HAND_WRITE.test(`await request.put(\`\${API}/api/config\`, { data: { experimental: on } })`)).toBe(true)
    expect(HAND_WRITE.test(`await request.put('/api/config', { data: { ui: { show_priority: true } } })`)).toBe(false)
  })
})

/** A take of server switches with the ledger of server-flags.ts: a call of setServerFlags or serverFlags. */
const LEDGER_TAKE = /\b(?:setServerFlags|serverFlags)\(/

const LEDGER_TAKERS = new Set([
  'action-needed-everywhere.spec.ts',
  'ask-thread-row.spec.ts',
  'change-status.spec.ts',
  'org-leaders.spec.ts',
  'resize-observer-loop.webkit.spec.ts',
  'strip-fold.spec.ts',
  'stt-compare.spec.ts',
  'task-workspaces.spec.ts',
  'thread-done-group.spec.ts',
  'threads-hold-matrix.spec.ts',
  'threads-turn-end-still.spec.ts',
  'top-thread-one-ask.spec.ts',
  'top-thread-room.spec.ts',
  'topics.spec.ts',
])

/** A write of experiment switches to the server's config: PUT /api/config with an `experimental` body. */
const HAND_WRITE = /\/api\/config[`'"]\s*,\s*\{\s*(?:data:\s*\{\s*)?experimental\b/

const HAND_WRITERS = new Set([
  'apps-home.spec.ts',
  'apps-page.spec.ts',
  'brief-off-threads.spec.ts',
  'drawing-narration-layout-scenario.ts',
  'drawing-narration.spec.ts',
  'hidden-card-lines.spec.ts',
  'host-judged-session-parity.spec.ts',
  'lead-threads-helpers.ts',
  'letters-as-threads.spec.ts',
  'one-card-helpers.ts',
  'org-thread-watching.spec.ts',
  'project-first-start-helpers.ts',
  'reply-thread-line.spec.ts',
  'thread-ack-means-known.spec.ts',
  'thread-approval.spec.ts',
  'thread-card-whole-summary.spec.ts',
  'thread-groups-folds.spec.ts',
  'thread-origin.spec.ts',
  'threads-modes.spec.ts',
  'threads-pop-up.spec.ts',
])
