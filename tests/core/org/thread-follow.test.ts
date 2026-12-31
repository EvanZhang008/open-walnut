/**
 * Where a thread lives (src/core/org/thread-follow.ts, threads-model.ts moveThreadOut/In): the node a
 * task works for, the pure rule that moves only a retired lead's threads (a thread is global and
 * stays where it lives), and the two steps a move writes. The routes and the real server
 * are in tests/e2e/thread-follow.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { moveTargetOf, orgNodesAbove, orgPlaces, ownerNodeOf, planThreadFollows, type FollowTask } from '../../../src/core/org/thread-follow.js'
import { handOffLine } from '../../../src/core/org/thread-handoff-line.js'
import { addMovedMessages, emptyThreads, enteredNeeds, fileMessage, mergeThreads, movedAway, moveThreadIn, moveThreadOut, normalizeThreads, setAnswers, updateThread, ThreadError, type OrgThread } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 8, 4, min)).toISOString()

const main: FollowTask = { id: 'main-1', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS', created_at: at(0) } as FollowTask
const marina: FollowTask = { id: 'lead-marina', title: 'Marina VP', org_role: 'lead', project: 'Marina', phase: 'IN_PROGRESS', created_at: at(0) } as FollowTask
const walnut: FollowTask = { id: 'lead-walnut', title: 'Walnut VP', org_role: 'lead', project: 'Walnut', org_leads: ['Walnut-Shed'], phase: 'IN_PROGRESS', created_at: at(0) } as FollowTask
const task = (id: string, extra: Partial<FollowTask>): FollowTask => ({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', ...extra }) as FollowTask

function threadListing(tasks: string[], id = 'th-aaaaaaaaaaaa'): OrgThread {
  let f = fileMessage(emptyThreads(marina.id), { text: 'what can we learn from this paper boat?', via: 'chat', at: at(1), newThreadId: id })
  f = { ...f, file: updateThread(f.file, id, { tasks, state: 'working' }, `task:${marina.id}`, at(2)).file }
  return f.file.threads[0]
}

function plan(threads: OrgThread[], tasks: FollowTask[], node: FollowTask = marina) {
  return planThreadFollows([{ node, threads }], orgPlaces([main, marina, walnut, ...tasks]))
}

describe('the node a task works for', () => {
  const p = orgPlaces([main, marina, walnut, task('w1', { parent_task_id: walnut.id }), task('w2', { parent_task_id: 'w1', project: 'Marina' }), task('p1', { project: 'Walnut-Shed' }), task('i1', { project: '' })])
  it('its nearest node above it, else its project\'s lead, else Main', () => {
    expect(ownerNodeOf(p.byId.get('w1')!, p)?.id).toBe(walnut.id)
    // The parent chain wins over the project: a worker's subtask filed in another project is still its team's.
    expect(ownerNodeOf(p.byId.get('w2')!, p)?.id).toBe(walnut.id)
    // A project the VP leads beside its own (org_leads).
    expect(ownerNodeOf(p.byId.get('p1')!, p)?.id).toBe(walnut.id)
    expect(ownerNodeOf(p.byId.get('i1')!, p)?.id).toBe(main.id)
    expect(ownerNodeOf(walnut, p)?.id).toBe(walnut.id)
  })

  // A subtask with its own Threads is a valid target: landing on the VP instead would leave no way to move the thread back.
  it('thread_move lands on a task that keeps its own Threads, else on the node of its team', () => {
    const kept = task('k1', { parent_task_id: 'w1', threads_on: true })
    const q = orgPlaces([main, marina, walnut, task('w1', { parent_task_id: walnut.id, threads_on: true }), kept, task('k2', { parent_task_id: 'k1' })])
    expect(moveTargetOf(q.byId.get('k1')!, q)?.id).toBe('k1')
    expect(moveTargetOf(q.byId.get('w1')!, q)?.id).toBe('w1')
    expect(moveTargetOf(q.byId.get('k2')!, q)?.id).toBe(walnut.id)
    expect(moveTargetOf(marina, q)?.id).toBe(marina.id)
  })
})

describe('which threads move (planThreadFollows): only a retired lead\'s, to its successor', () => {
  // Where a thread sits does not depend on its work: a hand-off or a change of team leaves it in place.
  it('a thread stays whatever its work does: a task moved to another lead\'s project, adopted, handed to another lead and finished, or another lead listed itself', () => {
    expect(plan([threadListing(['t1'])], [task('t1', { project: 'Walnut' })])).toEqual([])
    expect(plan([threadListing(['t1'])], [task('t1', { project: 'Marina', parent_task_id: 'w1' }), task('w1', { parent_task_id: walnut.id })])).toEqual([])
    expect(plan([threadListing(['t1'])], [task('t1', { parent_task_id: walnut.id, phase: 'COMPLETE', project: '' })])).toEqual([])
    expect(plan([threadListing([walnut.id])], [])).toEqual([])
    expect(plan([threadListing(['t1'])], [task('t1', { parent_task_id: marina.id, project: 'Walnut' })])).toEqual([])
    const handed = { ...threadListing(['t1']), movedFrom: { task: walnut.id, title: 'Walnut VP', at: at(3), by: 'human' as const, kind: 'work' as const } }
    expect(plan([handed], [task('t1', { project: 'Walnut' })])).toEqual([])
  })

  it('the only reason the rule moves a thread is its lead handing its project over, read from the source', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/org/thread-follow.ts'), 'utf8')
    const body = src.slice(src.indexOf('export function planThreadFollows('), src.indexOf('export function moveEnd('))
    const pushes = [...body.matchAll(/moves\.push\(\{[\s\S]*?why: ([^\n]*)/g)].map((m) => m[1])
    expect(pushes).toHaveLength(1)
    expect(pushes[0]).toContain('handed its project over to')
  })

  it('a lead whose project another VP took over hands every open thread to that VP; never to a closed one, never a closed thread', () => {
    const oldLead = { ...marina, id: 'lead-old', project: 'Walnut-Shed', phase: 'COMPLETE' } as FollowTask
    const closed = { ...threadListing(['y'], 'th-cccccccccccc'), closed: { how: 'acked' as const, at: at(3), by: 'human' as const } }
    const moves = planThreadFollows([{ node: oldLead, threads: [threadListing([]), threadListing(['x'], 'th-bbbbbbbbbbbb'), closed] }], orgPlaces([main, oldLead, walnut]))
    expect(moves.map((m) => [m.threadId, m.to.id])).toEqual([['th-aaaaaaaaaaaa', walnut.id], ['th-bbbbbbbbbbbb', walnut.id]])
    expect(moves[0].why).toContain('handed its project over to Walnut VP')
    expect(planThreadFollows([{ node: oldLead, threads: [threadListing([])] }], orgPlaces([main, oldLead, { ...walnut, phase: 'COMPLETE' } as FollowTask]))).toEqual([])
    // An open lead hands nothing on, Main never.
    expect(planThreadFollows([{ node: main, threads: [threadListing(['t1'])] }, { node: marina, threads: [threadListing(['t1'])] }], orgPlaces([main, marina, walnut, task('t1', { project: 'Walnut' })]))).toEqual([])
  })

  it('a project delegated to another VP no longer grants its former lead ownership through an old parent', () => {
    const vp = { ...walnut, org_leads: ['Marina'] };
    const made = task('t1', { parent_task_id: marina.id, project: 'Marina' });
    expect(ownerNodeOf(made, orgPlaces([main, marina, vp, made]))?.id).toBe(vp.id);
  });

  it('a duplicate same-project lead does not take work from its actual parent during handover', () => {
    const newer = { ...marina, id: 'lead-newer', created_at: at(5) };
    const made = task('t1', { parent_task_id: newer.id, project: 'Marina' });
    const places = orgPlaces([main, marina, newer, made]);
    expect(ownerNodeOf(made, places)?.id).toBe(newer.id);
    expect(orgNodesAbove(made, places)).toEqual(new Set([newer.id, main.id]));
  });

  // Older data: a quoted settle's keep is still carried and dropped by the model's own rules.
  describe('a keep an older version wrote (quoteKept)', () => {
    const kept: OrgThread = { ...threadListing(['t1']), quoteKept: { owners: 't1=lead-walnut', at: at(3) } }
    it('a merge carries the keep into the kept thread, the older one when both have one', () => {
      let f = fileMessage(emptyThreads(marina.id), { text: 'Mend the mill fence by the river path.', via: 'chat', at: at(1), newThreadId: 'th-000000000001' }).file
      f = fileMessage(f, { text: 'Paint the mill gate green before the fair.', via: 'chat', at: at(2), newThreadId: 'th-000000000002' }).file
      const keep = (id: string, k: { owners: string; at: string }) => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, quoteKept: k } : t)) })
      const older = { owners: 't1=lead-walnut', at: at(3) }
      const newer = { owners: 't2=lead-walnut', at: at(4) }
      expect(mergeThreads(keep('th-000000000002', older), 'th-000000000002', 'th-000000000001', 'agent', at(5)).thread.quoteKept).toEqual(older)
      f = keep('th-000000000001', newer)
      expect(mergeThreads(keep('th-000000000002', older), 'th-000000000002', 'th-000000000001', 'agent', at(5)).thread.quoteKept).toEqual(older)
    })
    it('a keep older than the thread\'s last move is dropped on read; one made after it stays', () => {
      const movedFrom = { task: walnut.id, title: 'Walnut VP', at: at(5), by: 'agent' as const, kind: 'work' as const }
      const read = (keptAt: string) => normalizeThreads({ ...emptyThreads(marina.id), threads: [{ ...kept, movedFrom, quoteKept: { owners: 't1=lead-walnut', at: keptAt } }] }, marina.id).threads[0]!.quoteKept
      expect(read(at(4))).toBeUndefined()
      expect(read(at(6))).toEqual({ owners: 't1=lead-walnut', at: at(6) })
    })
    it('a move clears it: the copy on the other node keeps no keep', () => {
      const moved = moveThreadIn(emptyThreads(walnut.id), kept, { task: marina.id, title: 'Marina VP' }, 'agent', at(4))
      expect(moved.thread.quoteKept).toBeUndefined()
    })
  })
})

describe('the move itself (moveThreadOut / moveThreadIn)', () => {
  const base = () => {
    let f = fileMessage(emptyThreads(marina.id), { text: 'learn from this paper boat', via: 'chat', at: at(1), newThreadId: 'th-aaaaaaaaaaaa', messageId: 'tm-aaaaaaaaaaaa' }).file
    f = setAnswers(f, new Map([['tm-aaaaaaaaaaaa', { text: 'Handed to research.', at: at(2) }]])).file
    f = updateThread(f, 'th-aaaaaaaaaaaa', { title: 'Boat lessons', ask: 'Which fold from the paper boat do we adopt first: its wide keel or its tall sail?', reply: 'The paper boat floats three laps on a wide keel and carries a tall sail; our boat has neither today.', state: 'needs', options: [{ label: 'Wide keel', detail: 'I fold the wide keel into our boat first', recommended: true }, { label: 'Tall sail', detail: 'I add the tall sail to our boat first' }], user_kind: 'user_own', user_kind_why: 'which fold to adopt first is a choice for the user', tasks: ['t1'], watch: true }, `task:${marina.id}`, at(3)).file
    return f
  }

  it('keeps the messages, the answers, state, watch and tasks; the source closes pointing at it', () => {
    const src = base()
    const out = moveThreadOut(src, 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4), 'its work is in Walnut VP\'s team')
    const gone = out.file.threads[0]
    // A close an older release knows (acked | dropped), so going back to it never reopens it here.
    expect(gone.closed).toEqual({ how: 'dropped', at: at(4), by: 'agent', told: true })
    expect(movedAway(gone)).toBe(true)
    expect(gone.movedTo).toMatchObject({ task: walnut.id, title: 'Walnut VP', why: 'its work is in Walnut VP\'s team' })
    expect(gone.watched).toBeUndefined()
    const dest = moveThreadIn(emptyThreads(walnut.id), out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(4), 'its work is in Walnut VP\'s team')
    const t = dest.file.threads[0]
    expect(t).toMatchObject({ id: 'th-aaaaaaaaaaaa', title: 'Boat lessons', state: 'needs', tasks: ['t1'], watched: expect.objectContaining({ by: `task:${marina.id}` }) })
    expect(t.messages[0]).toMatchObject({ id: 'tm-aaaaaaaaaaaa', text: 'learn from this paper boat', answer: { text: 'Handed to research.' } })
    expect(t.movedFrom).toMatchObject({ task: marina.id, title: 'Marina VP' })
    expect(t.closed).toBeUndefined()
    // A needs thread that moved in is no new entry: the phone does not buzz again for it.
    expect(enteredNeeds(emptyThreads(walnut.id), dest.file)).toEqual([])
  })

  it('a moved thread is not reopened or watched where it left, and moving it again is refused there', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    expect(() => updateThread(out.file, 'th-aaaaaaaaaaaa', { reopen: true }, 'human', at(5))).toThrow(/moved to Walnut VP/)
    expect(() => moveThreadOut(out.file, 'th-aaaaaaaaaaaa', { task: 'x', title: 'X' }, 'agent', at(5))).toThrow(ThreadError)
    // Nobody may close a thread as moved by hand: that is a move.
    expect(() => updateThread(base(), 'th-aaaaaaaaaaaa', { close: 'moved' as never }, 'human', at(5))).toThrow(/close must be one of acked, dropped/)
  })

  it('a move run again onto an open copy keeps what the copy got there and adds what the source has new', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    let dest = moveThreadIn(emptyThreads(walnut.id), out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(4)).file
    dest = fileMessage(dest, { text: 'target follow-up', via: 'follow-up', threadId: 'th-aaaaaaaaaaaa', at: at(6), messageId: 'tm-cccccccccccc' }).file
    dest = updateThread(dest, 'th-aaaaaaaaaaaa', { reply: 'Walnut VP is on it.' }, `task:${walnut.id}`, at(7)).file
    // A crash can leave the source open with a new message in it; the next pass moves it again.
    const src = fileMessage(base(), { text: 'source follow-up', via: 'follow-up', threadId: 'th-aaaaaaaaaaaa', at: at(5), messageId: 'tm-bbbbbbbbbbbb' }).file
    const again = moveThreadIn(dest, src.threads[0], { task: marina.id, title: 'Marina VP' }, 'agent', at(8))
    expect(again.prior?.reply).toBe('Walnut VP is on it.')
    const t = again.file.threads.find((x) => x.id === 'th-aaaaaaaaaaaa')!
    expect(again.file.threads).toHaveLength(1)
    expect(t.messages.map((m) => m.text)).toEqual(['learn from this paper boat', 'source follow-up', 'target follow-up'])
    expect(t.reply).toBe('Walnut VP is on it.')
  })

  it('a retried move onto a copy the user closed there keeps the close and what was written there', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    let dest = moveThreadIn(emptyThreads(walnut.id), out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(4)).file
    dest = fileMessage(dest, { text: 'target message before ack', via: 'follow-up', threadId: 'th-aaaaaaaaaaaa', at: at(5), messageId: 'tm-cccccccccccc' }).file
    dest = updateThread(dest, 'th-aaaaaaaaaaaa', { close: 'acked' }, 'human', at(6)).file
    const t = moveThreadIn(dest, base().threads[0], { task: marina.id, title: 'Marina VP' }, 'agent', at(7)).file.threads[0]
    expect(t.closed?.how).toBe('acked')
    expect(t.messages.map((m) => m.text)).toEqual(['learn from this paper boat', 'target message before ack'])
  })

  it('moving in again (a retried move, or a move back) replaces the copy there: one thread, never two', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    let dest = moveThreadIn(emptyThreads(walnut.id), out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(4)).file
    dest = moveThreadIn(dest, out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(5)).file
    expect(dest.threads).toHaveLength(1)
    // Back to Marina VP: its tombstone becomes the open thread again.
    const back = moveThreadIn(out.file, dest.threads[0], { task: walnut.id, title: 'Walnut VP' }, 'agent', at(6)).file
    expect(back.threads).toHaveLength(1)
    expect(back.threads[0].closed).toBeUndefined()
    expect(back.threads[0].movedTo).toBeUndefined()
  })

  it('messages written into the source while the copy was on its way join the copy; what the copy got meanwhile stays', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    let dest = moveThreadIn(emptyThreads(walnut.id), out.thread, { task: marina.id, title: 'Marina VP' }, 'agent', at(4)).file
    dest = fileMessage(dest, { text: 'target follow-up', via: 'follow-up', threadId: 'th-aaaaaaaaaaaa', at: at(6), messageId: 'tm-cccccccccccc' }).file
    dest = updateThread(dest, 'th-aaaaaaaaaaaa', { reply: 'Walnut VP is on it.' }, `task:${walnut.id}`, at(7)).file
    const left = fileMessage(base(), { text: 'source follow-up', via: 'follow-up', threadId: 'th-aaaaaaaaaaaa', at: at(5), messageId: 'tm-bbbbbbbbbbbb' }).file.threads[0]
    const merged = addMovedMessages(dest, left, at(8)).threads[0]
    expect(merged.messages.map((m) => m.text)).toEqual(['learn from this paper boat', 'source follow-up', 'target follow-up'])
    expect(merged.reply).toBe('Walnut VP is on it.')
    expect(merged.messages[0].answer?.text).toBe('Handed to research.')
  })

  it('a release that knows only acked and dropped reads the source closed and the copy open: one open thread, never two', () => {
    const out = moveThreadOut(base(), 'th-aaaaaaaaaaaa', { task: walnut.id, title: 'Walnut VP' }, 'agent', at(4))
    // What v0.6.x keeps of a close: acked or dropped, else it drops the close (reopening the thread).
    const oldRead = (t: OrgThread) => (t.closed && ['acked', 'dropped'].includes(t.closed.how) ? 'closed' : 'open')
    expect(normalizeThreads(JSON.parse(JSON.stringify(out.file)), marina.id).threads.map(oldRead)).toEqual(['closed'])
  })

  it('the op outcome of a hand-off says the thread lists the task: it never moved', () => {
    expect(handOffLine({ moved: [], linked: [{ id: 'th-aaaaaaaaaaaa', title: 'Boat lessons' }] }))
      .toBe('Thread th-aaaaaaaaaaaa "Boat lessons" lists this task now and is answered there. Say on its card here who has it (its hidden lines draw the card): he opens the answer from it.')
    expect(handOffLine(null)).toBe('')
  })
})
