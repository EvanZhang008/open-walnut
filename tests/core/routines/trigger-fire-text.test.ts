/**
 * What a trigger's fire says to its session (src/core/routines/trigger-fire-text.ts): the whole
 * prompt the first time, then one line that points at it for as long as the conversation holds it.
 *
 * Fires go through the real path: handleTriggerFired, a real cron store, the real session executor,
 * the real task and session stores and the real queue, in a temp home. Only the daemon's answers are
 * hand-written. What is read back is the queue's own rows: the text a session gets.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-trigger-fire-text'))
const cron = vi.hoisted(() => ({ service: null as unknown }))
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => cron.service }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { CronService } from '../../../src/core/cron/service.js'
import type { TriggerFireText } from '../../../src/core/cron/types.js'
import { createMainAgentExecutor } from '../../../src/core/routines/executors/main-agent.js'
import { createSessionExecutor } from '../../../src/core/routines/executors/session.js'
import { clearExecutors, registerExecutor, runExecutor } from '../../../src/core/routines/registry.js'
import { setTriggerDaemonLookupForTest } from '../../../src/core/routines/trigger-daemon.js'
import { handleTriggerFired } from '../../../src/core/routines/trigger-events.js'
import {
  chooseFireText, fireTextOf, FULL_PROMPT_EVERY, samePromptLine, toldAfter, TRIGGERS_TOLD_MAX,
} from '../../../src/core/routines/trigger-fire-text.js'
import {
  deleteMessage, editMessage, getQueue, markProcessing, parkIfQueued, parkMessages, parkStalePending, removeProcessed, removeTaken, resetCache,
  sendMessageToSession,
} from '../../../src/core/session-message-queue.js'
import { createSessionRecord, getSessionByClaudeId, renameSessionId, stageAcpSessionIdMigration, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { AFTER_TURN_REASON } from '../../../src/core/relay-fates.js'
import { setAsideHeld } from '../../../src/core/session-queue-park.js'
import { recordDelivery } from '../../../src/core/sessions/delivery-ledger.js'
import { discardOnHost } from '../../../src/core/sessions/host-queue-rows.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js'
import { addTask } from '../../../src/core/task-manager.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller } from '../../../src/providers/remote-judged-session.js'
import type { TriggerFiredEvent } from '../../../src/providers/trigger-check-core.js'
import { buildTriggerMessage } from '../../../src/providers/trigger-envelope-core.js'
import { functionBody, loadSources, type SourceSet } from '../../helpers/source-files.js'

const PROMPT = 'Read each new review comment on the change. Where it asks for a code change, make it and run the tests it touches. '
  + 'Then reply on the comment with what was done. When a comment needs a decision, say which one and stop there. PROMPT-END'
const SHORT = 'Same instruction as this trigger\'s earlier fire in this conversation'

let home = 0
let seq = 0
let service: CronService
let triggerId: string
let taskId: string

async function newSession(sid: string, owner = taskId): Promise<void> {
  await createSessionRecord(sid, owner, '', '/tmp', { title: 'Watcher' })
  await updateSessionRecord(sid, { output_mode: 'markdown', process_status: 'idle' })
}

function event(over: Partial<TriggerFiredEvent> = {}): TriggerFiredEvent {
  seq += 1
  return { type: 'trigger.fired', id: triggerId, epoch: 'e1', seq, atMs: Date.now(), items: [{ id: `c${seq}`, title: `comment ${seq}` }], durationMs: 3, ...over } as TriggerFiredEvent
}

const rows = async (sid = 'sid-1') => (await getQueue(sid)).map((m) => m.message)
/** One fire, left in the queue: the text its session will get. */
async function queued(sid = 'sid-1', events: TriggerFiredEvent | TriggerFiredEvent[] = event()): Promise<string> {
  const before = (await rows(sid)).length
  await handleTriggerFired('__local__', events)
  const now = await rows(sid)
  expect(now.length).toBe(before + 1)
  return now[now.length - 1]!
}
/** The session's process takes its waiting rows and reads them, as the ledger hears it. */
async function read(sid = 'sid-1'): Promise<void> {
  const ids = (await markProcessing(sid)).map((m) => m.id)
  await removeProcessed(sid, ids)
  await recordDelivery({ step: 'read', sessionId: sid, ids })
}
/** One fire, read by its session, and the text it got. */
async function fire(sid = 'sid-1', events: TriggerFiredEvent | TriggerFiredEvent[] = event()): Promise<string> {
  const text = await queued(sid, events)
  await read(sid)
  return text
}
const lastRow = async (sid = 'sid-1') => (await getQueue(sid)).at(-1)!
const told = async (sid = 'sid-1') => (await getSessionByClaudeId(sid))?.triggerPromptsTold?.[triggerId]

/** Both forms of a next fire. */
const forms = async () => fireTextOf({ id: triggerId, name: 'PR comments' }, [event()], PROMPT, { deliveredAtMs: Date.now() })

function whole(text: string): void {
  expect(text).toContain(PROMPT)
  expect(text).not.toContain(SHORT)
}
function short(text: string): void {
  expect(text).not.toContain('PROMPT-END')
  expect(text).toContain(samePromptLine({ id: triggerId, name: 'PR comments' }, true))
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  clearExecutors()
  registerExecutor(createSessionExecutor())
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() }
  service = new CronService({
    nowMs: () => Date.now(), log, storePath: path.join(WALNUT_HOME, `cron-${++home}.json`), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor, onEvent: vi.fn(),
  } as never)
  cron.service = service
  setTriggerDaemonLookupForTest((host) => ({
    host, hasCapability: () => true, capabilitiesKnown: true, triggersPushed: true, send: async () => ({ ok: true }),
  }) as never)
  const { task } = await addTask({ title: `Watch the change ${home}` })
  taskId = task.id
  await newSession(`sid-1`)
  triggerId = (await service.add({
    name: 'PR comments', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    executor: { type: 'session', config: { target: taskId, prompt: PROMPT } },
    check: { run: 'bash check.sh', host: '__local__', cwd: '/tmp' },
  } as never)).id
})

afterEach(() => {
  setTriggerDaemonLookupForTest(null)
  cron.service = null
})

describe('a trigger fire into a session', () => {
  it('brings the whole prompt once, then one line with the same items block', async () => {
    whole(await fire())
    expect(await told()).toMatchObject({ repeats: 0 })
    const e = event({ input: 'two of them are from the owner' } as Partial<TriggerFiredEvent>)
    const second = await fire('sid-1', e)
    short(second)
    // Everything but the instruction is as a whole fire has it.
    const full = buildTriggerMessage({ name: 'PR comments' }, e, PROMPT)
    const itemsOf = (t: string) => t.slice(t.indexOf('<external-content'), t.lastIndexOf('</walnut-message>'))
    expect(itemsOf(full)).toContain(`comment ${e.seq}`)
    expect(itemsOf(full)).toContain('two of them are from the owner')
    expect(second).toContain(itemsOf(full))
    expect(second.slice(0, second.indexOf('\n'))).toBe(full.slice(0, full.indexOf('\n')))
    // The reference is one line, and names the call that returns the text.
    const line = second.split('\n').find((l) => l.includes(SHORT))!
    expect(line).toBe(`${SHORT} (trigger ${triggerId} "PR comments"): do it again for what is new below. Its full text: trigger_list {"name":"${triggerId}","full":true}.`)
    expect(await told()).toMatchObject({ repeats: 1 })
  })

  it('the History row keeps the text that was really sent', async () => {
    await fire()
    const second = await fire()
    const job = (await service.list({ includeDisabled: true })).find((j) => j.id === triggerId)!
    expect(JSON.stringify(job.state)).toContain(SHORT)
    expect(second).toContain(SHORT)
  })

  it('is whole again after a compaction, then short again', async () => {
    whole(await fire())
    short(await fire())
    await notePlaceCompaction('sid-1', 'boundary-1')
    whole(await fire())
    short(await fire())
    await notePlaceCompaction('sid-1', 'boundary-2')
    whole(await fire())
  })

  it('is whole again after an in-place rewind, which may have cut the fire that held it', async () => {
    whole(await fire())
    await updateSessionRecord('sid-1', { inPlaceRewinds: [{ uuid: 'u1', lastUuidAtCommit: 'u9', at: new Date().toISOString() }] } as Partial<SessionRecord>)
    whole(await fire())
    short(await fire())
  })

  it('is whole when the prompt changed', async () => {
    whole(await fire())
    const next = `${PROMPT} And tag the reviewer.`
    await service.update(triggerId, { executor: { type: 'session', config: { target: taskId, prompt: next } } } as never)
    expect(await fire()).toContain(next)
    short(await fire())
  })

  it('is whole in another session, whatever the first one was told', async () => {
    whole(await fire())
    short(await fire())
    const { task } = await addTask({ title: 'Another task' })
    await newSession('sid-2', task.id)
    await service.update(triggerId, { executor: { type: 'session', config: { target: task.id, prompt: PROMPT } } } as never)
    whole(await fire('sid-2'))
    short(await fire('sid-2'))
  })

  it(`every ${FULL_PROMPT_EVERY}th repeat is whole`, async () => {
    whole(await fire())
    for (let n = 1; n < FULL_PROMPT_EVERY; n++) short(await fire())
    whole(await fire())
    short(await fire())
  }, 60_000)

  it('a batch and a late fire keep their timing line', async () => {
    await fire()
    const old = Date.now() - 40 * 60_000
    const both = await fire('sid-1', [event({ atMs: old }), event()])
    short(both)
    expect(both).toContain('These 2 fires arrive together and late')
    const late = await fire('sid-1', event({ atMs: old }))
    short(late)
    expect(late).toContain('This fire arrives late')
  })

  it('a fire that stored no row told nothing', async () => {
    const queue = await import('../../../src/core/session-message-queue.js')
    const send = vi.spyOn(queue, 'sendMessageToSession').mockRejectedValue(new Error('disk full'))
    try {
      await handleTriggerFired('__local__', event())
      expect(send).toHaveBeenCalled()
    } finally { send.mockRestore() }
    expect(await rows()).toEqual([])
    expect(await told()).toBeUndefined()
    // Nor does a gate that shut before the row was stored, through the real queue.
    const exec = createSessionExecutor()
    const job = (await service.list({ includeDisabled: true })).find((j) => j.id === triggerId)!
    const text = fireTextOf(job, [event()], PROMPT, { deliveredAtMs: Date.now() })
    await expect(exec.run(job, job.executor!, text.full, { messageId: 'qm-trigger-fgate', stillWanted: () => false, fire: text })).rejects.toThrow()
    expect(await told()).toBeUndefined()
    whole(await fire())
  })

  it('an id the queue took before stores nothing, so it tells nothing', async () => {
    const exec = createSessionExecutor()
    const job = (await service.list({ includeDisabled: true })).find((j) => j.id === triggerId)!
    const text = fireTextOf(job, [event()], PROMPT, { deliveredAtMs: Date.now() })
    const { noteTakenOnce } = await import('../../../src/core/session-message-queue.js')
    await noteTakenOnce('qm-trigger-ftaken')
    await sendMessageToSession('sid-1', 'x', { source: 'routine-trigger', messageId: 'qm-trigger-ftaken', onceById: true })
    await exec.run(job, job.executor!, text.full, { messageId: 'qm-trigger-ftaken', onceById: true, fire: text })
    expect(await rows()).toEqual([])
    expect(await told()).toBeUndefined()
  })

  it('a whole fire deleted from the queue unread is said whole again; a deleted repeat changes nothing', async () => {
    whole(await queued())
    await deleteMessage('sid-1', (await lastRow()).id)
    expect(await told()).toBeUndefined()
    whole(await fire())
    short(await queued())
    await deleteMessage('sid-1', (await lastRow()).id)
    short(await fire())
  })

  it('a prompt no longer than the line goes whole every time', async () => {
    await service.update(triggerId, { executor: { type: 'session', config: { target: taskId, prompt: 'Read them.' } } } as never)
    for (let n = 0; n < 3; n++) {
      const text = await fire()
      expect(text).toContain('Read them.')
      expect(text).not.toContain(SHORT)
    }
  })
})

describe('a whole fire its session never read does not count', () => {
  it('still in the queue, or gone with no word of its read: the next is whole; once read, short', async () => {
    whole(await queued())
    whole(await queued())
    const ids = (await markProcessing('sid-1')).map((m) => m.id)
    // In the process's input, not read yet.
    await removeProcessed('sid-1', ids)
    await recordDelivery({ step: 'written', id: ids.at(-1)!, sessionId: 'sid-1' })
    expect((await chooseFireText('sid-1', await forms())).text).toContain(PROMPT)
    await recordDelivery({ step: 'read', sessionId: 'sid-1', ids })
    short(await fire())
    expect(await told()).toMatchObject({ ran: true })
  })

  it('a failed turn took its read back', async () => {
    whole(await queued())
    const id = (await lastRow()).id
    await read()
    await recordDelivery({ step: 'turn_failed', sessionId: 'sid-1', ids: [id] })
    whole(await fire())
  })

  // Every way a row is set aside in the queue: one check covers them all.
  const PARKS: Record<string, () => Promise<unknown>> = {
    parkMessages: async () => parkMessages([{ ...await lastRow() }], 'the folder is gone'),
    parkIfQueued: async () => parkIfQueued([{ ...await lastRow() }], 'refused'),
    parkStalePending: async () => { await new Promise((r) => setTimeout(r, 5)); return parkStalePending(1) },
    setAsideHeld: async () => { await parkMessages([{ ...await lastRow() }], AFTER_TURN_REASON); return setAsideHeld('sid-1') },
    // A stop newer than the row: the take parks it instead of handing it out.
    'the stop fence of a take': async () => { expect(await markProcessing('sid-1', 'a-later-stop')).toEqual([]) },
  }
  it.each(Object.keys(PARKS))('parked by %s', async (how) => {
    whole(await queued())
    await PARKS[how]!()
    expect((await lastRow()).status).toBe('parked')
    whole(await queued())
  })

  it('cancelled before it ran: forgotten with the row', async () => {
    whole(await queued())
    const taken = (await markProcessing('sid-1')).map((m) => ({ ...m }))
    await removeTaken('sid-1', taken.map((m) => m.id), { ran: false, rows: taken })
    expect(await rows()).toEqual([])
    expect(await told()).toBeUndefined()
    whole(await fire())
  })

  it('rewritten in the queue: its words may not hold the prompt', async () => {
    whole(await queued())
    expect(await editMessage('sid-1', (await lastRow()).id, 'only look at the first one')).toBe(true)
    expect(await told()).toBeUndefined()
    await read()
    whole(await fire())
  })

  it('discarded on the host that keeps the row', async () => {
    whole(await queued())
    const id = (await lastRow()).id
    // The host took the row, and removes it on the person's word.
    const ids = (await markProcessing('sid-1')).map((m) => m.id)
    await removeProcessed('sid-1', ids)
    noteHostJudged('sid-1', 'devbox')
    setRemoteJudgedCaller(async (_host, body) => body.member === 'discardQueuedRow')
    try { expect(await discardOnHost('sid-1', id)).toBe(true) } finally {
      setRemoteJudgedCaller(null)
      _resetJudgeOfForTesting()
      _resetRemoteJudgedSessionsForTesting()
    }
    expect(await told()).toBeUndefined()
  })
})

describe('a new conversation under the same record holds nothing', () => {
  it('a resume that came back under another id', async () => {
    whole(await fire())
    expect((await renameSessionId('sid-1', 'sid-renamed'))?.triggerPromptsTold).toBeUndefined()
    expect(await told('sid-renamed')).toBeUndefined()
    whole(await fire('sid-renamed'))
    short(await fire('sid-renamed'))
  })

  it('a boundary written into the transcript with the record cleared beside it (a plan run with compact)', async () => {
    whole(await fire())
    await updateSessionRecord('sid-1', { triggerPromptsTold: undefined })
    whole(await fire())
  })

  it('a thread its engine replaced', async () => {
    whole(await fire())
    expect((await stageAcpSessionIdMigration('sid-1', 'sid-thread-2'))?.claudeSessionId).toBe('sid-thread-2')
    expect(await told('sid-thread-2')).toBeUndefined()
    expect((await chooseFireText('sid-thread-2', await forms())).text).toContain(PROMPT)
  })

  it('a stopped session of an engine that cannot open a past thread starts over with this message', async () => {
    whole(await fire())
    const can = { loadSession: false, resumeSession: false } as SessionRecord['acpCapabilities']
    await updateSessionRecord('sid-1', { process_status: 'stopped', acpCapabilities: can })
    expect((await chooseFireText('sid-1', await forms())).text).toContain(PROMPT)
    // Live, it is the same thread; and an engine that can open it keeps it.
    await updateSessionRecord('sid-1', { process_status: 'idle' })
    expect((await chooseFireText('sid-1', await forms())).text).toContain(SHORT)
    await updateSessionRecord('sid-1', { process_status: 'stopped', acpCapabilities: { ...can!, loadSession: true } })
    expect((await chooseFireText('sid-1', await forms())).text).toContain(SHORT)
  })
})

describe('the parts', () => {
  const at = { deliveredAtMs: 1_000 }
  it('no items and no input: the line does not point below', () => {
    const f = fireTextOf({ id: 't1', name: 'Room' }, [{ atMs: 1_000, items: [] }], PROMPT, at)
    expect(f.repeat).toContain('(trigger t1 "Room"): do it again. Its full text')
  })

  it('a name never breaks the line', () => {
    const line = samePromptLine({ id: 't1', name: `a "b"\n${'c'.repeat(300)}` }, true)
    expect(line).not.toContain('\n')
    expect(line.length).toBeLessThan(320)
  })

  it('remembers a bounded number of triggers, dropping the one told longest ago', () => {
    let map: SessionRecord['triggerPromptsTold']
    const of = (n: number) => fireTextOf({ id: `t${n}`, name: 'x' }, [{ atMs: 1, items: [] }], PROMPT, at)
    for (let n = 0; n < TRIGGERS_TOLD_MAX + 5; n++) map = toldAfter(map, of(n), { short: false, view: {}, row: `r${n}`, now: 1_000 * n })
    expect(Object.keys(map!)).toHaveLength(TRIGGERS_TOLD_MAX)
    expect(map!.t4).toBeUndefined()
    expect(map!.t5).toBeDefined()
    // A repeat adds no entry of its own.
    const before = map
    expect(toldAfter(map, of(900), { short: true, view: {}, row: 'r', now: 1 })).toEqual(before)
  })

  it('a compaction between the choice and the store leaves the next fire whole', async () => {
    const f = fireTextOf({ id: triggerId, name: 'PR comments' }, [event()], PROMPT, { deliveredAtMs: Date.now() })
    const choice = await chooseFireText('sid-1', f)
    await notePlaceCompaction('sid-1', 'boundary-mid')
    await choice.stored({ id: 'qm-trigger-fmid', sessionId: 'sid-1', message: choice.text })
    expect((await chooseFireText('sid-1', f)).text).toBe(f.full)
  })

  it('a session with no record gets the whole prompt', async () => {
    const f = fireTextOf({ id: 't1', name: 'x' }, [event()], PROMPT, { deliveredAtMs: Date.now() })
    expect((await chooseFireText('no-such-session', f)).text).toBe(f.full)
  })

  it('a trigger aimed at Main hands both forms on to the delivery that asks', async () => {
    const run = vi.fn(async (..._a: unknown[]) => undefined)
    const f: TriggerFireText = fireTextOf({ id: 't1', name: 'x' }, [event()], PROMPT, { deliveredAtMs: Date.now() })
    await createMainAgentExecutor({ broadcastCronNotification: vi.fn(async () => {}), runMainAgentWithPrompt: run as never })
      .run({ id: 't1', name: 'x', wakeMode: 'now' } as never, { type: 'main-agent', config: {} }, f.full, { fire: f })
    expect(run.mock.calls[0]![3]).toMatchObject({ fire: f })
  })
})

describe('what a host delivers itself', () => {
  it('is byte for byte what it was: always the whole prompt', () => {
    const at = Date.UTC(2026, 11, 23, 10, 0, 0)
    const text = buildTriggerMessage({ name: 'PR comments' }, { atMs: at, items: [] }, PROMPT, { deliveredAtMs: at + 1_000 })
    expect(text).toBe(`<walnut-message kind="trigger" from="Trigger: PR comments" note="fired 2026-12-23T10:00:00.000Z, 0 new items">\n${PROMPT}\n</walnut-message>`)
  })
})

describe('no server path delivers a fire past the choice', () => {
  let src: SourceSet
  beforeAll(async () => { src = await loadSources(path.resolve(__dirname, '../../..'), ['src']) })
  const callsIn = (rel: string, re: RegExp) => [...src.code(rel).matchAll(re)].length

  it('only the listed files build a check\'s fire', () => {
    const CALL = /(?<!function )\bbuildTriggerMessage\(/g
    const found = Object.fromEntries(src.filesWith(/(?<!function )\bbuildTriggerMessage\(/).map((f) => [f, callsIn(f, CALL)]))
    // A new file here delivers the whole prompt every time: build with fireTextOf and ask chooseFireText.
    expect(found).toEqual({
      // Both forms, for every delivery the server makes.
      'src/core/routines/trigger-fire-text.ts': 2,
      // The History text of a fire its host already delivered (recordHostDelivery): nothing is sent.
      'src/core/routines/trigger-events.ts': 1,
      // The host's own delivery of a fire no server claimed: it keeps no record, so it is whole.
      'src/providers/daemon-trigger-runs.ts': 1,
    })
    expect(functionBody(src.code('src/core/routines/trigger-events.ts'), 'recordHostDelivery')).toMatch(/\bbuildTriggerMessage\(/)
  })

  it('the builder is not renamed on import, and its body builder is not called around it', () => {
    expect(src.filesWith(/\bbuildTriggerMessage\s+as\b/)).toEqual([])
    expect(src.filesWith(/(?<!function )\bbuildTriggerBody\(/)).toEqual(['src/providers/trigger-envelope-core.ts'])
  })

  it('only the choice reads the short form: an executor that took it by itself would skip the check', () => {
    // Whoever handles a fire's forms is listed; none of them but the module of the choice reads `repeat`.
    const holders = src.filesWith(/\bTriggerFireText\b|\bctx\??\.fire\b|\bfireTextOf\b/)
    expect(holders).toEqual([
      'src/core/cron/types.ts', 'src/core/routines/executors/main-agent.ts', 'src/core/routines/executors/session.ts',
      'src/core/routines/trigger-events.ts', 'src/core/routines/trigger-fire-text.ts',
    ])
    // `.repeat(` is a string's; `{ repeat }` and `['repeat']` read the field as `.repeat` does.
    const READS = /\.repeat\b(?!\s*\()|\[\s*['"]repeat['"]\s*\]|\{[^{}]*\brepeat\b[^{}:]*\}\s*=/
    expect(holders.filter((f) => READS.test(src.code(f)))).toEqual(['src/core/routines/trigger-fire-text.ts'])
    // And anywhere, by the names a fire goes by.
    expect(src.filesWith(/\bfire\??\.repeat\b/)).toEqual(['src/core/routines/trigger-fire-text.ts'])
  })

  it('the delivery hands both forms to the executor, and the session executor asks before it sends', () => {
    expect(src.filesWith(/(?<!function )\bfireTextOf\(/)).toEqual(['src/core/routines/trigger-events.ts'])
    expect(functionBody(src.code('src/core/routines/trigger-events.ts'), 'fireDelivery')).toMatch(/fire: fire\.fire/)
    expect(src.filesWith(/(?<!function )\bchooseFireText\(/)).toEqual(['src/core/routines/executors/session.ts'])
    // The one send of the executor carries the chosen text.
    const sends = [...src.code('src/core/routines/executors/session.ts').matchAll(/delivery\.sendToSession\(([^,]+), ([^,]+),/g)].map((m) => m[2])
    expect(sends).toEqual(['text'])
  })
})
