/**
 * One matter, one card (experiment threads_card_check, its own switch): the one function that reads a card being
 * made against the open cards of its matter (same, different, unsure, no answer in time, no card to
 * read), which cards it reads, the earlier result kept under a decision asked on a card, and the
 * new-decision rule. Invented garden data (the merge's carry: thread-one-matter-merge.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { marked } from 'marked'
import { matterCandidates, mergedSubjectOf, resetOneMatterForTests, sameMatter, MATTER_PAIRS, MATTER_READ_PAIRS } from '../../../src/core/org/thread-one-matter-check.js'
import { earlierResultOf, setCardCheck, setOneMatter, takesNewCard, withEarlier, withoutEarlier, EARLIER_MAX } from '../../../src/core/org/thread-one-matter.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { returnLack } from '../../../src/core/org/thread-return.js'
import { updateThread, THREAD_REPLY_MAX, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { TreeThreads } from '../../../src/core/org/thread-same-subject.js'
import { never } from '../../helpers/wall-clock-cures.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const card = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Card ${id}`, state: 'answered', createdAt: at(10 * H), updatedAt: at(H), reply: 'The greenhouse vents open again since the new motor went in.', replyAt: at(H),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(10 * H), text: 'The vents stay shut at noon.', via: 'chat', answer: { text: 'The motor was replaced.', at: at(9 * H) } }], ...extra,
} as OrgThread)
const NODE = 'node-garden'
const tree = (threads: OrgThread[], below: Array<{ id: string; threads: OrgThread[] }> = []): TreeThreads[] =>
  [{ task: { id: NODE, title: 'Garden lead' }, threads }, ...below.map((b) => ({ task: { id: b.id, title: `Task ${b.id}` }, threads: b.threads, below: true }))]
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const NEW = { title: 'Greenhouse vents shut', reply: 'The vent motor is replaced; they open at noon again.', state: 'answered' as const }

afterEach(() => { setAuditReadOverride('matter', null); setOneMatter(false); setCardCheck(false); resetOneMatterForTests() })

describe('the one function', () => {
  it('same: names the open card the model read as this matter, with its reason', async () => {
    setAuditReadOverride('matter', async () => '1 SAME: both are the greenhouse vent motor')
    const v = await sameMatter(NODE, NEW, { tree: tree([card('th-a1')]), now: NOW })
    expect(v.kind).toBe('same')
    if (v.kind === 'same') { expect(v.card.id).toBe('th-a1'); expect(v.reason).toContain('vent motor'); expect(v.judged).toHaveLength(1) }
  })
  it('different and unsure never read as the same card', async () => {
    setAuditReadOverride('matter', async () => '1 DIFFERENT: compost is another matter\n2 UNSURE: maybe')
    const v = await sameMatter(NODE, NEW, { tree: tree([card('th-b1'), card('th-b2')]), now: NOW })
    expect(v.kind).toBe('apart')
    if (v.kind === 'apart') expect(v.judged.map((j) => j.verdict).sort()).toEqual(['different', 'unsure'])
  })
  it('no answer within the deadline: unread, and the card is made as before', async () => {
    // The model never answers: only the deadline can end the read.
    setAuditReadOverride('matter', () => never<string>())
    const v = await sameMatter(NODE, NEW, { tree: tree([card('th-c1')]), now: NOW, deadlineMs: 50 })
    expect(v).toEqual({ kind: 'unread', why: 'no_answer' })
  })
  it('a failed call or an answer with no verdict reads unread too', async () => {
    setAuditReadOverride('matter', async () => { throw new Error('model down') })
    expect((await sameMatter(NODE, NEW, { tree: tree([card('th-d1')]), now: NOW })).kind).toBe('unread')
    resetOneMatterForTests()
    setAuditReadOverride('matter', async () => 'I cannot tell.')
    expect((await sameMatter(NODE, NEW, { tree: tree([card('th-d1')]), now: NOW })).kind).toBe('unread')
  })
  it('no card that could take it: no call', async () => {
    let called = 0
    setAuditReadOverride('matter', async () => { called++; return '1 SAME: x' })
    expect(await sameMatter(NODE, NEW, { tree: tree([card('th-e1', { state: 'needs' })]), now: NOW })).toEqual({ kind: 'unread', why: 'no_cards' })
    expect(called).toBe(0)
  })
  it('the same card read twice in one making costs one call', async () => {
    let called = 0
    setAuditReadOverride('matter', async () => { called++; return '1 DIFFERENT: no' })
    const t = tree([card('th-f1')])
    await sameMatter(NODE, NEW, { tree: t, now: NOW })
    await sameMatter(NODE, NEW, { tree: t, now: NOW + 1000 })
    expect(called).toBe(1)
  })
})

describe('more cards than one call reads', () => {
  // 2026-12-17: one call for sixteen pairs was cut at its token cap every time, and the last pairs got no verdict.
  const many = Array.from({ length: MATTER_PAIRS }, (_, i) => card(`th-m${String(i).padStart(2, '0')}`, { title: `Bed ${i} seed order`, updatedAt: at((i + 1) * H) }))
  const pairsIn = (input: string) => input.split('\n').filter((l) => /^\d+\. A: /.test(l)).length
  const lines = (n: number, same?: number) => Array.from({ length: n }, (_, i) => `${i + 1} ${i + 1 === same ? 'SAME: the same seed order' : 'DIFFERENT: another bed'}`).join('\n')

  it('are read by calls side by side, each of at most MATTER_READ_PAIRS pairs numbered from 1; a card of a later call read as the same is the one named', async () => {
    const sizes: number[] = []
    setAuditReadOverride('matter', async (input) => {
      const n = pairsIn(input)
      sizes.push(n)
      // The call that holds the eleventh card (th-m10) says its third pair is the same.
      return lines(n, input.includes('Bed 10 seed order') ? 3 : undefined)
    })
    const v = await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })
    expect(sizes).toEqual([MATTER_READ_PAIRS, MATTER_PAIRS - MATTER_READ_PAIRS])
    expect(v.kind).toBe('same')
    if (v.kind === 'same') { expect(v.card.id).toBe('th-m10'); expect(v.judged).toHaveLength(MATTER_PAIRS) }
  })

  it('a call with no answer leaves only its own pairs unjudged: the verdicts of the others stand', async () => {
    setAuditReadOverride('matter', async (input) => {
      if (input.includes('Bed 10 seed order')) throw new Error('the read timed out')
      return lines(pairsIn(input), 2)
    })
    const v = await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })
    expect(v.kind).toBe('same')
    if (v.kind === 'same') { expect(v.card.id).toBe('th-m01'); expect(v.judged).toHaveLength(MATTER_READ_PAIRS); expect(v.unjudged).toBe(MATTER_PAIRS - MATTER_READ_PAIRS) }
    // And with every call failing: unread, the card is made as before.
    resetOneMatterForTests()
    setAuditReadOverride('matter', async () => { throw new Error('model down') })
    expect(await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })).toEqual({ kind: 'unread', why: 'no_answer' })
  })

  it('a check that left cards unjudged reads "apart" only of the ones judged: it is not kept', async () => {
    let calls = 0
    let fail = true
    setAuditReadOverride('matter', async (input) => {
      calls++
      if (fail && input.includes('Bed 10 seed order')) throw new Error('the read timed out')
      return lines(pairsIn(input))
    })
    const half = await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })
    expect(half).toMatchObject({ kind: 'apart', unjudged: MATTER_PAIRS - MATTER_READ_PAIRS })
    // The same card made again is read again (two calls more), and a whole check is kept (no call more).
    fail = false
    const whole = await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })
    expect(calls).toBe(4)
    expect(whole.kind).toBe('apart')
    expect(whole).not.toHaveProperty('unjudged')
    await sameMatter(NODE, NEW, { tree: tree(many), now: NOW })
    expect(calls).toBe(4)
  })

  it('MATTER_READ_PAIRS or fewer cards are one call, as before', async () => {
    let calls = 0
    setAuditReadOverride('matter', async (input) => { calls++; return lines(pairsIn(input)) })
    const v = await sameMatter(NODE, NEW, { tree: tree(many.slice(0, MATTER_READ_PAIRS)), now: NOW })
    expect(calls).toBe(1)
    expect(v.kind).toBe('apart')
  })
})

describe('which cards it reads', () => {
  it('only cards that could take it: never a decision waiting on him, a letter, a Board choice, a task\'s ask, a closed or moved card, or one it replaces', () => {
    expect(takesNewCard(card('th-g1'))).toBe(true)
    expect(takesNewCard(card('th-g2', { state: 'needs' }))).toBe(false)
    expect(takesNewCard(card('th-g3', { letter: { id: 'lt-1' } as OrgThread['letter'] }))).toBe(false)
    expect(takesNewCard(card('th-g4', { reportAsk: { id: 'd-1', at: at(H) } }))).toBe(false)
    expect(takesNewCard(card('th-g5', { closed: { at: at(H), by: 'human', how: 'acked' } as OrgThread['closed'] }))).toBe(false)
    expect(takesNewCard(card('th-g6'), { supersedes: ['th-g6'] })).toBe(false)
    expect(takesNewCard(card('th-g7', { was: ['th-old'] }), { supersedes: ['th-old'] })).toBe(false)
  })
  it('never the thread the new card opens under (its branch_of), by its id now or one it had', () => {
    expect(takesNewCard(card('th-g8'), { under: ['th-g8'] })).toBe(false)
    expect(takesNewCard(card('th-g9', { was: ['th-before'] }), { under: ['th-before'] })).toBe(false)
    expect(takesNewCard(card('th-g10'), { under: ['th-other'] })).toBe(true)
  })
  it('a branch is not read against its parent, nor against the parent its parent hangs under; its siblings are read', () => {
    const by = { by: 'agent' as const, at: at(H), via: 'said' as const }
    const own = [card('th-root', { title: 'Greenhouse vents' }), card('th-mid', { title: 'Vent motor', branchOf: { id: 'th-root', ...by } as OrgThread['branchOf'] }), card('th-sib', { title: 'Vent timer', branchOf: { id: 'th-root', ...by } as OrgThread['branchOf'] })]
    expect(matterCandidates(NODE, tree(own), NEW, NOW).map((s) => s.thread.id).sort()).toEqual(['th-mid', 'th-root', 'th-sib'])
    expect(matterCandidates(NODE, tree(own), { ...NEW, opensUnder: 'th-root' }, NOW).map((s) => s.thread.id).sort()).toEqual(['th-mid', 'th-sib'])
    expect(matterCandidates(NODE, tree(own), { ...NEW, opensUnder: 'th-mid' }, NOW).map((s) => s.thread.id)).toEqual(['th-sib'])
  })
  /**
   * The two doors never point at each other (2026-12-02, production: thread_update refused a new
   * decision on a card that had asked before and named thread_create; thread_create's check then
   * named that same card; the node passed decision "same" to get through). Every shape of a card
   * that thread_update refuses a new decision on is a card the check never reads a decision against.
   */
  it('a card thread_update refuses a new decision on is never a card a decision is read against', () => {
    const his = [{ id: 'tm-x1', at: at(4 * H), text: 'Go with the cheaper one.', via: 'chat' }] as OrgThread['messages']
    const shapes: OrgThread[] = [
      card('th-s1', { needsAt: at(5 * H), messages: his }),
      card('th-s2', { needsAt: at(5 * H), state: 'working', messages: his }),
      card('th-s3', { options: [{ id: 'o1', label: 'Motor A' }] as OrgThread['options'], messages: his }),
    ]
    const patch = { state: 'needs' as const, ask: 'Which seed tray size?', since_you_wrote: 'Ordered the cheaper motor.', decision: 'new' as const }
    for (const on of [false, true]) {
      setCardCheck(on)
      for (const t of shapes) {
        expect(returnLack(t, patch, 'task:node-garden', true), t.id).toBe('new')
        expect(takesNewCard(t, { decision: true }), t.id).toBe(false)
        // A result about its matter is still written there.
        expect(takesNewCard(t, { decision: false }), t.id).toBe(true)
      }
    }
    // The other way: a card that takes a decision by thread_update is one the check may name for it
    // (one that never asked, and one that asked and he has not written on since).
    for (const t of [card('th-s5'), card('th-s6', { needsAt: at(5 * H) })]) {
      expect(returnLack(t, patch, 'task:node-garden', true), t.id).toBeNull()
      expect(takesNewCard(t, { decision: true }), t.id).toBe(true)
    }
    const NEEDS = { title: 'Seed tray size', ask: 'Which seed tray size do we buy?', reply: 'Buy the large trays.', state: 'needs' as const }
    expect(matterCandidates(NODE, tree([shapes[0]!, card('th-s5')]), NEEDS, NOW).map((s) => s.thread.id)).toEqual(['th-s5'])
    expect(matterCandidates(NODE, tree([shapes[0]!, card('th-s5')]), NEW, NOW).map((s) => s.thread.id).sort()).toEqual(['th-s1', 'th-s5'])
  })
  it('the node\'s own and a task below it, a card it names first, at most MATTER_PAIRS', () => {
    const own = Array.from({ length: MATTER_PAIRS + 4 }, (_, i) => card(`th-h${String(i).padStart(2, '0')}`, { title: `Seed order ${i}` }))
    const sides = matterCandidates(NODE, tree(own, [{ id: 'task-below', threads: [card('th-below', { title: 'Greenhouse vents shut at noon' })] }]), { ...NEW, reply: `${NEW.reply} See th-h07.` }, NOW)
    expect(sides).toHaveLength(MATTER_PAIRS)
    expect(sides[0].thread.id).toBe('th-h07')
    expect(sides.map((s) => s.thread.id)).toContain('th-below')
  })
  it('a task that is neither below it nor named is not read', () => {
    const t: TreeThreads[] = [{ task: { id: NODE, title: 'Garden lead' }, threads: [] }, { task: { id: 'task-above', title: 'Above' }, threads: [card('th-up')] }]
    expect(matterCandidates(NODE, t, NEW, NOW)).toEqual([])
    expect(matterCandidates(NODE, t, { ...NEW, tasks: ['task-above'] }, NOW).map((s) => s.thread.id)).toEqual(['th-up'])
  })
})

describe('the earlier result under a new decision', () => {
  it('a table in it stays a table: its lines are kept, whole or cut, in one note, and what comes after it is no row of it', () => {
    const table = 'Two motors were tried.\n\n| Motor | Hours |\n| --- | --- |\n| Old | 12 |\n| New | 90 |\n\nThe new one runs cooler.'
    const note = (w: string) => w.split('**Earlier on this card:** ')[1]!
    expect(note(withEarlier('Pick: A or B.', table, THREAD_REPLY_MAX))).toBe(table.replace(/\n\n/g, '\n \n'))
    const drawn = marked.parse(note(withEarlier('Pick: A or B.', table, THREAD_REPLY_MAX))) as string
    expect([drawn.match(/<tr>/g)?.length, /<p>The new one runs cooler\.<\/p>/.test(drawn)]).toEqual([3, true])
    const long = note(withEarlier('Pick: A or B.', `${table}\n\n${'More on it. '.repeat(60)}`, THREAD_REPLY_MAX))
    expect(long.startsWith('Two motors were tried.\n \n| Motor | Hours |\n| --- | --- |\n| Old | 12 |')).toBe(true)
    expect([long.length <= EARLIER_MAX, long.endsWith('\u2026'), long.includes('\n\n')]).toEqual([true, true, false])
  })
  it('keeps it as one short note, cut first, never twice', () => {
    const s = withEarlier('Pick the vent motor: A or B.', 'The old motor failed twice this week.', THREAD_REPLY_MAX)
    expect(s).toBe('Pick the vent motor: A or B.\n\n**Earlier on this card:** The old motor failed twice this week.')
    expect(withEarlier(s, 'Another result.', THREAD_REPLY_MAX)).toBe('Pick the vent motor: A or B.\n\n**Earlier on this card:** Another result.')
    expect(withoutEarlier(s)).toBe('Pick the vent motor: A or B.')
    expect(withEarlier('Pick: A or B. The old motor failed twice this week.', 'The old motor failed twice this week.', THREAD_REPLY_MAX)).not.toContain('Earlier')
    const long = withEarlier('x'.repeat(100), 'y'.repeat(2000), THREAD_REPLY_MAX)
    expect(long.length).toBeLessThanOrEqual(100 + 40 + EARLIER_MAX)
    expect(withEarlier('z'.repeat(THREAD_REPLY_MAX - 10), 'kept?', THREAD_REPLY_MAX)).toBe('z'.repeat(THREAD_REPLY_MAX - 10))
  })
  it('a summary an answer under the card still says is not repeated', () => {
    expect(earlierResultOf(card('th-i1', { reply: 'The motor was replaced.' }))).toBeUndefined()
    expect(earlierResultOf(card('th-i2'))).toBe('The greenhouse vents open again since the new motor went in.')
  })
  it('with the switch on, a decision asked on a card with a result keeps that result under it', () => {
    setCardCheck(true)
    const f = file([card('th-j1')])
    const r = updateThread(f, 'th-j1', { state: 'needs', ask: 'Which vent motor do we order?', reply: 'Order motor A: it is quieter and in stock; B is cheaper but ships in May.', options: [{ label: 'Motor A', recommended: true, detail: 'I order motor A from the supplier today' }, { label: 'Motor B', detail: 'I order motor B; it arrives in May' }], user_kind: 'spending', user_kind_why: 'It spends his money on a new motor for the greenhouse.', since_you_wrote: 'Checked both motors with the supplier.', decision: 'new' } as never, 'task:node-garden', at(0))
    expect(r.thread.state).toBe('needs')
    expect(r.thread.reply).toContain('Order motor A')
    expect(r.thread.reply).toContain('**Earlier on this card:** The greenhouse vents open again since the new motor went in.')
    // threads_one_matter alone (as production runs it): as today.
    setCardCheck(false)
    setOneMatter(true)
    const off = updateThread(f, 'th-j1', { state: 'needs', ask: 'Which vent motor do we order?', reply: 'Order motor A: it is quieter and in stock; B is cheaper but ships in May.', options: [{ label: 'Motor A', recommended: true, detail: 'I order motor A from the supplier today' }, { label: 'Motor B', detail: 'I order motor B; it arrives in May' }], user_kind: 'spending', user_kind_why: 'It spends his money on a new motor for the greenhouse.' } as never, 'task:node-garden', at(0))
    expect(off.thread.reply).not.toContain('Earlier on this card')
  })
})

describe('a node\'s result over one he has not read', () => {
  const unread = () => card('th-u1', { messages: [], reply: 'The greenhouse vents open again since the new motor went in.', replyAt: at(H) })
  it('switch on: the result he has not read stays under the new one (the same-matter refusal sends results here)', () => {
    setCardCheck(true)
    const r = updateThread(file([unread()]), 'th-u1', { state: 'answered', reply: 'The vent timer is set to open at 11:00.' }, 'task:node-garden', at(0))
    expect(r.thread.reply).toMatch(/^The vent timer is set to open at 11:00\./)
    expect(r.thread.reply).toContain('**Earlier on this card:** The greenhouse vents open again since the new motor went in.')
    // A card line keeps its own rules (status-threads.ts patchForLine).
    expect(updateThread(file([unread()]), 'th-u1', { state: 'answered', reply: 'The vent timer is set to open at 11:00.' }, 'task:node-garden', at(0), undefined, { line: true }).thread.reply).not.toContain('Earlier on this card')
  })
  it('switch off: as today, the new summary replaces it', () => {
    const r = updateThread(file([unread()]), 'th-u1', { state: 'answered', reply: 'The vent timer is set to open at 11:00.' }, 'task:node-garden', at(0))
    expect(r.thread.reply).toBe('The vent timer is set to open at 11:00.')
  })
})

describe('a new decision about the matter is asked on its card', () => {
  const asked = card('th-k1', { needsAt: at(5 * H), options: undefined, messages: [{ id: 'tm-k1', at: at(4 * H), text: 'Go with the cheaper one.', via: 'chat' }] as OrgThread['messages'] })
  const patch = { state: 'needs' as const, ask: 'Which seed tray size?', since_you_wrote: 'Ordered the cheaper motor.', decision: 'new' as const }
  it('switch off: a new decision on a card that asked before is its own card, as today', () => {
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
    // threads_one_matter alone does not do it: threads_card_check is its own switch.
    setOneMatter(true)
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
  })
  it('switch on: a card that asked him before takes no new decision; his words since may be only a follow-up', () => {
    setCardCheck(true)
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
    // A follow-up question on a card still waiting on him: the decision he was asked is never rewritten.
    const followed = card('th-k2', { needsAt: at(5 * H), state: 'working', messages: [{ id: 'tm-k2', at: at(4 * H), text: 'Which one is quieter?', via: 'follow-up' }] as OrgThread['messages'] })
    expect(returnLack(followed, patch, 'task:node-garden', true)).toBe('new')
    // A card that never asked him takes it (its result kept under the question, above).
    expect(returnLack(card('th-k3'), patch, 'task:node-garden', true)).toBeNull()
  })
  it('switch on: a decision still waiting on him is never written over', () => {
    setCardCheck(true)
    const waiting = { ...asked, state: 'needs' as const, options: [{ id: 'o1', label: 'Larch' }, { id: 'o2', label: 'Oak' }] } as OrgThread
    expect(returnLack(waiting, { ...patch, options: [{ label: 'Small' }, { label: 'Large' }] } as never, 'task:node-garden', false)).toBe('new')
  })
})

describe('a subject merged into an open card before', () => {
  const closed = { how: 'merged', at: at(2 * H), by: 'task:node-garden' } as unknown as OrgThread['closed']
  const merged = (id: string, title: string, into: string, extra: Record<string, unknown> = {}, hoursAgo = 2): OrgThread =>
    card(id, { title, closed, mergedInto: { id: into, title: 'kept', at: at(hoursAgo * H), by: 'task:node-garden', ...extra } } as Partial<OrgThread>)
  const kept = card('th-kept1', { title: 'Vent motor replaced' })

  it('names the open card it went into, whatever the title\'s case and spaces', () => {
    const t = tree([kept, merged('th-m1', 'Vent motor fitted', 'th-kept1')])
    expect(mergedSubjectOf('vent  motor Fitted', NODE, t)).toMatchObject({ taskId: NODE, thread: { id: 'th-kept1' } })
    expect(mergedSubjectOf('Vent motor warranty', NODE, t)).toBeNull()
    expect(mergedSubjectOf('  ', NODE, t)).toBeNull()
  })

  it('follows the card it went into where that one went since, on the node or a task of its tree', () => {
    const hop = merged('th-kept1', 'Vent motor replaced', 'th-kept2')
    const end = card('th-kept2', { title: 'Greenhouse vents' })
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([end, hop, merged('th-m1', 'Vent motor fitted', 'th-kept1')]))?.thread.id).toBe('th-kept2')
    // Merged onto a card of a task below it: that task's card, named with its task.
    const below = card('th-below1', { title: 'Vent repair' })
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([merged('th-m1', 'Vent motor fitted', 'th-below1', { task: 'task-vents' })], [{ id: 'task-vents', threads: [below] }])))
      .toMatchObject({ taskId: 'task-vents', thread: { id: 'th-below1' } })
    // The kept card moved to another node of the tree since.
    const moved = card('th-kept1', { title: 'Vent motor replaced', closed, movedTo: { task: 'task-vents', title: 'Task task-vents', at: at(H), by: 'human' } } as Partial<OrgThread>)
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([moved, merged('th-m1', 'Vent motor fitted', 'th-kept1')], [{ id: 'task-vents', threads: [card('th-kept1', { title: 'Vent motor replaced' })] }]))?.taskId).toBe('task-vents')
  })

  it('a trail that ends closed, leaves the tree or goes round is no card; of two with one title the one merged last', () => {
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([card('th-kept1', { closed }), merged('th-m1', 'Vent motor fitted', 'th-kept1')]))).toBeNull()
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([merged('th-m1', 'Vent motor fitted', 'th-gone01')]))).toBeNull()
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([merged('th-m1', 'Vent motor fitted', 'th-far001', { task: 'task-elsewhere' })]))).toBeNull()
    expect(mergedSubjectOf('Vent motor fitted', NODE, tree([merged('th-a1', 'Vent motor fitted', 'th-b1'), merged('th-b1', 'Other', 'th-a1')]))).toBeNull()
    const other = card('th-kept3', { title: 'Vent wiring' })
    const two = tree([kept, other, merged('th-m1', 'Vent motor fitted', 'th-kept3', {}, 1), merged('th-m2', 'Vent motor fitted', 'th-kept1', {}, 5)])
    expect(mergedSubjectOf('Vent motor fitted', NODE, two)?.thread.id).toBe('th-kept3')
  })
})
