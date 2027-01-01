/**
 * A rewind of a session its host runs and judges is carried out by that host
 * (docs/plan/one-service-every-host.md, phase 2; src/core/sessions/session-rewind.ts), every piece a
 * real process: the cluster of tests/helpers/host-judge-cluster.ts with the switch on at both ends,
 * the CLI the cluster's mock, run on the host by its service's runtime.
 *
 * What a rewind writes of the session is the host's: the cut its history is filtered by
 * (`inPlaceRewinds`) and the point its next CLI resumes at (`pendingResumeSessionAt`) are host fields
 * of the row (sessions/session-row-owner.ts). 2026-12-23: the leader ran the rewind itself, its write
 * of both fields was left out as another server's, and the rewind answered `rewound` with nothing
 * rewound: the message still in the history, the CLI back at the abandoned turn.
 *
 *   R1 in place   three turns, then a rewind to the third ask: it answers `rewound` with the ask's
 *                 words; the history right after holds neither the ask nor its answer; the cut is on
 *                 the host's row and on the Mac's copy; the CLI came back at the row before the ask
 *   R2 goes on    the next turn is answered after turn two, on the transcript too; the cut turn stays
 *                 gone on a read that asks the host again
 *   R3 a copy     a rewind into a copy, to the second ask: the copy is a session of the host's, whose
 *                 own row says where it went back to (the line its CLI resumes at and the row its
 *                 inherited history ends at: `rewoundAtMessageUuid`, `rewoundAtRowId`, host fields
 *                 too); its history ends before the ask, before its first turn (read from its
 *                 source, cut at that row) and after it; the source keeps its own
 *   R6 a copy of  a copy made of a copy that ran turns of its own: before its first turn and after, its
 *      a copy     history is what both rewinds kept, each row once (sessions/fork-prefix.ts inheritedRows)
 *   R7 a task     a copy of a session whose task is not on the host yet (its copy follows a new task by
 *      not here   seconds, held here; the task is one the Mac keeps local, which goes to the host it runs on
 *                 like any other), so the host cannot read whether its conversation may be copied: the
 *                 copy's start goes on the Mac's word; its CLI is ended before its first line, and its
 *                 first message forks it again from its source, for which the host asks the Mac over its
 *                 link (sessions/copy-scope.ts). 2026-12-23: with nobody to ask, that message waited for good
 *   R5 local      the same in-place rewind on a session of the Mac's own machine (the Mac runs and
 *                 judges it): the same history, step by step, as R1 and R2 read
 *   R4 legacy     the same in-place rewind on a session the Mac runs on the host's daemon (the switch
 *                 off, so it runs last): the same again
 * After each: the Mac left no field of a rewind out of a write as another server's, and aimed no
 * session command at the host's daemon for a session the host judges.
 *
 * R5 and R1 are the `rewind` row of tests/core/session-channel/session-features-every-connection.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, waitFor } from '../helpers/replica-cluster.js'
import { writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, type HostJudgeCluster, type ProbeEvent } from '../helpers/host-judge-cluster.js'
import { hostJudgeSteps } from '../helpers/host-judge-steps.js'

const RUN = !!BUN && process.platform !== 'win32'
/** The log line of a write that named a field its server does not own (session-tracker.ts). */
const LEFT_OUT = 'session write left out fields another server owns'
/** The fields of the row a rewind writes: each the host's on a session it judges (sessions/session-row-owner.ts). */
const REWIND_FIELDS = /inPlaceRewinds|pendingResumeSessionAt|rewoundAtMessageUuid/

/** The task the Mac keeps local (R7): the copy of a host other people use (`shared_hosts`) never holds it. */
const KEPT_TITLE = 'Kept copy words'

interface Row { role: string; text?: string; msgId?: string }

describe.skipIf(!RUN)('a rewind of a host-judged session is carried out by its host, every piece a real process', () => {
  let h: HostJudgeCluster
  let hostCwd = ''
  let logMark: number[] = []
  const steps = hostJudgeSteps(() => h)

  const hostRow = async (s: string): Promise<Record<string, any> | null> => (await h.host(`/row?sid=${s}`)).row ?? null
  const answered = async (s: string, text: string, source?: string) => {
    await waitFor(async () => {
      const events = ((await h.mac(`/events?sid=${s}`)) as ProbeEvent[]).filter((e) => !source || e.source === source)
      return events.find((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes(`echo: ${text}`)) ?? null
    }, 120_000, `the answer to ${text} on the Mac`).catch(steps.fail)
    await waitFor(async () => (await steps.macRow(s))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch(steps.fail)
  }
  /** The history the console's open reads, as `role: words` of each row that has words. */
  const history = async (s: string): Promise<{ rows: Row[]; words: string[] }> => {
    const r = await h.c.mac('GET', `/api/sessions/${s}/history?tail=400&turns=10`)
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200)
    const rows = (r.json.messages as Row[]).filter((m) => m.text?.trim())
    const mark = (t: string) => /(echo: ROUND \w+|ROUND \w+)/.exec(t)?.[1] ?? t.slice(0, 40)
    return { rows, words: rows.map((m) => `${m.role}: ${mark(m.text!)}`) }
  }
  const turn = (word: string) => [`user: ROUND ${word}`, `assistant: echo: ROUND ${word}`]
  const askOf = (rows: Row[], word: string) => rows.filter((m) => m.role === 'user' && m.msgId && m.text!.includes(`ROUND ${word}`)).at(-1)

  function findFile(dir: string, name: string): string | null {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { const f = findFile(p, name); if (f) return f } else if (e.name === name) return p
    }
    return null
  }
  /** The session's transcript as its CLI wrote it: under the host's home, or the Mac's for a session of its own. */
  const transcript = (s: string): Array<Record<string, any>> => {
    const file = findFile(path.join(h.c.base, 'hh'), `${s}.jsonl`) ?? findFile(path.join(h.c.base, 'mh'), `${s}.jsonl`)
    if (!file) throw new Error(`no transcript of ${s} on the host or the Mac`)
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>)
  }
  const lineOf = (s: string, uuid: string) => transcript(s).find((l) => l.uuid === uuid)

  /** A session answered once: on the host (the default), or on the Mac's own machine; of a new task, or of `ofTask`. */
  async function startSession(title: string, word: string, where: 'host' | 'mac' = 'host', ofTask?: string): Promise<{ taskId: string; sid: string }> {
    let taskId = ofTask ?? ''
    if (!taskId) {
      const t = await h.c.mac('POST', '/api/tasks', { title, project: 'Acme' })
      expect(t.status, JSON.stringify(t.json)).toBe(201)
      taskId = t.json.task.id as string
    }
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { ...(where === 'host' ? { host: HOST_KEY, cwd: hostCwd } : {}), mode: 'bypass', message: `ROUND ${word}` })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const sid = st.json.sessionId as string
    await answered(sid, `ROUND ${word}`)
    return { taskId, sid }
  }
  async function threeTurns(title: string, where: 'host' | 'mac' = 'host'): Promise<{ taskId: string; sid: string }> {
    const s = await startSession(title, 'one', where)
    for (const word of ['two', 'three']) {
      await steps.send(s.sid, `ROUND ${word}`)
      await answered(s.sid, `ROUND ${word}`)
    }
    expect((await history(s.sid)).words).toEqual([...turn('one'), ...turn('two'), ...turn('three')])
    return s
  }
  /** Rewinds `sid` to its third ask in place: the answer, and the transcript row its CLI must resume at. */
  async function rewindThird(sid: string): Promise<{ anchor: string; ask: Row }> {
    const ask = askOf((await history(sid)).rows, 'three')
    expect(ask?.msgId, 'the third ask has its transcript id').toBeTruthy()
    const anchor = lineOf(sid, ask!.msgId!)?.parentUuid as string
    expect(anchor, 'the row before the third ask').toBeTruthy()
    const r = await h.c.mac('POST', `/api/sessions/${sid}/rewind`, { message_uuid: ask!.msgId })
    expect(r.status, steps.say(JSON.stringify(r.json))).toBe(200)
    expect(r.json).toMatchObject({ status: 'rewound', mode: 'in-place', sessionId: sid })
    expect(String(r.json.restoredPrompt ?? '')).toContain('ROUND three')
    return { anchor, ask: ask! }
  }
  /** What R1 and R2 read of an in-place rewind, on either path. */
  async function rewoundInPlace(sid: string, rowOf: (s: string) => Promise<Record<string, any> | null>): Promise<void> {
    const { anchor } = await rewindThird(sid)
    // Right after the answer, with no wait: the ask and its answer are gone.
    expect((await history(sid)).words, steps.say('the history right after the rewind')).toEqual([...turn('one'), ...turn('two')])
    // The cut is on the row of the server that runs the session, and on the Mac's.
    await waitFor(async () => (await rowOf(sid))?.inPlaceRewinds?.length === 1, 30_000, 'the cut on the row of the server that runs it').catch(steps.fail)
    expect((await rowOf(sid))!.inPlaceRewinds[0]).toMatchObject({ uuid: anchor })
    await waitFor(async () => (await steps.macRow(sid))?.inPlaceRewinds?.length === 1, 30_000, 'the cut on the Mac\'s row').catch(steps.fail)
    // The CLI came back at the row before the ask.
    await waitFor(() => steps.cliArgs(sid)?.includes(`--resume-session-at ${anchor}`) ?? false, 60_000, 'the CLI back at the row before the ask').catch(steps.fail)
    // The next turn goes on from there, on the transcript and in the history.
    await steps.send(sid, 'ROUND four')
    await answered(sid, 'ROUND four')
    const four = askOf((await history(sid)).rows, 'four')
    expect(lineOf(sid, four!.msgId!)?.parentUuid, 'the new turn hangs off the row before the cut ask').toBe(anchor)
    expect((await history(sid)).words).toEqual([...turn('one'), ...turn('two'), ...turn('four')])
    // A read that asks again (the reply's answer of moments ago no longer stands): the same.
    await new Promise((r) => setTimeout(r, 2_600))
    expect((await history(sid)).words).toEqual([...turn('one'), ...turn('two'), ...turn('four')])
    // The resume point is spent with the first turn after it: a later resume is a plain one.
    await waitFor(async () => !(await rowOf(sid))?.pendingResumeSessionAt, 30_000, 'the resume point spent').catch(steps.fail)
  }
  /** What both servers logged of `sids` (a failed wait's own evidence: the tails `steps.fail` shows are other sessions' by then). */
  const about = (...sids: string[]): string => {
    const of = (text: string) => text.split('\n').filter((l) => sids.some((s) => l.includes(s))).slice(-70).map((l) => l.slice(0, 700)).join('\n')
    return `--- the Mac, of ${sids.join(', ')} ---\n${of(h.macLogSince(logMark))}\n--- the host ---\n${of(`${hostServerLog()}\n${hostServiceLog()}`)}`
  }
  /** What the runtime in the host's service wrote (its CLI processes): its files are under the cluster's `hd`. */
  const hostServiceLog = (): string => {
    try {
      const dir = path.join(h.c.base, 'hd')
      return fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n)).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n')
    } catch { return '' }
  }
  /** The host server's own log (its run dir, JSON lines), whole: what it decided of a session, a copy's start included. */
  const hostServerLog = (): string => {
    try {
      const run = path.join(path.dirname(h.c.replicaData), 'run')
      return fs.readdirSync(run).filter((n) => /^open-walnut-.*\.log$/.test(n)).sort().map((n) => fs.readFileSync(path.join(run, n), 'utf8')).join('')
    } catch { return '' }
  }
  /** What each server's row says of `sid`: a start that failed says why there, in no log line. */
  const rowsOf = async (sid: string): Promise<string> => {
    const said = (row: Record<string, any> | null | undefined) => JSON.stringify(row && { judge: row.judge, host: row.host, pid: row.pid, process_status: row.process_status, status_reason: row.status_reason, errorMessage: row.errorMessage })
    return `the Mac's row of ${sid}: ${said(await steps.macRow(sid).catch(() => null))}\nthe host's row of it: ${said(await hostRow(sid).catch(() => null))}`
  }
  const failAbout = (...sids: string[]) => async (err: unknown): Promise<never> => { throw new Error(`${String(err)}\n${await rowsOf(sids[0]!)}\n${about(...sids)}`) }
  /** The Mac's writes since the mark that left a rewind's field out as another server's: none, once the host carries the rewind out. */
  const leftOutOfRewind = (): string[] => h.macLogSince(logMark).split('\n').filter((l) => l.includes(LEFT_OUT) && REWIND_FIELDS.test(l))
  /** The Mac left no field of a rewind out of a write since the mark, and aimed no command at the host's daemon for `sids`. */
  async function hostDidIt(...sids: string[]): Promise<void> {
    expect(leftOutOfRewind()).toEqual([])
    for (const s of sids) {
      const c = await h.mac(`/session-cmds?sid=${s}`)
      expect(c, JSON.stringify(c)).toEqual({ aimed: {}, refusals: {} })
    }
  }

  beforeAll(async () => {
    // A task held from its birth, for R7: a project that syncs nowhere holds no task by itself (task-manager.ts makeTaskLocal).
    h = await startHostJudgeCluster({
      macConfigExtra: ['shared_hosts:', '  devbox: true'],
      macBootExtra: `
const keptTask = (await tm.addTask({ title: '${KEPT_TITLE}', project: 'Acme' })).task
await tm.setTaskSyncHold(keptTask.id, { state: 'chosen', by: 'user', target: 'tracker', reason: 'Kept local when it was created', at: new Date().toISOString() })
`,
    })
    process.stdout.write(`host-judged-session-rewind-e2e: cluster at ${h.c.base}\n`)
    hostCwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
    await waitFor(async () => (await h.mac(`/daemon-link?host=${HOST_KEY}`)).connected === true, 120_000, 'the Mac\'s daemon link to the host')
    logMark = h.macLogMark()
  }, 900_000)

  afterEach(({ task }) => {
    if (h && (task.result?.state === 'fail' || process.env.HOST_JUDGED_KEEP_LOGS === '1')) process.stdout.write(`host-judged-rewind: logs at ${writeClusterLogs(h.c, 'host-judged-rewind')}\n`)
  })
  afterAll(async () => { await h?.stop() }, 120_000)

  let first = ''

  it('R1, R2: an in-place rewind takes the ask out at once, on the host\'s row, and the session goes on before it', async () => {
    const s = await threeTurns('Host judged rewind')
    first = s.sid
    expect(await h.mac(`/judge?sid=${s.sid}`)).toEqual({ judge: 'host', host: HOST_KEY })
    await rewoundInPlace(s.sid, hostRow)
    await hostDidIt(s.sid)
  }, 600_000)

  it('R3: a rewind into a copy starts a session of the host\'s that ends before the ask, and leaves the source its own', async () => {
    const s = await threeTurns('Host judged rewind into a copy')
    const before = (await history(s.sid)).words
    // The second ask: four rows go, more than a copy's own transcript can hide by holding its start.
    const ask = askOf((await history(s.sid)).rows, 'two')
    const anchor = lineOf(s.sid, ask!.msgId!)?.parentUuid as string
    expect(anchor, 'the row before the second ask').toBeTruthy()
    const r = await h.c.mac('POST', `/api/sessions/${s.sid}/rewind`, { message_uuid: ask!.msgId, mode: 'fork', keep_source: true })
    expect(r.status, steps.say(JSON.stringify(r.json))).toBe(200)
    expect(r.json).toMatchObject({ status: 'rewound', mode: 'fork', sourceSessionId: s.sid })
    expect(String(r.json.restoredPrompt ?? '')).toContain('ROUND two')
    const copy = r.json.sessionId as string
    expect(copy).not.toBe(s.sid)
    await waitFor(async () => (await h.mac(`/judge?sid=${copy}`)).judge === 'host', 150_000, 'the copy to be the host\'s').catch(failAbout(copy, s.sid, r.json.taskId as string))
    // The host's own row of the copy says where it went back to, and so does the Mac's once that row is here (its pid is the host's word):
    // the line its CLI resumes at, and the row of the source's history that line belongs to (the first answer's, named by its API id).
    const answerOne = (await history(s.sid)).rows.find((row) => row.role === 'assistant' && row.text?.includes('ROUND one'))
    expect(answerOne?.msgId, 'the row of the first answer').toMatch(/^msg_/)
    const wentBackTo = (row: Record<string, any> | null | undefined) => row?.rewoundAtMessageUuid === anchor && row?.rewoundAtRowId === answerOne!.msgId
    await waitFor(async () => wentBackTo(await hostRow(copy)), 60_000, 'the rewind point on the host\'s row of the copy').catch(failAbout(copy))
    await waitFor(async () => { const row = await steps.macRow(copy); return !!row?.pid && wentBackTo(row) }, 60_000, 'the rewind point on the Mac\'s row of the copy, with the host\'s row here').catch(failAbout(copy))
    // Before its first turn the copy has no transcript of its own: its history is its source's, up to the row before the ask.
    expect((await history(copy)).words, steps.say('the copy\'s history before its first turn')).toEqual(turn('one'))
    await steps.send(copy, 'ROUND four')
    await answered(copy, 'ROUND four')
    expect((await history(copy)).words, steps.say('the copy\'s history')).toEqual([...turn('one'), ...turn('four')])
    const four = askOf((await history(copy)).rows, 'four')
    expect(lineOf(copy, four!.msgId!)?.parentUuid, 'the copy\'s first turn hangs off the row before the ask').toBe(anchor)
    expect((await history(s.sid)).words).toEqual(before)
    await hostDidIt(s.sid, copy)
    // Which read let the copy start on the host, said for the record (either is right): its own
    // read of the source's task, or the leader's where the host's copy of that task was not there yet.
    const byLeader = hostServerLog().split('\n').some((l) => l.includes('the leader that handed the start read it as shared') && l.includes(s.sid))
    process.stdout.write(`host-judged-session-rewind-e2e: the copy of ${s.sid} started on the host by ${byLeader ? 'the leader\'s read of its source\'s scope (the host could not read it yet)' : 'the host\'s own read of its source\'s scope'}\n`)
  }, 600_000)

  it('R6: a copy of a copy shows what both rewinds kept, each row once, before its first turn and after', async () => {
    // 2026-12-23: a copy's ancestors were laid end to end, whole, and only its own rewind cut them. Until its first
    // turn a copy of a copy showed its source twice, with the turns the first rewind had taken back.
    const s = await threeTurns('Host judged copy of a copy')
    const copyAt = async (sid: string, word: string): Promise<string> => {
      const ask = askOf((await history(sid)).rows, word)
      expect(ask?.msgId, `the ask ROUND ${word} has its transcript id`).toBeTruthy()
      const r = await h.c.mac('POST', `/api/sessions/${sid}/rewind`, { message_uuid: ask!.msgId, mode: 'fork', keep_source: true })
      expect(r.status, steps.say(JSON.stringify(r.json))).toBe(200)
      const copy = r.json.sessionId as string
      await waitFor(async () => (await h.mac(`/judge?sid=${copy}`)).judge === 'host', 150_000, 'the copy to be the host\'s').catch(failAbout(copy, sid))
      await waitFor(async () => { const row = await steps.macRow(copy); return !!row?.pid && !!row?.rewoundAtRowId }, 60_000, 'the Mac\'s row of the copy, with the host\'s row here').catch(failAbout(copy))
      return copy
    }
    const copyA = await copyAt(s.sid, 'three')
    expect((await history(copyA)).words, steps.say('the first copy before its first turn')).toEqual([...turn('one'), ...turn('two')])
    for (const word of ['four', 'five']) {
      await steps.send(copyA, `ROUND ${word}`)
      await answered(copyA, `ROUND ${word}`)
    }
    expect((await history(copyA)).words).toEqual([...turn('one'), ...turn('two'), ...turn('four'), ...turn('five')])
    const copyB = await copyAt(copyA, 'five')
    expect((await history(copyB)).words, steps.say('the copy of the copy before its first turn')).toEqual([...turn('one'), ...turn('two'), ...turn('four')])
    await steps.send(copyB, 'ROUND six')
    await answered(copyB, 'ROUND six')
    expect((await history(copyB)).words, steps.say('the copy of the copy')).toEqual([...turn('one'), ...turn('two'), ...turn('four'), ...turn('six')])
    await hostDidIt(s.sid, copyA, copyB)
  }, 900_000)

  it('R7: a copy of a session whose task is not on its host yet, its CLI ended before its first line, takes its first message on the Mac\'s word', async () => {
    expect((await h.mac('/hold-task-copy?on=1')).targets, 'the host the tasks copy is held from').toBe(1)
    const tasks = await h.c.mac('GET', '/api/tasks')
    const kept = ((Array.isArray(tasks.json) ? tasks.json : tasks.json?.tasks ?? []) as Array<{ id: string; title: string }>).find((t) => t.title === KEPT_TITLE)?.id
    expect(kept, 'the task the Mac keeps local').toBeTruthy()
    const offHost = async (): Promise<void> => {
      expect((await h.c.mac('GET', `/api/v1/tasks/${kept}`)).json.task?.sync_hold?.state).toBe('chosen')
      expect(await h.host(`/task?id=${kept}`)).toMatchObject({ phase: null })
    }
    await offHost()
    const s = await startSession(KEPT_TITLE, 'one', 'host', kept)
    await steps.send(s.sid, 'ROUND two')
    await answered(s.sid, 'ROUND two')
    const ask = askOf((await history(s.sid)).rows, 'two')
    expect(ask?.msgId, 'the second ask has its transcript id').toBeTruthy()
    const r = await h.c.mac('POST', `/api/sessions/${s.sid}/rewind`, { message_uuid: ask!.msgId, mode: 'fork', keep_source: true })
    expect(r.status, steps.say(JSON.stringify(r.json))).toBe(200)
    const copy = r.json.sessionId as string
    await waitFor(async () => (await h.mac(`/judge?sid=${copy}`)).judge === 'host', 150_000, 'the copy to be the host\'s').catch(failAbout(copy, s.sid))
    await waitFor(async () => !!(await steps.macRow(copy))?.pid, 60_000, 'the copy\'s CLI, waiting for its first message').catch(failAbout(copy, s.sid))
    // Its CLI ends before its first line: it wrote no conversation of its own, so its first message
    // forks it again from its source. No start carries the Mac's word this time: the host asks for it.
    await steps.stop(copy)
    await steps.send(copy, 'ROUND three')
    await waitFor(async () => {
      const events = (await h.mac(`/events?sid=${copy}`)) as ProbeEvent[]
      return events.find((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes('echo: ROUND three')) ?? null
    }, 120_000, 'the answer to the copy\'s first message').catch(failAbout(copy, s.sid))
    expect((await history(copy)).words, steps.say('the copy\'s history')).toEqual([...turn('one'), ...turn('three')])
    // A server writes its log file every 2 s (logging/logger.ts), and the mock CLI answers sooner: the line is
    // waited for. Read once, right after the answer, it was not in the file yet about every other run (2026-12-24).
    const asked = (): boolean => hostServerLog().split('\n').some((l) => l.includes('the leader, asked, read it as shared') && l.includes(s.sid))
    await waitFor(async () => asked(), 30_000, 'the host\'s log line of its ask to the Mac whether the conversation may be copied').catch(failAbout(copy, s.sid))
    await offHost()
    expect((await h.mac('/hold-task-copy')).refused, 'rounds of the tasks copy held back').toBeGreaterThan(0)
    await hostDidIt(s.sid, copy)
    // Let go, the kept task is on the host its sessions run on, and the host reads it itself (host-private.ts keptOn).
    await h.mac('/hold-task-copy?on=0')
    await waitFor(async () => (await h.host(`/task?id=${kept}`)).phase !== null, 60_000, 'the kept task on the host it runs on').catch(failAbout(s.sid))
  }, 600_000)

  it('R5: the same rewind on a session of the Mac\'s own machine reads the same', async () => {
    const s = await threeTurns('Rewind on the Mac itself', 'mac')
    expect(await h.mac(`/judge?sid=${s.sid}`)).toEqual({ judge: 'here', host: null })
    await rewoundInPlace(s.sid, steps.macRow)
    expect(leftOutOfRewind()).toEqual([])
  }, 600_000)

  it('R4: the same rewind on a session the Mac runs on the host\'s daemon reads the same', async () => {
    await steps.setSwitch(false)
    const sid = await steps.startLegacy('Legacy rewind', 'ROUND one', hostCwd)
    await waitFor(async () => (await steps.macRow(sid))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch(steps.fail)
    for (const word of ['two', 'three']) {
      await steps.send(sid, `ROUND ${word}`)
      await answered(sid, `ROUND ${word}`)
    }
    expect((await history(sid)).words).toEqual([...turn('one'), ...turn('two'), ...turn('three')])
    await rewoundInPlace(sid, steps.macRow)
    // The first session is still the host's, and its cut still holds.
    expect((await history(first)).words).toEqual([...turn('one'), ...turn('two'), ...turn('four')])
    expect(leftOutOfRewind()).toEqual([])
  }, 600_000)
})
