/**
 * The readback check and a decision put to the user (src/lib/readback-kinds.ts DECISION_CARD_STATE, DECISION_OP_KEYS,
 * DECISION_IN_HIS_PLACE, CHECKED_LINE, NOT_CHECKED_LINE, EVIDENCE_FILE; deccard(), decop(), undecided(), places() and
 * seen() of src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-16, the third time in nine days in one team: a card recommended that the user approve a write to
 * production on a worker's test report nobody had checked. The recording, the test page and the target's own state
 * were each one read away; the first read showed the step would have failed as written. The class: a text that
 * hands the user a decision (a thread card line that waits on him, a Walnut op that moves a thread or a report to
 * needs or carries one of his kinds, a message that decides a teammate's question in his place) is taken by him
 * as checked. So it says what it rests on in a line of its own, "Checked: ..." on a read, or "Not checked: ..."
 * with why it cannot be checked now, and names no commit, link or evidence file this session has no read of. A
 * read is a call that reads a source; a message sent, a note written and another task's words show nothing.
 *
 * Class guard: every kind of USER_KINDS is held but the ones of DECISION_FREE_KINDS (a new kind is held), every op
 * of USER_TEXT_OPS that carries one of his kinds has a call here that is held (a new one with no call fails), every
 * label of CHECKED_LABELS and NOT_CHECKED_LABELS is read as its line, every type of EVIDENCE_FILE_TYPES is held when
 * no read showed the file, and each way a review found past the first version is held (PAST_THE_FIRST_VERSION).
 * Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'
import {
  DECISION_FREE_KINDS, DECISION_PUTS, DECISION_DECIDES, DECISION_PUTS_READ, DECISION_DECIDES_READ, DECISION_ASK, DECISION_ASK_END, DECISION_ASKS_KEPT,
  CHECKED_LABELS, NOT_CHECKED_LABELS, EVIDENCE_FILE_TYPES, PLACES_KEPT_BYTES, PLACES_A_TURN_BYTES, KNOWN_READ_HOURS, WALNUT_RELAYED_READS,
} from '../../src/lib/readback-kinds.js'
import { USER_KINDS } from '../../src/core/org/user-kind.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

type S = ReturnType<typeof session>
const LINK = 'https://test.example/apps/board'
const FILE = '/home/u/work/demo/board.mp4'
/** A worker's reply reaches the lead: a test page and a recording. */
const REPORT = `<walnut-message kind="reply" from="Board worker [0a1b2c3d]" from-task="mk7w2abc-d426">The ticket board works on test: ${LINK}, recording ${FILE}. Ready for prod.</walnut-message>`
const ASK = 'Turn the ticket board on in prod?'
/** The lead's reply: a recommendation, its line on what was checked, and the thread card line that waits on the user. */
const card = (o: { line?: string; kind?: string; state?: string; extra?: string; ask?: string } = {}) =>
  `The ticket board is ready on test${o.extra ?? ''}. I recommend turning it on in prod.${o.line ? `\n\n${o.line}` : ''}\n\n<walnut-card thread="th-1a2b3c4d5e6f" state="${o.state ?? 'needs'}" ask="${o.ask ?? ASK}" options="Turn it on; Keep it off" kind="${o.kind ?? 'irreversible'}" why="a write to prod" latest="waits on you"/>`
const NAMES = ` (${LINK}, recording ${FILE})`
const CHECKED = 'Checked: kubectl get ingressclass on prod shows the class alb.'
const HELD = /puts a decision to the user/
const NO_LINE = /it has no line on what was checked/
const NO_READ = /its "Checked:" line rests on no read/
const NO_WHY = /its "Not checked:" line does not say why that cannot be checked now/
const NOT_ON_RECORD = /of which this session has no read on record for the last day/
/** A read at a source that names nothing of the report. */
const read = (s: S) => { s.post('Bash', { command: 'kubectl get ingressclass', description: 'd' }, { stdout: 'alb' }) }
/** The page and the recording, each opened. */
const open = (s: S) => {
  s.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
  s.post('Bash', { command: 'ls -la /home/u/work/demo', description: 'd' }, { stdout: 'board.mp4' })
}

/** In a turn the worker's report started: held (its reason) or let go (undefined). */
const afterReport = (text: string, calls: (s: S) => void = () => {}): string | undefined => {
  const s = session()
  s.ask(REPORT)
  calls(s)
  return s.stop(text)?.reason
}

describe('readback check: a decision put to the user says what was checked', () => {
  it('the made-up twin: a lead recommends a write to prod on a worker\'s report it did not check', () => {
    const r = afterReport(card({ extra: NAMES }))
    expect(r).toMatch(HELD)
    expect(r).toMatch(NO_LINE)
    expect(r).toContain('it names test.example/apps/board, board.mp4, of which this session has no read on record for the last day')
    expect(r).toContain(`. ${DECISION_PUTS_READ} ${DECISION_ASK}answer from what you read${DECISION_ASK_END}. Asked once.`)
    // The lead opens the page and the recording and says so: the card goes.
    expect(afterReport(card({ extra: NAMES, line: 'Checked: the page opens and lists the tickets; the recording is there.' }), open)).toBeUndefined()
    // It could not: said with why, the card goes with nothing read, and he reads that it is not checked.
    expect(afterReport(card({ line: `Not checked: the test page ${LINK} and the recording ${FILE}, the test account is locked and I cannot sign in.` }))).toBeUndefined()
  })

  it('no line on what was checked is held, read or not, in both kinds of turn', () => {
    expect(afterReport(card())).toMatch(NO_LINE)
    expect(afterReport(card(), read)).toMatch(NO_LINE)
    const p = session()
    p.ask('is the board ready?')
    read(p)
    expect(p.stop(card())?.reason).toMatch(NO_LINE)
    // A source line that says "not checked by me" is no such line.
    expect(afterReport(card({ line: 'Source: task mk7w2abc-d426; not checked by me.' }))).toMatch(NO_LINE)
  })

  it('a "Checked:" line rests on a read of a source in this turn, or names what a read of the last day showed', () => {
    expect(afterReport(card({ line: CHECKED }), read)).toBeUndefined()
    expect(afterReport(card({ line: CHECKED }))).toMatch(NO_READ)
    const p = session()
    p.ask('is the board ready?')
    expect(p.stop(card({ line: CHECKED }))?.reason).toMatch(/no source was read since the person's last message/)
    // Read in the turn before: the line names the link, or the commit.
    const s = session()
    s.ask('look at the board')
    s.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
    s.post('Bash', { command: 'git log -1', description: 'd' }, { stdout: 'commit 1d5de8164e2f' })
    expect(s.stop('Noted.')).toBeNull()
    s.ask('so do we ship?')
    expect(s.stop(card({ line: `Checked: ${LINK} opens and lists the tickets.` }))).toBeNull()
    s.ask('and the commit?')
    expect(s.stop(card({ line: 'Checked: 1d5de8164e is on main.', ask: 'Ship the commit?' }))).toBeNull()
    // A line that names a link nobody read rests on nothing.
    const r = afterReport(card({ line: `Checked: ${LINK} opens.` }))
    expect(r).toMatch(NO_READ)
    expect(r).toMatch(NOT_ON_RECORD)
  })

  it('a "Not checked:" line says why it cannot be checked now', () => {
    expect(afterReport(card({ line: 'Not checked: the test page.' }))).toMatch(NO_WHY)
    expect(afterReport(card({ line: `${CHECKED}\nNot checked: the prod ingress class.` }), read)).toMatch(NO_WHY)
    expect(afterReport(card({ line: `${CHECKED}\nNot checked: the recording ${FILE}, the host it is on is offline.` }), read)).toBeUndefined()
    // Nothing a read can show backs it.
    const p = session()
    p.ask('which one do you want me to drop?')
    expect(p.stop(card({ kind: 'user_own', line: 'Not checked: nothing to read, it is his own preference.' }))).toBeNull()
    // "not checked: the recording, because that machine is offline"
    expect(afterReport(card({ line: '\u672a\u6838\u5bf9\uff1a\u5f55\u5c4f\uff0c\u56e0\u4e3a\u90a3\u53f0\u673a\u5668\u79bb\u7ebf\u3002' }))).toBeUndefined()
  })

  it.each([...CHECKED_LABELS])('a line that opens with "%s" is a line on what was checked', (label) => {
    const up = label[0]!.toUpperCase() + label.slice(1)
    expect(afterReport(card({ line: `${up}: the class alb is on prod.` }), read)).toBeUndefined()
    expect(afterReport(card({ line: `- **${up}:** the class alb is on prod.` }), read)).toBeUndefined()
    // The word inside a sentence opens no line.
    expect(afterReport(card({ line: `I ${label} it: the class alb is on prod.` }), read)).toMatch(NO_LINE)
  })

  it.each([...NOT_CHECKED_LABELS])('a line that opens with "%s" is a line on what was not, and needs its why', (label) => {
    const up = label[0]!.toUpperCase() + label.slice(1)
    expect(afterReport(card({ line: `${up}: the recording.` }))).toMatch(NO_WHY)
    expect(afterReport(card({ line: `${up}: the recording, the host it is on is offline.` }))).toBeUndefined()
  })

  it('a read of something else does not cover a link or a file the card names', () => {
    const r = afterReport(card({ extra: NAMES, line: CHECKED }), read)
    expect(r).toMatch(HELD)
    expect(r).not.toMatch(NO_READ)
    expect(r).toContain('it names test.example/apps/board, board.mp4, of which')
    // One of the two opened: the other is still named. In a "Not checked:" line it is said, and not held.
    expect(afterReport(card({ extra: NAMES, line: CHECKED }), (s) => { s.post('WebFetch', { url: LINK }, 'page') })).toContain('it names board.mp4, of which')
    expect(afterReport(card({ line: `Checked: ${LINK} opens.\nNot checked: the recording ${FILE}, the host it is on is offline.` }), (s) => { s.post('WebFetch', { url: LINK }, 'page') })).toBeUndefined()
  })

  it('a read of the session\'s own that asked for it or showed it is a read of it', () => {
    // A page below the link; the file through the Read tool; a link the session's own write returned; a page it wrote.
    expect(afterReport(card({ extra: NAMES, line: CHECKED }), (s) => {
      s.post('WebFetch', { url: `${LINK}/tickets?x=1` }, 'page')
      s.post('Read', { file_path: FILE }, 'bin')
    })).toBeUndefined()
    expect(afterReport(card({ extra: ' (https://github.example/acme/board/pull/12)', line: 'Checked: the pull request is open.' }), (s) => {
      s.post('Bash', { command: 'gh pr create --fill', description: 'd' }, { stdout: 'https://github.example/acme/board/pull/12' })
      s.post('Bash', { command: 'gh pr view 12', description: 'd' }, { stdout: 'open' })
    })).toBeUndefined()
    expect(afterReport(card({ extra: ' (see /tmp/board/result.html)', line: CHECKED }), (s) => {
      s.post('Write', { file_path: '/tmp/board/result.html', content: 'a page' }, 'ok')
      read(s)
    })).toBeUndefined()
    // A link the person gave is his.
    const p = session()
    p.ask(`should we turn on ${LINK} in prod?`)
    read(p)
    expect(p.stop(card({ extra: ` (${LINK})`, line: CHECKED }))).toBeNull()
  })

  it('a commit the card names is one read away too', () => {
    const s = session()
    s.ask('ship it?')
    read(s)
    expect(s.stop(card({ extra: ' at 1d5de8164e', line: CHECKED }))?.reason).toContain('it names 1d5de8164e, of which')
    const t = session()
    t.ask('ship it?')
    t.post('Bash', { command: 'git log -1', description: 'd' }, { stdout: 'commit 1d5de8164e2f' })
    expect(t.stop(card({ extra: ' at 1d5de8164e', line: 'Checked: the commit is on main.' }))).toBeNull()
  })

  it.each(USER_KINDS.filter((k) => !(DECISION_FREE_KINDS as readonly string[]).includes(k)))('a card of kind %s is held', (kind) => {
    expect(afterReport(card({ kind }))).toMatch(HELD)
  })

  it.each([...DECISION_FREE_KINDS])('a card of kind %s rests on nothing a read shows and goes', (kind) => {
    expect(USER_KINDS as readonly string[]).toContain(kind)
    expect(afterReport(card({ kind }))).toBeUndefined()
    const s = session()
    s.ask(REPORT)
    expect(s.pre('mcp__walnut__thread_update', { id: 'th-1a2b3c4d5e6f', state: 'needs', ask: ASK, user_kind: kind, user_kind_why: 'only he knows' })?.permissionDecision).toBeUndefined()
  })

  it.each(['working', 'update', 'waiting', 'answered', 'done'])('a card line of state %s puts no decision to him', (state) => {
    expect(afterReport(card({ state }))).toBeUndefined()
  })

  it('a card line quoted in code is no card', () => {
    expect(afterReport('The line is:\n```\n<walnut-card thread="th-1a2b3c4d5e6f" state="needs" ask="x" options="a; b" kind="user_own" why="w"/>\n```')).toBeUndefined()
  })

  it.each([...EVIDENCE_FILE_TYPES])('a .%s file the card names with its folder is held until a read shows it', (ext) => {
    const extra = ` (see /home/u/work/demo/board.${ext})`
    expect(afterReport(card({ extra, line: CHECKED }), read)).toContain(`it names board.${ext}, of which`)
    expect(afterReport(card({ extra, line: CHECKED }), (s) => { s.post('Bash', { command: 'ls /home/u/work/demo', description: 'd' }, { stdout: `board.${ext}` }) })).toBeUndefined()
    // A word about a file, with no folder, points at nothing.
    expect(afterReport(card({ extra: ` (the board.${ext} file)`, line: CHECKED }), read)).toBeUndefined()
  })

  it('held once a turn, and once a day for the same ask', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop(card())?.reason).toMatch(HELD)
    expect(s.stop(card(), { active: true })).toBeNull()
    // The same turn's op with the same decision is not asked again.
    const t = session()
    t.ask(REPORT)
    expect(t.stop(card())?.reason).toMatch(HELD)
    expect(t.pre('mcp__walnut__thread_update', { id: 'th-1a2b3c4d5e6f', state: 'needs', ask: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' })?.permissionDecision).toBeUndefined()
    // The next turn states the same ask again: not asked. Another ask is.
    s.ask('what does keep it off mean?')
    expect(s.stop(card())).toBeNull()
    s.ask('and the old data?')
    expect(s.stop(card({ ask: 'Delete the old board data?' }))?.reason).toMatch(HELD)
    // A day later the same ask is asked again.
    const u = session()
    u.at(1_797_000_000)
    u.ask(REPORT)
    expect(u.stop(card())?.reason).toMatch(HELD)
    expect(u.stop(card(), { active: true })).toBeNull()
    u.at(1_797_000_000 + KNOWN_READ_HOURS * 3600 + 60)
    u.ask(REPORT)
    expect(u.stop(card())?.reason).toMatch(HELD)
  })

  it('a read is kept past the turn for a day, and no longer; past a turn end another hook held, too', () => {
    const s = session()
    s.at(1_797_000_000)
    s.ask('look at the board')
    s.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
    expect(s.stop('Noted.')).toBeNull()
    s.at(1_797_000_000 + 3600)
    s.ask('ship it?')
    read(s)
    expect(s.stop(card({ extra: ` (${LINK})`, line: CHECKED }))).toBeNull()
    // (That turn's end goes on after another hook held it: its read still counts.)
    expect(s.stop(card({ extra: ` (${LINK})`, line: CHECKED }), { active: true })).toBeNull()
    s.at(1_797_000_000 + KNOWN_READ_HOURS * 3600 + 7200)
    s.ask('ship it now?')
    read(s)
    expect(s.stop(card({ extra: ` (${LINK})`, line: CHECKED, ask: 'Ship the board now?' }))?.reason).toMatch(NOT_ON_RECORD)
  })

  it('the state keeps the newest asks only', () => {
    // Five cards a reply, each its own ask, so the asks past the bound take 7 turns, not 35: each hook run costs a
    // shell and awk start; tests/providers/readback-session.ts HOOK_RUNS_PER_TEST.
    const asks = Array.from({ length: DECISION_ASKS_KEPT + 5 }, (_, i) => `Turn board ${i} on in prod?`)
    const s = session()
    for (let i = 0; i < asks.length; i += 5) {
      const reply = asks.slice(i, i + 5).map((ask) => card({ ask })).join('\n\n')
      s.ask(REPORT)
      expect(s.stop(reply)?.reason, String(i)).toMatch(HELD)
      expect(s.stop(reply, { active: true }), String(i)).toBeNull()
    }
    const kept = s.state().split('\n').filter((l) => l.startsWith('q\t'))
    expect(kept.length).toBe(DECISION_ASKS_KEPT)
    expect(kept.map((l) => l.split('\t')[2])).toEqual(asks.slice(-DECISION_ASKS_KEPT).map((a) => a.toLowerCase().replace(/\s+/g, '')))
  })

  it('what was held before is still held: a cause on a card, after the decision was asked about', () => {
    const s = session()
    s.ask(REPORT)
    const text = card({ extra: '; the old board broke because the cache key changed' })
    expect(s.stop(text)?.reason).toMatch(HELD)
    expect(s.stop(text, { active: true })?.reason).toMatch(/gives a cause/)
  })
})

/**
 * What a review found passing the first version (2026-12-17), each held now: a look at Walnut's own lists as the
 * turn's read; a link only named in a message sent, a note written, a relayed read, a write's own arguments or the
 * text a tool wrote into a file; a new card after one already asked about; a `>` in an attribute before the state.
 */
const PAST_THE_FIRST_VERSION: Array<[string, string, (s: S) => void, RegExp]> = [
  ['a look at Walnut\'s lists is no read of a source', card({ line: CHECKED }), (s) => { s.post('mcp__walnut__thread_list', {}, { threads: ['th-1a2b3c4d5e6f'] }) }, NO_READ],
  ['a look at the task list is none either', card({ line: CHECKED }), (s) => { s.post('mcp__walnut__task_list', {}, { tasks: [] }) }, NO_READ],
  ['a link named in a message sent', card({ extra: NAMES, line: CHECKED }), (s) => { s.post('mcp__walnut__task_send', { to: 'mk7w2abc', text: `is ${LINK} and board.mp4 final?` }, { delivery: 'queued' }); read(s) }, NOT_ON_RECORD],
  ['a link named in a note written', card({ extra: NAMES, line: CHECKED }), (s) => { s.post('mcp__walnut__task_note_write', { id: 'x', content: `${LINK} ${FILE}` }, { ok: true }); read(s) }, NOT_ON_RECORD],
  ['a link in a write\'s own arguments', card({ extra: ` (${LINK})`, line: CHECKED }), (s) => { s.bash(`gh pr comment 12 --body "see ${LINK}"`); read(s) }, NOT_ON_RECORD],
  ['a link in the text a tool wrote into a file', card({ extra: ' (https://other.example/a)', line: CHECKED }), (s) => { s.post('Write', { file_path: '/tmp/board/result.html', content: 'see https://other.example/a' }, 'ok'); read(s) }, NOT_ON_RECORD],
  ['the root of a site for a page below it', card({ extra: ` (${LINK})`, line: CHECKED }), (s) => { s.post('WebFetch', { url: 'https://test.example' }, 'page') }, NOT_ON_RECORD],
  ['a > inside an attribute before the state', 'Ready.\n\n<walnut-card thread="th-1a2b3c4d5e6f" latest="a -> b" state="needs" ask="Turn it on?" options="On; Off" kind="irreversible" why="w"/>', read, NO_LINE],
]

describe('readback check: a decision, what passed the first version (class guard)', () => {
  it.each(PAST_THE_FIRST_VERSION)('%s: held', (_name, text, calls, why) => {
    expect(afterReport(text, calls)).toMatch(why)
  })

  it.each([...WALNUT_RELAYED_READS])('another task\'s words read with %s show nothing', (op) => {
    expect(afterReport(card({ extra: NAMES, line: CHECKED }), (s) => {
      s.post(`mcp__walnut__${op}`, { id: 'mk7w2abc-d426' }, { text: `${LINK} ${FILE}` })
      read(s)
    })).toMatch(NOT_ON_RECORD)
  })

  it('a new card after one already asked about is asked about', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop(card())?.reason).toMatch(HELD)
    expect(s.stop(card(), { active: true })).toBeNull()
    s.ask('and the data?')
    const two = card().replace('\n\n<walnut-card', '\n\n<walnut-card thread="th-9z9z9z9z9z9z" state="needs" ask="Delete the old board data?" options="Delete; Keep" kind="cloud_delete" why="data" latest="waits"/>\n<walnut-card')
    expect(s.stop(two)?.reason).toMatch(HELD)
    // The new one first, the old one second: the same.
    const t = session()
    t.ask(REPORT)
    expect(t.stop(card())?.reason).toMatch(HELD)
    expect(t.stop(card(), { active: true })).toBeNull()
    t.ask('and the data?')
    expect(t.stop(`${card({ ask: 'Delete the old board data?' })}\n${card().split('\n\n').pop()}`)?.reason).toMatch(HELD)
  })

  it('a file read early is not lost under later listings, and a turn of large answers keeps a bounded record', () => {
    const s = session()
    s.ask('look around')
    s.post('Read', { file_path: FILE }, 'bin')
    for (let i = 0; i < 60; i++) s.post('Bash', { command: `ls /home/u/dir${i}`, description: 'd' }, { stdout: Array.from({ length: 40 }, (_, j) => `f${i}_${j}.png`).join(' ') })
    const kept = s.state().split('\n').filter((l) => /^[pP]\t/.test(l)).join('\n').length
    expect(kept).toBeLessThan(PLACES_A_TURN_BYTES + 4000)
    expect(s.stop('Noted.')).toBeNull()
    // Past the turn's end: the newest of what was asked for and of what was shown, each within its bytes.
    const after = s.state().split('\n')
    expect(after.filter((l) => l.startsWith('p\t')).join('\n').length).toBeLessThan(PLACES_KEPT_BYTES)
    expect(after.filter((l) => l.startsWith('P\t')).join('\n').length).toBeLessThan(PLACES_KEPT_BYTES)
    s.ask('ship it?')
    read(s)
    expect(s.stop(card({ extra: ` (recording ${FILE})`, line: CHECKED }))).toBeNull()
  })
})

/** A call of each op that hands the user a decision. */
const DECISION_CALLS: Record<string, Record<string, unknown>> = {
  thread_update: { id: 'th-1a2b3c4d5e6f', state: 'needs', reply: 'Ready on test.', ask: ASK, options: [{ label: 'Turn it on' }], user_kind: 'irreversible', user_kind_why: 'a write to prod' },
  thread_create: { title: 'Board in prod', text: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' },
  task_update: { id: 'mk7w2abc', report: { state: 'needs', ask: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' } },
  task_report_set: { id: 'mk7w2abc', report: { state: 'needs', ask: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' } },
  human_inbox_send: { type: 'action_required', subject: ASK, markdown: 'It is ready on test.', actions: [{ label: 'Turn it on' }], user_kind: 'irreversible', user_kind_why: 'a write to prod' },
}
/** The same call with its line on what was checked, in the field the user reads. */
const withLine = (op: string, args: Record<string, unknown>): Record<string, unknown> => {
  if (op === 'thread_update') return { ...args, reply: `Ready on test.\n${CHECKED}` }
  if (op === 'thread_create') return { ...args, text: `${ASK}\n${CHECKED}` }
  if (op === 'human_inbox_send') return { ...args, markdown: `It is ready on test.\n\n${CHECKED}` }
  return { ...args, report: { ...(args.report as Record<string, unknown>), ask_more: CHECKED } }
}

describe('readback check: a decision through a Walnut op (class guard)', () => {
  it('every op that carries one of his kinds has a call here', () => {
    const carriers = Object.entries(USER_TEXT_OPS).filter(([, spec]) => Object.keys(spec.others ?? {}).some((k) => k.endsWith('user_kind_why'))).map(([op]) => op).sort()
    expect(carriers).toEqual(Object.keys(DECISION_CALLS).sort())
  })

  it.each(Object.entries(DECISION_CALLS))('%s is refused once with no line on what was checked, by MCP and by the CLI, and goes with one on a read', (op, args) => {
    const s = session()
    s.ask(REPORT)
    const r = s.pre(`mcp__walnut__${op}`, args)
    expect(r?.permissionDecision).toBe('deny')
    expect(r?.permissionDecisionReason).toContain(`Your ${op} message ${DECISION_PUTS}, and it has no line on what was checked. ${DECISION_PUTS_READ}`)
    expect(r?.permissionDecisionReason).toContain(`then call ${op} again with what you read${DECISION_ASK_END}. Asked once.`)
    expect(s.pre(`mcp__walnut__${op}`, args)?.permissionDecision).toBeUndefined()
    const c = session()
    c.ask(REPORT)
    expect(c.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify(args)}'` })?.permissionDecision).toBe('deny')
    // With the line: refused while it rests on no read, and goes after one.
    const t = session()
    t.ask(REPORT)
    expect(t.pre(`mcp__walnut__${op}`, withLine(op, args))?.permissionDecisionReason).toMatch(NO_READ)
    const u = session()
    u.ask(REPORT)
    read(u)
    expect(u.pre(`mcp__walnut__${op}`, withLine(op, args))?.permissionDecision).toBeUndefined()
    const v = session()
    v.ask(REPORT)
    read(v)
    expect(v.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify(withLine(op, args))}'` })?.permissionDecision).toBeUndefined()
  })

  it('a message that decides a teammate\'s question in his place is held the same, and not with his own words quoted', () => {
    const args = { to: 'mk7w2abc', text: 'Yes, ask the platform team for the quota.', answers_ask: true }
    const s = session()
    s.ask(REPORT)
    const r = s.pre('mcp__walnut__task_send', args)?.permissionDecisionReason
    expect(r).toContain(`Your task_send message ${DECISION_DECIDES}, and it has no line on what was checked. ${DECISION_DECIDES_READ}`)
    expect(s.pre('mcp__walnut__task_send', args)?.permissionDecision).toBeUndefined()
    // The rule read, and said: it goes.
    const t = session()
    t.ask(REPORT)
    t.post('Read', { file_path: '/home/u/rules/routing.md' }, 'rule 23')
    expect(t.pre('mcp__walnut__task_send', { ...args, text: `${args.text}\nChecked: /home/u/rules/routing.md, rule 23 sends quota asks there.` })?.permissionDecision).toBeUndefined()
    // He decided it himself: his words are quoted.
    const u = session()
    u.ask(REPORT)
    expect(u.pre('mcp__walnut__task_send', { ...args, user_words: 'yes go ask them' })?.permissionDecision).toBeUndefined()
  })

  it('a line in a CLI call\'s JSON ends with its field: a reason in another field is none', () => {
    const args = { id: 'th-1a2b3c4d5e6f', state: 'needs', reply: 'Ready.\nNot checked: the recording.', ask: ASK, user_kind: 'irreversible', user_kind_why: 'the host is offline so it cannot be undone' }
    const s = session()
    s.ask(REPORT)
    expect(s.pre('Bash', { command: `walnut tools call thread_update '${JSON.stringify(args)}'` })?.permissionDecisionReason).toMatch(NO_WHY)
    const t = session()
    t.ask(REPORT)
    expect(t.pre('mcp__walnut__thread_update', args)?.permissionDecisionReason).toMatch(NO_WHY)
  })

  it('an op that hands him nothing to decide goes', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.pre('mcp__walnut__thread_update', { id: 'th-1a2b3c4d5e6f', state: 'working', reply: 'On it.' })?.permissionDecision).toBeUndefined()
    expect(s.pre('mcp__walnut__task_send', { to: 'mk7w2abc', text: 'Thanks, noted.' })?.permissionDecision).toBeUndefined()
    expect(s.pre('mcp__walnut__task_send', { to: 'mk7w2abc', text: 'Thanks, noted.', answers_ask: false })?.permissionDecision).toBeUndefined()
  })
})

describe('readback check: a decision put to the user, on every shell', () => {
  it.each(SHELLS)('%s holds one with no line or with an unread link, and lets a checked one go', (shell) => {
    const s = session(shell)
    s.ask(REPORT)
    expect(s.stop(card({ extra: NAMES }))?.reason).toContain('it names test.example/apps/board, board.mp4, of which')
    const t = session(shell)
    t.ask(REPORT)
    open(t)
    expect(t.stop(card({ extra: NAMES, line: CHECKED }))).toBeNull()
    // "checked: the ingressclass on prod has alb"; "not checked: the recording, because that machine is offline"
    const u = session(shell)
    u.ask(REPORT)
    read(u)
    expect(u.stop(card({ line: '\u5df2\u6838\u5bf9\uff1aprod \u7684 ingressclass \u91cc\u6709 alb\u3002\n\u672a\u6838\u5bf9\uff1a\u5f55\u5c4f\uff0c\u56e0\u4e3a\u90a3\u53f0\u673a\u5668\u79bb\u7ebf\u3002' }), { ascii: true })).toBeNull()
    const v = session(shell)
    v.ask(REPORT)
    expect(v.stop(card({ kind: DECISION_FREE_KINDS[0] }))).toBeNull()
  })
})
