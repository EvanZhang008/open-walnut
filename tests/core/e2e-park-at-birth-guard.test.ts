/**
 * A test that needs a parked row where a session runner is live writes it parked from the start
 * (tests/helpers/park-at-birth.ts enqueueParked), never as enqueueMessage then parkMessages: in
 * between, the row is pending and the runner may send it, and parkMessages then puts the delivered
 * row back as parked. 2026-12-22: tests/e2e/host-judge-folder-back-e2e.test.ts F2 counted its
 * "older park" delivered once in about half its runs on a busy host.
 *
 * Scanned: tests/e2e and tests/helpers, where a real runner (or a host's) is live. Unit tests with
 * no runner may still park in two steps.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-park-at-birth') }
})

import { getQueue, markProcessing } from '../../src/core/session-message-queue.js'
import { STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import { enqueueParked } from '../helpers/park-at-birth.js'

const ROOT = path.resolve(__dirname, '../..')
const DIRS = ['tests/e2e', 'tests/helpers']
const SELF = 'tests/helpers/park-at-birth.ts'

/** Each `parkMessages([...])` handed a row this file took from `enqueueMessage(`: "line: names". */
function twoStepParks(source: string): string[] {
  const born = new Set<string>()
  for (const m of source.matchAll(/\b(?:const|let|var)?\s*(\w+)\s*=\s*\(?\s*await\s+(?:[\w.]+\.)?enqueueMessage\(/g)) born.add(m[1]!)
  const out: string[] = []
  for (const m of source.matchAll(/\bparkMessages\(\s*\[([^\]]*)\]/g)) {
    const names = m[1]!.split(',').map((n) => n.trim()).filter((n) => born.has(n))
    if (names.length > 0) out.push(`${source.slice(0, m.index).split('\n').length}: ${names.join(', ')}`)
  }
  return out
}

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...filesUnder(rel))
    else if (/\.(?:ts|mts|cts|js|mjs|cjs)$/.test(e.name) && rel !== SELF) out.push(rel)
  }
  return out
}

describe('a parked row in a test with a live runner is parked from its first write', () => {
  it('no e2e test or helper parks a row it just enqueued', () => {
    const found = DIRS.flatMap(filesUnder).flatMap((f) => twoStepParks(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((at) => `${f}:${at}`))
    expect(found, 'use enqueueParked (tests/helpers/park-at-birth.ts)').toEqual([])
  })

  it('the scan sees the shapes that raced, and passes enqueueParked and a park of a taken batch', () => {
    expect(twoStepParks([
      "    const row = await smq.enqueueMessage(q.get('sid'), q.get('text'), { sentBy: 'person' })",
      "    await smq.parkMessages([row], { reason: 'Working directory no longer exists: ' + q.get('cwd'), code: 'cwd_missing' })",
    ].join('\n'))).toEqual(['2: row'])
    expect(twoStepParks("older = await enqueueMessage(sid, 'x')\nawait parkMessages([a, older], 'why')")).toEqual(['2: older'])
    expect(twoStepParks("const row = await enqueueParked(sid, 'x', 'why')\nconst batch = await markProcessing(sid)\nawait parkMessages(batch, 'why')")).toEqual([])
    expect(twoStepParks("const row = await enqueueMessage(sid, 'x')\nawait parkMessages([other], 'why')")).toEqual([])
  })

  it('enqueueParked writes the row parked, with the code and the folder mark a park on a gone folder gives', async () => {
    const sid = 'a7b1c2d3-0000-4000-8000-000000000001'
    const cause = { reason: 'Working directory no longer exists: /work/orchard', code: 'cwd_missing' }
    const marked = await enqueueParked(sid, 'marked', cause, { sentBy: 'person' })
    const older = await enqueueParked(sid, 'older', cause, { unmarked: true })
    const stopped = await enqueueParked(sid, 'stopped', STOP_PARKED_REASON)
    const rows = await getQueue(sid)
    const fields = (id: string) => { const r = rows.find((m) => m.id === id)!; return { status: r.status, reason: r.parkedReason, code: r.parkedCode, folderWait: r.folderWait, sentBy: r.sentBy } }
    expect(fields(marked.id)).toEqual({ status: 'parked', reason: cause.reason, code: 'cwd_missing', folderWait: true, sentBy: 'person' })
    expect(fields(older.id)).toEqual({ status: 'parked', reason: cause.reason, code: 'cwd_missing', folderWait: undefined, sentBy: undefined })
    expect(fields(stopped.id)).toEqual({ status: 'parked', reason: STOP_PARKED_REASON, code: undefined, folderWait: undefined, sentBy: undefined })
    // Nothing of them is pending: a runner's drain takes none.
    expect(await markProcessing(sid)).toEqual([])
  })
})
