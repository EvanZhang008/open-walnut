/**
 * Who hears of a leader's direction to a worker it was not on (src/core/org/direction-notice.ts),
 * and the ratchet that every way a task's note enters a session reaches it. 2026-12-08: the
 * Operations VP gave a Walnut VP's worker Main's new decision; the note was delivered by the host
 * itself, where nothing was recorded, and the worker's VP undid the allowed step by the old one.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Task } from '../../../src/core/types.js'
import { directionGist, directionLeadOf, directionNoticeText, isLeader } from '../../../src/core/org/direction-notice.js'
import { withoutChatWords } from '../../../src/core/offline-merge/words-at-rest.js'
import { waitExitCause } from '../../../src/core/task-wait-resume.js'
import { callsNamed } from '../../helpers/source-calls.js'

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({ id, title: `${id} title`, project: 'Garden', phase: 'TODO', created_at: '2026-12-08T00:00:00Z', ...extra }) as Task

describe('who hears of a direction', () => {
  const main = task('main', { org_role: 'main', title: 'Main' })
  const vp = task('vp', { org_role: 'lead', title: 'Walnut VP' })
  const ops = task('ops', { org_role: 'lead', title: 'Operations VP', project: 'Ops' })
  const worker = task('w', { parent_task_id: 'vp' })
  const sibling = task('s', { parent_task_id: 'vp' })
  const siblingKid = task('s1', { parent_task_id: 's' })
  const workerKid = task('w1', { parent_task_id: 'w' })
  const otherLead = task('o', { project: 'Ops', parent_task_id: 'ops' })
  const otherKid = task('o1', { project: 'Ops', parent_task_id: 'o' })
  const loner = task('x', { project: 'Ops' })
  const tasks = [main, vp, ops, worker, sibling, siblingKid, workerKid, otherLead, otherKid, loner]
  const lead = (from: Task, to: Task = worker, list: Task[] = tasks) => directionLeadOf(list, from, to)?.id ?? null

  it('another VP, Main, or another team\'s lead: the worker\'s parent hears', () => {
    expect(lead(ops)).toBe('vp')
    expect(lead(main)).toBe('vp')
    expect(lead(otherLead)).toBe('vp')
    // A subtask's parent is its leader, whoever leads above it.
    expect(lead(ops, workerKid)).toBe('w')
  })

  it('no news: the leader itself, its own line, the worker\'s own subtask, a sender that leads nothing', () => {
    expect(lead(vp)).toBeNull()
    expect(lead(sibling)).toBeNull() // leads s1, but inside the VP's own line: the team working
    expect(lead(workerKid)).toBeNull()
    expect(lead(loner)).toBeNull()
    expect(lead(otherKid)).toBeNull() // another team's worker that leads nothing: the team note's
    expect(lead(worker, worker)).toBeNull()
  })

  it('no one to tell: a task with no leader, a closed leader, a closed sender, Main and the VPs themselves', () => {
    expect(lead(ops, loner)).toBeNull()
    expect(lead(ops, worker, tasks.map((t) => (t.id === 'vp' ? { ...t, phase: 'COMPLETE' as const } : t)))).toBeNull()
    expect(lead({ ...ops, phase: 'COMPLETE' })).toBeNull()
    expect(lead(main, vp)).toBeNull()
    expect(lead(ops, { ...worker, plugin_only: 'p' })).toBeNull()
  })

  it('a top-level team task\'s leader is its project\'s VP, and the VP\'s team is its own', () => {
    const top = task('t')
    const teamLead = { lead: vp, team: new Set(['vp', 't', 'peer']) }
    expect(directionLeadOf([...tasks, top], ops, top, teamLead)?.id).toBe('vp')
    const peer = task('peer')
    const peerKid = task('peer1', { parent_task_id: 'peer' })
    expect(directionLeadOf([...tasks, top, peer, peerKid], peer, top, teamLead)).toBeNull()
  })

  it('a VP\'s team is every task of its projects: a top-level team lead directing the VP\'s own subtask is the team working', () => {
    const teamTop = task('tt')
    const ttKid = task('tt1', { parent_task_id: 'tt' })
    const list = [...tasks, teamTop, ttKid]
    expect(directionLeadOf(list, teamTop, worker)).toBeNull()
    // Another project the VP leads counts as its own too; Ops does not.
    const led = { ...vp, org_leads: ['Seeds'] }
    const seedLead = task('sd', { project: 'Seeds' })
    const sdKid = task('sd1', { project: 'Seeds', parent_task_id: 'sd' })
    const list2 = [...list.map((t) => (t.id === 'vp' ? led : t)), seedLead, sdKid]
    expect(directionLeadOf(list2, seedLead, worker)).toBeNull()
    expect(directionLeadOf(list2, otherLead, worker)?.id).toBe('vp')
  })

  it('a leader: Main, a VP, or a task with an open subtask', () => {
    expect(isLeader(main, tasks)).toBe(true)
    expect(isLeader(otherLead, tasks)).toBe(true)
    expect(isLeader(otherLead, tasks.map((t) => (t.id === 'o1' ? { ...t, phase: 'COMPLETE' as const } : t)))).toBe(false)
    expect(isLeader(loner, tasks)).toBe(false)
  })

  it('one line: who, the worker, when, the request, and what was said', () => {
    const text = directionNoticeText({
      from: { id: 'mab118cd-a118', title: 'Operations VP' }, to: { id: 'ab0214cd', title: 'Fence paint' },
      gist: 'Main changed the rule', requestId: 'rq-cdc6e022e63c', atMs: Date.parse('2026-12-08T04:01:16Z'),
    })
    expect(text).toBe('"Operations VP" (mab118cd-a118) gave your worker "Fence paint" (ab0214cd) direction directly, not through you, '
      + 'at 04:01 UTC, request rq-cdc6e022e63c: "Main changed the rule". Read it (task_history ab0214cd) before you direct that worker on the same matter. No reply needed.')
    expect(text).not.toContain('\n')
    expect(directionGist('', '\n  First line 中\nsecond')).toBe('First line 中')
    expect(directionGist('x'.repeat(300), '')).toHaveLength(200)
  })
})

/**
 * Every way a task's note enters a session reaches noteTeamAsk, which tells the leader. A new place
 * that builds a peer note must be named here with the way it reaches it, or the test fails.
 */
describe('every path of a task\'s note reaches the leader\'s notice', () => {
  const root = path.resolve(__dirname, '../../..')
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
  const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [])

  /** Each file that builds a peer note, and how its note reaches noteTeamAsk. */
  const KNOWN: Record<string, string> = {
    'src/core/sessions/session-send-core.ts': 'queued by sendMessageToSession: session-message-queue.ts calls noteTeamAsk',
    'src/core/sessions/send-frame.ts': 'frames a queued row inside session-message-queue.ts, which calls noteTeamAsk',
    'src/core/sessions/task-start.ts': 'a start carrying a message calls noteTeamAsk itself (tellTeam), once under way',
    'src/providers/offline-host-core.ts': 'written by deliverPeer, whose journal record carries peerOfText; offline-handover.ts calls noteTeamAsk',
    'src/replica/away-sends.ts': 'sent to the host as follower.peer, written there by deliverPeer',
  }
  const DEFINES = new Set(['src/core/peers/envelope-kit.ts', 'src/core/peers/peer-wrapper.ts'])

  it('names every file that builds a peer note', () => {
    const builders = [...walk('src')].filter((f) => !DEFINES.has(f) && /\bbuildPeerWrapper\(/.test(read(f))).sort()
    const unknown = builders.filter((f) => !KNOWN[f])
    expect(unknown, `a new place builds a peer note: make it reach noteTeamAsk (org/team-asks.ts), then name it in KNOWN`).toEqual([])
    expect(Object.keys(KNOWN).filter((f) => !builders.includes(f)), 'a KNOWN file no longer builds one: drop it').toEqual([])
  })

  it('each named way is wired', () => {
    expect(read('src/core/session-message-queue.ts')).toMatch(/noteTeamAsk\(sessionId, message, rawBody/)
    // A start tells once it is under way, under the id it got: never before the spawn, never for one that failed.
    const start = read('src/core/sessions/task-start.ts')
    expect(start).toMatch(/const tellTeam = [\s\S]{0,900}noteTeamAsk\(startedSid, words, envelope, 'peer'/)
    expect(start.match(/noteTeamAsk\(/g)).toHaveLength(1)
    expect(start).toMatch(/markTold\(ready\.claudeSessionId\);\s*tellTeam\(ready\.claudeSessionId\)/)
    expect(read('src/core/org/team-asks.ts')).toMatch(/noticeDirection\(tasks, /)
    // Parked behind a permission prompt is sent too (deliverToSession's raw enqueue).
    const send = read('src/core/sessions/session-send-core.ts')
    expect(send).toMatch(/const parked = await enqueueMessage\(/)
    expect(callsNamed(send, ['noteTeamAsk'])).toEqual(['m.noteTeamAsk(sid, opts.busText, opts.enqueueText, opts.source, parked.id)'])
    const handover = read('src/core/offline-handover.ts')
    expect(handover).toMatch(/async function tellLeaderOfNote[\s\S]*record\.peerOpen[\s\S]*noteTeamAsk\(record\.toSessionId/)
    // The delivery case applies each record through applyDelivery (then hands its thread on).
    expect(handover.slice(handover.indexOf("case 'delivery': {"), handover.indexOf("case 'op': {"))).toContain('await applyDelivery(record, offset)')
    const delivery = handover.slice(handover.indexOf('async function applyDelivery('), handover.indexOf('async function handOffOfDelivery('))
    // Whether it reopened the task or not (sessions/host-delivery.ts), the leader is told, after that.
    expect(delivery.match(/await taskMessageDelivered\([\s\S]*await tellLeaderOfNote\(record, taskId\)/g)).toHaveLength(1)
  })

  it('every delivery the host journals from a task carries its note, or says why it has none', () => {
    const src = read('src/providers/offline-host-core.ts')
    const lines = src.split('\n').map((l, i) => ({ l, i })).filter(({ l }) => /kind: 'delivery', fromSessionId/.test(l))
    // A reply (answers the worker's own ask), a person's words (no task sent them), Walnut's notice of a request.
    const why = (l: string) => /peerOfText\(/.test(l) ? 'note' : /reply: true/.test(l) ? 'reply' : /fromSessionId: ''/.test(l) ? 'person'
      : /fromSessionId: row\.toSessionId/.test(l) ? 'notice' : null
    const unread = lines.filter(({ l, i }) => !why(l) && !why(src.split('\n')[i + 1] ?? ''))
    expect(unread.map(({ i }) => `offline-host-core.ts:${i + 1}`), 'a journaled delivery that may be a task\'s note: add ...peerOfText(text)').toEqual([])
    expect(lines.length).toBeGreaterThanOrEqual(5)
  })
})

describe('what the notice leaves alone', () => {
  it('a leader\'s wait: the notice interrupts it and asks nothing, so the wait comes back', () => {
    expect(waitExitCause('session:input', 'direction-notice')).toBe('message')
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/task-wait-resume.ts'), 'utf8')
    expect(/const WORDS_ONLY_SOURCES[^\n]*'direction-notice'/.test(src)).toBe(true)
  })

  it('the conflict log keeps only the length of a host-delivered note\'s envelope and words', () => {
    const rec = { kind: 'delivery', toSessionId: 's', peerOpen: '<walnut-message kind="peer-note">', peerWords: 'secret plan \u4e2d' }
    expect(withoutChatWords(rec)).toEqual({ kind: 'delivery', toSessionId: 's', peerOpenChars: 33, peerWordsChars: 13 })
    expect(withoutChatWords({ kind: 'delivery', words: 'hi', toSessionId: 's' })).toEqual({ kind: 'delivery', wordsChars: 2, toSessionId: 's' })
  })
})
