/**
 * A write that only puts a turn's marks on threads (src/core/org/turn-wrote.ts markTurnLines) is
 * told with the quiet kind of `org-threads:changed` (src/lib/threads-change.ts THREADS_MARKED), and
 * reaches only the listeners that read a mark: the reply-thread index (it keeps the node's marks) and
 * the session's open chat (useTurnWroteRefresh). Every other listener skips it through marksOnly, and
 * the search index is not told (it reads no mark). Every listener of the event is enumerated from
 * the source: a new one fails here until it is classified below.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-marked-listeners'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { markTurnLines, turnThreadsOn, writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { onThreadsWritten } from '../../../src/core/org/threads-written.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { marksOnly, THREADS_MARKED } from '../../../src/lib/threads-change.js'

const ROOT = path.resolve(__dirname, '../../..')

/** Every listener of org-threads:changed, and whether a mark-only change reaches it. */
const LISTENERS: Record<string, { hears: boolean; why: string }> = {
  'src/core/org/reply-thread-index.ts': { hears: true, why: 'it keeps each node\'s marks to place them on chat rows: a new mark must be read' },
  'web/src/components/sessions/useTurnWroteRefresh.ts': { hears: true, why: 'the session\'s open chat reads its rows again (wroteBy)' },
  'src/core/org/thread-audit.ts': { hears: false, why: 'its soon pass and outstanding notes read cards, which a mark does not change' },
  'src/core/org/thread-reply.ts': { hears: false, why: 'the nodes above list cards, not marks' },
  'src/core/org/thread-follow.ts': { hears: false, why: 'a mark moves no thread to a task list' },
  'src/core/org/thread-layers-auto.ts': { hears: false, why: 'a mark opens no thread' },
  'src/core/org/turn-queued.ts': { hears: false, why: 'a mark files and answers no message of his' },
  'src/core/user-status-sync.ts': { hears: false, why: 'a mark moves no status' },
  'src/web/routes/events-v1.ts': { hears: false, why: 'the phone reads no mark: no threads-changed to it' },
  'web/src/components/org/useOrgThreads.ts': { hears: false, why: 'the Threads page shows cards, not marks' },
  'web/src/components/board/kanban/useTeamThreadStates.ts': { hears: false, why: 'a mark moves no thread state' },
}

/** Files that name the event without listening to it. */
const NOT_LISTENERS: Record<string, string> = {
  'src/core/event-bus.ts': 'defines the name',
  'src/core/event-types.ts': 'types the payload',
}

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...sources(p)) } else if (/\.tsx?$/.test(p) && !p.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** The code of a file: comments out, every emit of the event out. */
const code = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/emit\(EventNames\.ORG_THREADS_CHANGED/g, '')

const NAMES = /EventNames\.ORG_THREADS_CHANGED|['"]org-threads:changed['"]/

describe('every listener of org-threads:changed is classified for a mark-only write', () => {
  const found = [...sources('src'), ...sources(path.join('web', 'src'))].map((p) => p.split(path.sep).join('/')).filter((p) => NAMES.test(code(p)))

  it('the listeners in the source are exactly the classified ones', () => {
    expect(found.filter((p) => !(p in NOT_LISTENERS)).sort()).toEqual(Object.keys(LISTENERS).sort())
    for (const p of Object.keys(NOT_LISTENERS)) expect(found, p).toContain(p)
  })

  it('a listener that reads no mark skips it through marksOnly; one that hears it does not', () => {
    for (const [p, c] of Object.entries(LISTENERS)) expect(/\bmarksOnly\(/.test(code(p)), `${p}: ${c.why}`).toBe(!c.hears)
  })

  it('marksOnly is the quiet kind and nothing else', () => {
    expect(marksOnly({ taskId: 't', kind: THREADS_MARKED, wroteBy: 's' })).toBe(true)
    for (const kind of ['filed', 'opened', 'updated', 'merged', 'split', 'answered', 'swept', 'moved', 'below', 'cards-read']) expect(marksOnly({ taskId: 't', kind }), kind).toBe(false)
    expect([marksOnly(null), marksOnly(undefined), marksOnly({})]).toEqual([false, false, false])
  })
})

describe('a mark-only write through the real store', () => {
  let NODE = 'node-marked'
  let n = 0
  const events: Array<{ taskId?: string; kind?: string; wroteBy?: string }> = []
  const written: string[] = []
  const offWritten = onThreadsWritten((node) => written.push(node))
  bus.subscribe('test-threads-marked', (e) => { events.push(e.data as { taskId?: string; kind?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })

  beforeEach(async () => {
    NODE = `node-marked-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { reply_turn_threads: true } })
    expect(await turnThreadsOn()).toBe(true)
  })

  afterAll(async () => {
    offWritten()
    bus.unsubscribe('test-threads-marked')
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('is told once as the quiet kind with its session, and the search index is not told', async () => {
    const id = (await store.fileThreadMessage(NODE, { text: 'when does the compost get turned?', via: 'chat', at: new Date().toISOString() })).thread.id
    events.length = 0
    written.length = 0
    const marked = await writtenByTurn({ sid: 'sid-compost', at: new Date().toISOString(), row: 'msg-compost-1' }, () => markTurnLines(NODE, [id]))
    expect(marked).toEqual([id])
    expect((await store.readThreads(NODE)).threads.find((t) => t.id === id)?.turnWrites?.map((w) => w.row)).toEqual(['msg-compost-1'])
    expect(events.filter((e) => e.taskId === NODE)).toEqual([{ taskId: NODE, kind: THREADS_MARKED, threadId: id, wroteBy: 'sid-compost' }])
    expect(written.filter((t) => t === NODE)).toEqual([])
    // A write that changes his card is told as before, and reaches the index.
    await store.patchThread(NODE, id, { reply: 'Every two weeks in summer.', state: 'answered' }, 'agent')
    expect(events.filter((e) => e.taskId === NODE).map((e) => e.kind)).toEqual([THREADS_MARKED, 'updated'])
    expect(written.filter((t) => t === NODE)).toEqual([NODE])
  })
})
