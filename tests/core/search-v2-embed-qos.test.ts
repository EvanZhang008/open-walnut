/**
 * Neither embed worker runs under the utility QoS clamp, also when the deploy raised the server above
 * that band and asked for it for its background children (src/core/search/wiring.ts buildEmbedderConfig,
 * src/lib/background-qos.ts). A search waits for the query worker (clamped, it took six times as long on
 * a loaded Mac). The passage worker holds 1 to 2 GB until its passages are done and runs only while the
 * person is away: clamped, it got 0.7 of a core on a loaded Mac.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getSearchV2Index, resetSearchV2IndexForTests } from '../../src/core/search/wiring.js'
import {
  QOS_CLAMP_ENV,
  _resetQosClampRequestForTest,
  _setQosClampProgramForTest,
  takeQosClampRequest,
  withUtilityQosClamp,
} from '../../src/lib/background-qos.js'
import { log } from '../../src/logging/index.js'

const FIXTURE = new URL('../lib/fixtures/busy-embed-worker.cjs', import.meta.url).pathname
const saved = { semantic: process.env.WALNUT_SEARCH_V2_SEMANTIC, model: process.env.WALNUT_SEARCH_V2_EMBED_MODEL, argv1: process.argv[1] }

let dir = ''
let worker = ''
let clampLog = ''

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-embed-qos-'))
  worker = path.join(dir, 'lib', 'hybrid-search', 'embed-worker.js')
  fs.mkdirSync(path.dirname(worker), { recursive: true })
  fs.copyFileSync(FIXTURE, worker)
  // The fixture loads it from beside itself.
  fs.copyFileSync(path.join(path.dirname(FIXTURE), 'rescore-job.cjs'), path.join(path.dirname(worker), 'rescore-job.cjs'))
  process.argv[1] = path.join(dir, 'cli.js')
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '1'
  delete process.env.WALNUT_SEARCH_V2_EMBED_MODEL
  clampLog = path.join(dir, 'clamp.log')
  const program = path.join(dir, 'clamp-stand-in')
  fs.writeFileSync(program, `#!/bin/bash
printf '%s\\n' "$*" >> ${JSON.stringify(clampLog)}
[[ "$1" == -c && "$2" == utility ]] || exit 64
shift 2
exec "$@"
`, { mode: 0o755 })
  _setQosClampProgramForTest(program)
})

afterAll(() => {
  _setQosClampProgramForTest(null)
  process.argv[1] = saved.argv1
  if (saved.semantic === undefined) delete process.env.WALNUT_SEARCH_V2_SEMANTIC
  else process.env.WALNUT_SEARCH_V2_SEMANTIC = saved.semantic
  if (saved.model === undefined) delete process.env.WALNUT_SEARCH_V2_EMBED_MODEL
  else process.env.WALNUT_SEARCH_V2_EMBED_MODEL = saved.model
  fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  for (const level of ['info', 'warn', 'debug'] as const) vi.spyOn(log.memory, level).mockImplementation(() => {})
  fs.rmSync(clampLog, { force: true })
  _resetQosClampRequestForTest()
  resetSearchV2IndexForTests()
})

afterEach(async () => {
  resetSearchV2IndexForTests()
  _resetQosClampRequestForTest()
  vi.restoreAllMocks()
})

/** Ask one semantic query, which starts the query worker; returns the lane's state. */
async function query(): Promise<string[]> {
  const states: string[] = []
  await getSearchV2Index().searchSemantic('rotate keys', { semanticDeadlineMs: 10_000, onSemantic: (s) => states.push(s) })
  return states
}

let stored = 0
/** Embed a stored doc, which starts the passage worker. Before any query: a backfill makes way for a recent one. */
async function embedStored(): Promise<void> {
  const index = getSearchV2Index()
  // A doc of its own each time: the cases share the index file, and a doc with its vector starts no worker.
  index.upsert({ kind: 'task', ref: `t-qos-${++stored}`, title: `Rotate the marina keys ${stored}`, updatedAt: Date.now() })
  expect((await index.backfillVectors()).passages).toBe(1)
}

describe('embedding workers and the QoS clamp', () => {
  it('neither worker is forked behind the clamp when the server asked for it for its background children', async () => {
    expect(takeQosClampRequest({ [QOS_CLAMP_ENV]: '1' })).toBe(true)
    // The clamp is on here, and its stand-in writes down what goes through it.
    const [cmd, args] = withUtilityQosClamp(process.execPath, ['-e', '0'])
    execFileSync(cmd, args)
    expect(fs.readFileSync(clampLog, 'utf8')).toBe(`-c utility ${process.execPath} -e 0\n`)
    fs.rmSync(clampLog)
    await embedStored()
    const states = await query()
    // Both workers ran (the lane is not disabled), and not through the clamp.
    expect(states).not.toEqual(['disabled'])
    expect(fs.existsSync(clampLog)).toBe(false)
  }, 20_000)

  it('both are forked plainly when it did not (a terminal or the Mac app)', async () => {
    expect(takeQosClampRequest({})).toBe(false)
    await embedStored()
    const states = await query()
    // Both workers ran (the lane is not disabled), and not through the clamp.
    expect(states).not.toEqual(['disabled'])
    expect(fs.existsSync(clampLog)).toBe(false)
  }, 20_000)
})
