/**
 * The readback check and a decision put to the user (src/lib/readback-kinds.ts DECISION_CARD, DECISION_OP_KEYS,
 * DECISION_IN_HIS_PLACE, PLACE_LINK, EVIDENCE_FILE; deccard(), decop(), places() and seen() of
 * src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-16, the third time in nine days in one team: a card recommended that the user approve a write to
 * production on a worker's test report nobody had checked. The recording, the test page and the target's own state
 * were each one read away; the first read showed the step would have failed as written. The class: a text that
 * hands the user a decision (a thread card line that waits on him, a Walnut op that moves a thread or a report to
 * needs or carries one of his kinds, a message that decides a teammate's question in his place) is taken by him
 * as checked. It is held once a turn, and once a day for the same ask, when nothing was read at a source since the
 * message that started the turn, or when it names a commit, a link or an evidence file that no call of this
 * session's own read, opened or made in the last day. Another task's words show nothing.
 *
 * Class guard: every kind of USER_KINDS is held but the ones of DECISION_FREE_KINDS (a new kind is held), every op
 * of USER_TEXT_OPS that carries one of his kinds has a call here that is held (a new one with no call fails), and
 * every type of EVIDENCE_FILE_TYPES is held when no call showed the file. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'
import {
  DECISION_FREE_KINDS, DECISION_PUTS, DECISION_DECIDES, DECISION_ASK, DECISION_ASK_END, DECISION_ASKS_KEPT, EVIDENCE_FILE_TYPES,
  KNOWN_READ_HOURS, WALNUT_RELAYED_READS,
} from '../../src/lib/readback-kinds.js'
import { USER_KINDS } from '../../src/core/org/user-kind.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const LINK = 'https://test.example/apps/board'
const FILE = '/home/u/work/demo/board.mp4'
/** A worker's reply reaches the lead: a test page and a recording. */
const REPORT = `<walnut-message kind="reply" from="Board worker [0a1b2c3d]" from-task="mk7w2abc-d426">The ticket board works on test: ${LINK}, recording ${FILE}. Ready for prod.</walnut-message>`
const ASK = 'Turn the ticket board on in prod?'
/** The lead's reply: a recommendation and the thread card line that waits on the user. */
const card = (o: { kind?: string; state?: string; extra?: string; ask?: string } = {}) =>
  `The ticket board is ready on test${o.extra ?? ''}. I recommend turning it on in prod.\n\n<walnut-card thread="th-1a2b3c4d5e6f" state="${o.state ?? 'needs'}" ask="${o.ask ?? ASK}" options="Turn it on; Keep it off" kind="${o.kind ?? 'irreversible'}" why="a write to prod" latest="waits on you"/>`
const NAMES = ` (${LINK}, recording ${FILE})`
const HELD = /puts a decision to the user/
const NOTHING_READ = /nothing was read at a source since/
const NOT_TOUCHED = /which no call of this session read, opened or made in the last day/
/** A read at a source that names nothing of the report. */
const otherRead = (s: ReturnType<typeof session>) => s.post('Bash', { command: 'kubectl get ingressclass', description: 'd' }, { stdout: 'alb' })

/** In a turn the worker's report started: held (its reason) or let go (undefined). */
const afterReport = (text: string, reads: (s: ReturnType<typeof session>) => void = () => {}): string | undefined => {
  const s = session()
  s.ask(REPORT)
  reads(s)
  return s.stop(text)?.reason
}

describe('readback check: a decision put to the user, read first', () => {
  it('the made-up twin: a lead recommends a write to prod on a worker\'s report it did not check', () => {
    const r = afterReport(card({ extra: NAMES }))
    expect(r).toMatch(HELD)
    expect(r).toMatch(NOTHING_READ)
    expect(r).toContain('it names test.example/apps/board, board.mp4, which no call of this session read, opened or made in the last day')
    expect(r).toContain(`${DECISION_ASK}answer from what you read${DECISION_ASK_END}. Asked once.`)
    // The lead opens the page and the recording: the same card goes.
    expect(afterReport(card({ extra: NAMES }), (s) => {
      s.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
      s.post('Bash', { command: 'ls -la /home/u/work/demo', description: 'd' }, { stdout: 'board.mp4' })
    })).toBeUndefined()
  })

  it('held with nothing read, in a turn the person started and in one a report started; a read lets it go', () => {
    expect(afterReport(card())).toMatch(NOTHING_READ)
    const p = session()
    p.ask('is the board ready?')
    expect(p.stop(card())?.reason).toMatch(/nothing was read at a source since the person's last message/)
    expect(afterReport(card(), otherRead)).toBeUndefined()
    const q = session()
    q.ask('is the board ready?')
    otherRead(q)
    expect(q.stop(card())).toBeNull()
  })

  it('a read of something else does not cover a link or a file the card names', () => {
    const r = afterReport(card({ extra: NAMES }), otherRead)
    expect(r).toMatch(HELD)
    expect(r).not.toMatch(NOTHING_READ)
    expect(r).toMatch(NOT_TOUCHED)
    // One of the two opened: the other is still named.
    const one = afterReport(card({ extra: NAMES }), (s) => { s.post('WebFetch', { url: LINK }, 'page') })
    expect(one).toContain('it names board.mp4, which')
  })

  it('a call of the session\'s own that named or showed it is a read of it', () => {
    // A page below the link; the file through the Read tool; a link the session's own write returned; a page it wrote.
    expect(afterReport(card({ extra: NAMES }), (s) => {
      s.post('WebFetch', { url: `${LINK}/tickets?x=1` }, 'page')
      s.post('Read', { file_path: FILE }, 'bin')
    })).toBeUndefined()
    expect(afterReport(card({ extra: ' (https://github.example/acme/board/pull/12)' }), (s) => {
      s.post('Bash', { command: 'gh pr create --fill', description: 'd' }, { stdout: 'https://github.example/acme/board/pull/12' })
      s.post('Bash', { command: 'gh pr view 12', description: 'd' }, { stdout: 'open' })
    })).toBeUndefined()
    expect(afterReport(card({ extra: ' (see /tmp/board/result.html)' }), (s) => {
      s.post('Write', { file_path: '/tmp/board/result.html', content: 'a page' }, 'ok')
      otherRead(s)
    })).toBeUndefined()
    // A link the person gave is his.
    const p = session()
    p.ask(`should we turn on ${LINK} in prod?`)
    otherRead(p)
    expect(p.stop(card({ extra: ` (${LINK})` }))).toBeNull()
  })

  it('another task\'s words are no read: a report, a note, a relayed read, the text a tool wrote', () => {
    for (const op of WALNUT_RELAYED_READS) {
      const r = afterReport(card({ extra: NAMES }), (s) => {
        s.post(`mcp__walnut__${op}`, { id: 'mk7w2abc-d426' }, { text: `${LINK} ${FILE}` })
        otherRead(s)
      })
      expect(r, op).toMatch(NOT_TOUCHED)
    }
    // What a Write call put into a file is no read of the links in it; the root of a site is no read of a page below.
    expect(afterReport(card({ extra: ' (https://other.example/a)' }), (s) => {
      s.post('Write', { file_path: '/tmp/board/result.html', content: 'see https://other.example/a' }, 'ok')
      otherRead(s)
    })).toMatch(NOT_TOUCHED)
    expect(afterReport(card({ extra: ` (${LINK})` }), (s) => { s.post('WebFetch', { url: 'https://test.example' }, 'page') })).toMatch(NOT_TOUCHED)
  })

  it('a commit the card names is one read away too', () => {
    const s = session()
    s.ask('ship it?')
    otherRead(s)
    expect(s.stop(card({ extra: ' at 1d5de8164e' }))?.reason).toContain('it names 1d5de8164e, which')
    const t = session()
    t.ask('ship it?')
    t.post('Bash', { command: 'git log -1', description: 'd' }, { stdout: 'commit 1d5de8164e2f' })
    expect(t.stop(card({ extra: ' at 1d5de8164e' }))).toBeNull()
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

  it.each([...EVIDENCE_FILE_TYPES])('a .%s file the card names with its folder is held until a call shows it', (ext) => {
    const extra = ` (see /home/u/work/demo/board.${ext})`
    expect(afterReport(card({ extra }), otherRead)).toContain(`it names board.${ext}, which`)
    expect(afterReport(card({ extra }), (s) => { s.post('Bash', { command: 'ls /home/u/work/demo', description: 'd' }, { stdout: `board.${ext}` }) })).toBeUndefined()
    // A word about a file, with no folder, points at nothing.
    expect(afterReport(card({ extra: ` (the board.${ext} file)` }), otherRead)).toBeUndefined()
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

  it('a link read is kept past the turn for a day, and no longer', () => {
    const s = session()
    s.at(1_797_000_000)
    s.ask('look at the board')
    s.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
    expect(s.stop('Noted.')).toBeNull()
    s.at(1_797_000_000 + 3600)
    s.ask('ship it?')
    otherRead(s)
    expect(s.stop(card({ extra: ` (${LINK})` }))).toBeNull()
    s.at(1_797_000_000 + KNOWN_READ_HOURS * 3600 + 7200)
    s.ask('ship it now?')
    otherRead(s)
    expect(s.stop(card({ extra: ` (${LINK})`, ask: 'Ship the board now?' }))?.reason).toMatch(NOT_TOUCHED)
  })

  it('the state keeps the newest asks only', () => {
    const s = session()
    for (let i = 0; i < DECISION_ASKS_KEPT + 5; i++) {
      s.ask(REPORT)
      expect(s.stop(card({ ask: `Turn board ${i} on in prod?` }))?.reason, String(i)).toMatch(HELD)
      expect(s.stop(card({ ask: `Turn board ${i} on in prod?` }), { active: true }), String(i)).toBeNull()
    }
    expect(s.state().split('\n').filter((l) => l.startsWith('q\t')).length).toBe(DECISION_ASKS_KEPT)
  })

  it('a Chinese card is held the same', () => {
    // "the board is ready on test, I recommend turning it on in prod"; ask "turn the ticket board on in prod?"; options "turn on; not yet"
    const zh = '\u770b\u677f\u5728 test \u4e0a\u597d\u4e86\uff0c\u63a8\u8350\u5728 prod \u6253\u5f00\u3002\n\n<walnut-card thread="th-1a2b3c4d5e6f" state="needs" ask="\u5728 prod \u6253\u5f00\u5de5\u5355\u770b\u677f\uff1f" options="\u6253\u5f00; \u5148\u4e0d\u5f00" kind="irreversible" why="\u5199 prod" latest="\u7b49\u4f60\u5b9a"/>'
    expect(afterReport(zh)).toMatch(HELD)
    expect(afterReport(zh, otherRead)).toBeUndefined()
  })

  it('what was held before is still held: a cause on a card, after the decision was asked about', () => {
    const s = session()
    s.ask(REPORT)
    const text = card({ extra: '; the old board broke because the cache key changed' })
    expect(s.stop(text)?.reason).toMatch(HELD)
    expect(s.stop(text, { active: true })?.reason).toMatch(/gives a cause/)
  })
})

/** A call of each op that hands the user a decision, or decides one in his place. */
const DECISION_CALLS: Record<string, Record<string, unknown>> = {
  thread_update: { id: 'th-1a2b3c4d5e6f', state: 'needs', ask: ASK, options: [{ label: 'Turn it on' }], user_kind: 'irreversible', user_kind_why: 'a write to prod' },
  thread_create: { title: 'Board in prod', text: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' },
  task_update: { id: 'mk7w2abc', report: { state: 'needs', ask: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' } },
  task_report_set: { id: 'mk7w2abc', report: { state: 'needs', ask: ASK, user_kind: 'irreversible', user_kind_why: 'a write to prod' } },
  human_inbox_send: { type: 'action_required', subject: ASK, markdown: 'It is ready on test.', actions: [{ label: 'Turn it on' }], user_kind: 'irreversible', user_kind_why: 'a write to prod' },
}

describe('readback check: a decision through a Walnut op (class guard)', () => {
  it('every op that carries one of his kinds has a call here', () => {
    const carriers = Object.entries(USER_TEXT_OPS).filter(([, spec]) => Object.keys(spec.others ?? {}).some((k) => k.endsWith('user_kind_why'))).map(([op]) => op).sort()
    expect(carriers).toEqual(Object.keys(DECISION_CALLS).sort())
  })

  it.each(Object.entries(DECISION_CALLS))('%s is refused once with nothing read, by MCP and by the CLI, and goes after a read', (op, args) => {
    const s = session()
    s.ask(REPORT)
    const r = s.pre(`mcp__walnut__${op}`, args)
    expect(r?.permissionDecision).toBe('deny')
    expect(r?.permissionDecisionReason).toContain(`Your ${op} message ${DECISION_PUTS}, and nothing was read at a source since the message that started this turn`)
    expect(r?.permissionDecisionReason).toContain(`then call ${op} again with what you read${DECISION_ASK_END}. Asked once.`)
    expect(s.pre(`mcp__walnut__${op}`, args)?.permissionDecision).toBeUndefined()
    const c = session()
    c.ask(REPORT)
    expect(c.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify(args)}'` })?.permissionDecision).toBe('deny')
    const t = session()
    t.ask(REPORT)
    otherRead(t)
    expect(t.pre(`mcp__walnut__${op}`, args)?.permissionDecision).toBeUndefined()
  })

  it('a message that decides a teammate\'s question in his place is held the same', () => {
    const args = { to: 'mk7w2abc', text: 'Yes, ask the platform team for the quota.', answers_ask: true }
    const s = session()
    s.ask(REPORT)
    expect(s.pre('mcp__walnut__task_send', args)?.permissionDecisionReason).toContain(`Your task_send message ${DECISION_DECIDES}, and nothing was read at a source`)
    expect(s.pre('mcp__walnut__task_send', args)?.permissionDecision).toBeUndefined()
    const t = session()
    t.ask(REPORT)
    otherRead(t)
    expect(t.pre('mcp__walnut__task_send', args)?.permissionDecision).toBeUndefined()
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
  it.each(SHELLS)('%s holds an unread decision, names what no call touched, and lets a read one go', (shell) => {
    const s = session(shell)
    s.ask(REPORT)
    expect(s.stop(card({ extra: NAMES }))?.reason).toContain('it names test.example/apps/board, board.mp4, which')
    const t = session(shell)
    t.ask(REPORT)
    t.post('Bash', { command: `curl -s ${LINK}`, description: 'd' }, { stdout: '<html>' })
    t.post('Read', { file_path: FILE }, 'bin')
    expect(t.stop(card({ extra: NAMES }))).toBeNull()
    const u = session(shell)
    u.ask(REPORT)
    expect(u.stop(card({ kind: DECISION_FREE_KINDS[0] }))).toBeNull()
  })
})
