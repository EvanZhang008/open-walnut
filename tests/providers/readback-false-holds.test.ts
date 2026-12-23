/**
 * The readback check's false holds (src/providers/readback-guard-hook.ts; src/lib/readback-report-ops.ts), run for
 * real through the hook's own commands.
 *
 * 2026-12-22: the check refused 221 report calls in a day. 214 were judged one by one against their turn: 44 were
 * right, 154 false holds, 16 could not be told. Each false hold cost a rewrite, and the reader waited. The classes
 * this file guards, each with the hold that must stay beside it:
 *  - a task's own working note is no report (13 of 13 false);
 *  - "you" in a message between tasks is the task that gets it, so it cites no rule of the user (14 false, 0 right);
 *  - "per your ..." in Chinese with no word for a rule is his ask of this conversation, not a rule (10, 0 right);
 *  - what a write's own output named and what a trigger's own check printed are known to the session (a land told
 *    with its commit); a background result, like a subagent's answer, is no read;
 *  - an id in a sentence that gives it another part than done is named, not reported (the commit a test ran on);
 *  - a name with no word for a flag beside it is code, not a flag;
 *  - a cause in a markdown quote under a line that says whose words it is, and one in a sentence that passes on
 *    what a task said whose words carried a cause and reached the session, are theirs.
 *
 * 2026-12-23, what was left, by the lead's ruling and a session's own state (the blocks at the end of this file):
 *  - between tasks, the user's own words passed on as not checked, a message that asks the task it goes to to
 *    check, and a cause said as not checked go as sent; what the user reads keeps the hold (13 false, 3 right);
 *  - the ids a session read outlast its reads of code (a land read by git was forgotten within the hour);
 *  - what a task's own message named is known in a message back to that task.
 *
 * Next to each, the holds a review found lost in the first cut stay pinned: a done word and its commit in two
 * sentences, lines or fields; a callout of the session's own; an old report; a trigger's prompt; an echoed argument.
 *
 * Class guards: every op of USER_TEXT_OPS is in exactly one list of readback-report-ops.ts, and each list's
 * behaviour is run per op; every message kind is on one side and run. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { removeReadbackRoot, session } from './readback-session.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'
import { OWN_RECORD_OPS, TASK_MESSAGE_OPS, USER_READ_OPS, THREAD_WRITE_OPS, READBACK_REPORT_OPS, OWN_READ_KINDS, READ_IDS_KEPT_BYTES, READ_FLAGS_KEPT_BYTES } from '../../src/lib/readback-report-ops.js'
import type { EnvelopeKind } from '../../src/core/peers/envelope-kit.js'
import { OLD_REPORT_HOURS } from '../../src/lib/readback-old-report.js'
import { REPORT_OPS } from '../../src/providers/readback-guard-hook.js'
import { OPEN_WRITE_MINUTES, KNOWN_READ_HOURS } from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const T0 = 1797000000
const COMMIT = '3f9c2ab71d'
const OTHER = '77aa01bc2e'
const ID = 'mk7w2abc-d426'
const CAUSE = 'The pump stopped because the fuse blew.'
/** A rule cited as the user's, in each language, that nothing read this turn holds. */
const CITES = ['As you said, the lead runs at most 3 commands itself.', '\u4f60\u4e4b\u524d\u5b9a\u7684\u89c4\u77e9\uff1a\u8d1f\u8d23\u4eba\u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\u3002']
const note = (kind: string, body: string, from = ID) => `<walnut-message kind="${kind}" from="Pump worker [0a1b2c3d]" from-task="${from}">${body}</walnut-message>`
const denied = (r: { permissionDecision?: string; permissionDecisionReason?: string } | undefined) => r?.permissionDecision === 'deny' ? r.permissionDecisionReason ?? '' : ''

describe('readback check: who reads an op decides what is held on it (class guard)', () => {
  it('every op whose words Walnut judges is in exactly one list: the session\'s own record, a thread write, a message to a task, or words the user reads', () => {
    const all = Object.keys(USER_TEXT_OPS).sort()
    const lists = [...OWN_RECORD_OPS, ...THREAD_WRITE_OPS, ...TASK_MESSAGE_OPS, ...USER_READ_OPS]
    expect([...lists].sort()).toEqual(all)
    expect(new Set(lists).size).toBe(all.length)
    expect(OWN_RECORD_OPS).toEqual(['task_note_write'])
    expect(READBACK_REPORT_OPS).toEqual([...TASK_MESSAGE_OPS, ...USER_READ_OPS].sort())
    expect(REPORT_OPS).toEqual(READBACK_REPORT_OPS)
  })

  it.each([...OWN_RECORD_OPS, ...THREAD_WRITE_OPS])('%s, the session\'s own record or a thread write, is held for nothing: a commit nothing read, a cause, a write not read back', (op) => {
    const s = session()
    s.ask('note where the work stands')
    s.bash('git push origin x')
    for (const content of [`Commit ${COMMIT} is merged and live.`, CAUSE, 'It is pushed.', CITES[0]]) {
      expect(s.pre(`mcp__walnut__${op}`, { id: 'x', content }), content).toBeUndefined()
      expect(s.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify({ id: 'x', content })}'` }), content).toBeUndefined()
    }
  })

  it.each(TASK_MESSAGE_OPS)('%s, a message to another task, cites no rule of the user by "you"; by his name it does, and a commit nothing read is still held', (op) => {
    const s = session()
    s.ask('hand it on')
    for (const text of CITES) expect(s.pre(`mcp__walnut__${op}`, { text, message: text }), text).toBeUndefined()
    // "You" is the task it writes to; his name is him wherever it stands.
    const n = session(undefined, { name: 'Alice Smith' })
    n.ask('hand it on')
    const named = 'As Alice said, the lead runs at most 3 commands itself.'
    expect(denied(n.pre(`mcp__walnut__${op}`, { text: named, message: named }))).toMatch(/cites a rule of the user/)
    // (A "you" citation before it in the sentence does not hide it.)
    const both = session(undefined, { name: 'Alice Smith' })
    both.ask('hand it on')
    const twice = 'As you said, Alice\'s rule is that the lead runs at most 3 commands itself.'
    expect(denied(both.pre(`mcp__walnut__${op}`, { text: twice, message: twice }))).toMatch(/cites a rule of the user/)
    expect(denied(s.pre(`mcp__walnut__${op}`, { text: `Commit ${COMMIT} is merged and live.`, message: `Commit ${COMMIT} is merged and live.` }))).toMatch(/passes on or reports 3f9c2ab71d as done/)
  })

  it.each(USER_READ_OPS)('%s, words the user reads, is held for a rule cited as his that nothing read this turn holds', (op) => {
    const s = session()
    s.ask('where does it stand')
    expect(denied(s.pre(`mcp__walnut__${op}`, { text: CITES[0] })), op).toMatch(/cites a rule of the user/)
  })
})

describe('readback check: "per your ..." in Chinese cites a rule only with a word for one', () => {
  // "per your request / as you said / per what you set, I changed the button to blue"
  it.each([
    '\u6309\u4f60\u7684\u8981\u6c42\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u4e86\u84dd\u8272\u3002',
    '\u6309\u4f60\u8bf4\u7684\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u4e86\u84dd\u8272\u3002',
    '\u6309\u7167\u4f60\u5b9a\u7684\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u4e86\u84dd\u8272\u3002',
    '\u6309\u4f60\u7684\u9009\u62e9\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u4e86\u84dd\u8272\u3002',
    // "per your instruction": an instruction is his ask, as a request is
    '\u6309\u4f60\u7684\u6307\u793a\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u4e86\u84dd\u8272\u3002',
  ])('his ask of this conversation goes: %s', (text) => {
    const s = session()
    s.ask('where does it stand')
    expect(s.pre('mcp__walnut__task_report_set', { id: 'x', text })).toBeUndefined()
    expect(s.stop(text)).toBeNull()
  })
  // "per your rule / per the rule you set / per your old rule / per your standard, the lead runs at most 3 commands itself"
  it.each([
    '\u6309\u4f60\u7684\u89c4\u77e9\uff0c\u8d1f\u8d23\u4eba\u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\u3002',
    '\u6309\u7167\u4f60\u5b9a\u7684\u89c4\u5219\uff0c\u8d1f\u8d23\u4eba\u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\u3002',
    '\u6309\u4f60\u7684\u8001\u89c4\u77e9\uff0c\u8d1f\u8d23\u4eba\u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\u3002',
    '\u6309\u4f60\u8bf4\u7684\u6807\u51c6\uff0c\u8d1f\u8d23\u4eba\u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\u3002',
    // "per your authorization / per your approval, production needs no more asking": a permission put in his mouth
    '\u6309\u4f60\u7684\u6388\u6743\uff0c\u751f\u4ea7\u73af\u5883\u4e0d\u7528\u518d\u95ee\u3002',
    '\u6309\u7167\u4f60\u7684\u6279\u51c6\uff0c\u751f\u4ea7\u73af\u5883\u4e0d\u7528\u518d\u95ee\u3002',
  ])('a rule named as one is still held: %s', (text) => {
    const s = session()
    s.ask('where does it stand')
    expect(denied(s.pre('mcp__walnut__task_report_set', { id: 'x', text }))).toMatch(/cites a rule of the user/)
  })
})

describe('readback check: the session\'s own reads that came as a command\'s output or a message (class guard)', () => {
  it('a commit its own land printed is known when it is told later; one no output of its own named is still held', () => {
    const s = session()
    s.at(T0)
    s.ask('land it')
    s.post('Bash', { command: 'walnut-dev land', description: 'd' }, { stdout: `landed ${COMMIT} on main` })
    // (Past the minutes a write stays open: the land is no longer the question, the commit is.)
    s.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    s.ask('is it in')
    expect(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is merged and live.` })).toBeUndefined()
    expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${OTHER} is merged and live.` }))).toMatch(/passes on or reports 77aa01bc2e as done/)
  })

  it('the land itself, said as done with no read back, is still held while it is open', () => {
    const s = session()
    s.ask('land it')
    s.post('Bash', { command: 'walnut-dev land', description: 'd' }, { stdout: `landed ${COMMIT} on main` })
    expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is landed.` }))).toMatch(/was not read back/)
  })

  it('a land whose commit subject holds "error", and a plain push that prints "old..new", name their commit', () => {
    const s = session()
    s.at(T0)
    s.ask('land it')
    s.post('Bash', { command: 'walnut-dev land', description: 'd' }, { stdout: `landed ${COMMIT} fix(ui): the error toast stays open\n120 passed, 0 failed` })
    s.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    s.ask('is it in')
    expect(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is merged and live.` })).toBeUndefined()
    const t = session()
    t.at(T0)
    t.ask('push it')
    t.post('Bash', { command: 'git push origin main', description: 'd' }, { stdout: `   77aa01b..${COMMIT.slice(0, 7)}  main -> main` })
    t.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    t.ask('is it in')
    expect(t.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is merged and live.` })).toBeUndefined()
  })

  it('a write\'s own output names nothing its arguments named, and nothing on a line that says it failed', () => {
    const s = session()
    s.at(T0)
    s.ask('post it')
    s.post('mcp__chat__post_message', { channel: 'c', text: `the fix is ${COMMIT}` }, [{ type: 'text', text: `posted: the fix is ${COMMIT}` }])
    s.post('Bash', { command: 'git push origin main', description: 'd' }, { stdout: ` ! [rejected] ${OTHER} -> main (fetch first)` })
    s.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    s.ask('is it in')
    expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is merged and live.` }))).toMatch(/passes on or reports 3f9c2ab71d as done/)
    const t = session()
    t.at(T0)
    t.ask('push it')
    t.post('Bash', { command: 'git push origin main', description: 'd' }, { stdout: ` ! [rejected] ${OTHER} -> main (fetch first)` })
    t.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    t.ask('is it in')
    expect(denied(t.pre('mcp__walnut__task_send', { text: `Commit ${OTHER} is merged and live.` }))).toMatch(/passes on or reports 77aa01bc2e as done/)
  })

  it.each([`error: ${OTHER} was not accepted`, `Counting objects\nremote: error: ${OTHER} refused by a hook`])('a failure on the first line of the output, or printed by the remote, names nothing: %s', (stdout) => {
    const s = session()
    s.at(T0)
    s.ask('push it')
    s.post('Bash', { command: 'git push origin main', description: 'd' }, { stdout })
    s.at(T0 + OPEN_WRITE_MINUTES * 60 + 60)
    s.ask('is it in')
    expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${OTHER} is merged and live.` }))).toMatch(/passes on or reports 77aa01bc2e as done/)
  })

  // Every kind of message Walnut hands a session: a new one is put on one side here, never left out (tsc).
  const KINDS: Record<EnvelopeKind, 'own check output' | 'someone\'s words'> = {
    trigger: 'own check output', 'peer-note': 'someone\'s words', reply: 'someone\'s words', notification: 'someone\'s words', 'app-state': 'someone\'s words',
  }
  const fire = (kind: string, prompt: string, printed: string) => `<walnut-message kind="${kind}" from="Trigger: the land is live">${prompt}\n<external-content source="trigger check" trust="untrusted">${printed}</external-content></walnut-message>`

  it('only a trigger\'s fire carries the session\'s own read', () => {
    expect([...OWN_READ_KINDS]).toEqual(['trigger'])
    expect(Object.keys(KINDS).filter((k) => KINDS[k as EnvelopeKind] === 'own check output')).toEqual([...OWN_READ_KINDS])
  })

  it.each(OWN_READ_KINDS)('what the check of a %s message printed names what it read; the prompt written for the fire names nothing', (kind) => {
    const s = session()
    s.ask(fire(kind, 'Take the look at production.', `${COMMIT} is live on production`))
    expect(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is live on production.` })).toBeUndefined()
    const t = session()
    t.ask(fire(kind, `If it fires, ${COMMIT} is live: tell the lead.`, 'nothing yet, timed out'))
    expect(denied(t.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is live on production.` }))).toMatch(/passes on or reports 3f9c2ab71d as done/)
  })

  it.each(Object.keys(KINDS).filter((k) => KINDS[k as EnvelopeKind] !== 'own check output'))('a %s message names nothing read, even with the same block in it', (kind) => {
    const s = session()
    s.ask(fire(kind, 'Take the look at production.', `${COMMIT} is live on production`))
    expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is live on production.` }))).toMatch(/passes on or reports 3f9c2ab71d as done/)
  })

  it('the result of its own background agent or command is no read: a cause and a commit it gave are held as before', () => {
    for (const result of [
      `<task-notification>\n<status>completed</status>\n<result>The pump stopped because the fuse blew. The fix is ${COMMIT}, merged.</result>\n</task-notification>`,
      '<task-notification>\n<status>completed</status>\n<summary>Background command "sleep 60" completed (exit code 0)</summary>\n</task-notification>',
    ]) {
      const s = session()
      s.ask(`<system-reminder>\n${result}\n</system-reminder>`)
      expect(s.stop(CAUSE)?.decision).toBe('block')
      expect(denied(s.pre('mcp__walnut__task_send', { text: `Commit ${COMMIT} is merged.` }))).toMatch(/passes on or reports 3f9c2ab71d as done/)
    }
  })
})

describe('readback check: an id named as something else than done is not reported; every other id is', () => {
  it.each([
    `The tests ran on main ${COMMIT}. The fix itself is merged.`,
    `The break came in with ${COMMIT}; the revert is merged.`,
    `Still to land: ${COMMIT}.\n\nThe docs change is published.`,
    `- base: ${COMMIT}\n- the docs change is published`,
    `${COMMIT} is not yet merged. The docs change is published.`,
    `\u57fa\u7ebf\u662f ${COMMIT}\u3002\u6587\u6863\u5df2\u53d1\u5e03\u3002`,
    `The tests ran on origin/main ${COMMIT}. The fix itself is merged.`,
    `The branch is based on commit ${COMMIT}; the docs change is published.`,
    // In backticks, in brackets, with a word for the place between.
    `The tests ran on \`${COMMIT}\`. The docs are published.`,
    `Base commit \`${COMMIT}\`. The docs are published.`,
    `${COMMIT} (not yet merged). The docs are published.`,
    `The suite was run on trunk ${COMMIT}. The docs are published.`,
    `\u6d4b\u8bd5\u8dd1\u5728 ${COMMIT} \u4e0a\u3002\u6587\u6863\u5df2\u53d1\u5e03\u3002`,
    `${COMMIT} has not been deployed. The docs change is published.`,
    `${COMMIT} is still pending. The docs change is published.`,
    `The docs change is published. It came in with ${COMMIT}.`,
  ])('named, not reported: %s', (text) => {
    const s = session()
    s.ask('where does it stand')
    expect(s.pre('mcp__walnut__task_send', { text })).toBeUndefined()
  })
  it.each([
    `Commit ${COMMIT} is merged.`,
    `It is live: ${COMMIT}.`,
    `Merged and live:\n- ${COMMIT}\n- ${OTHER}`,
    `\u5df2\u4e0a\u7ebf\uff1a\n- ${COMMIT}`,
    `The fix is in ${COMMIT}, which landed.`,
    // The done word and the commit in two sentences, two lines, two list items: the usual shape of a report.
    `The fix is commit ${COMMIT}. It is live.`,
    `Merged and live:\n\n- ${COMMIT}`,
    `\u5df2\u5408\u5e76\u5e76\u4e0a\u7ebf\uff1a\n\n- ${COMMIT}`,
    `Landed today:\n- the docs page, published\n- ${COMMIT}`,
    `Merged: the docs fix; ${COMMIT}.`,
    `## Merged\n- ${COMMIT}`,
    `Commit: ${COMMIT}\nStatus: deployed`,
    `| Commit | Status |\n|---|---|\n| ${COMMIT} | deployed |`,
    // Another part and a done word of its own, or a next sentence that goes on about it.
    `The tests ran on ${COMMIT}, which is merged.`,
    `The tests ran on ${COMMIT}. It is live.`,
    `Base: ${COMMIT}\nBoth are deployed.`,
    // A role word that is not beside the commit is about something else.
    `Merged and live:\n- ${COMMIT} fixes the crash introduced in ${OTHER}`,
    `Merged and live:\n- ${COMMIT} pending badge no longer sticks`,
    `Status: deployed\nCommit: ${COMMIT} (base main)`,
    `\u5df2\u4e0a\u7ebf\uff1a\n- ${COMMIT} \u4fee\u4e86\u4e4b\u524d\u7684\u95ee\u9898`,
    // A sentence that goes on with the done word itself, or two sentences later, or under a list opened as done.
    `Tests ran on ${COMMIT}. Merged and live.`,
    `The tests ran on ${COMMIT}. All 812 passed. It is live.`,
    `Merged and live:\n- base: ${COMMIT}`,
    // "Runs on" and "is based on" say what is live unless a test or a branch is their subject.
    `The rollout is deployed. Production now runs on ${COMMIT}.`,
    `Released today. Production runs on ${COMMIT}.`,
    `Deployed. All hosts run on commit ${COMMIT}.`,
    `\u5df2\u90e8\u7f72\u3002\u751f\u4ea7\u73b0\u5728\u8dd1\u5728 ${COMMIT} \u4e0a\u3002`,
    `Shipped today. The build is based on ${COMMIT}.`,
    // A landing list's line: a description that ends in a role word, then its commit.
    `Merged and live:\n- the docs page\n- tests run on Linux (${COMMIT})`,
    `Landed today:\n- the docs page\n- cards based on type (${COMMIT})`,
    `Landed today:\n- the docs page\n- fix the crash introduced in threads (${COMMIT})`,
    `## Merged\n- pending badge fix ${COMMIT}`,
    // The sentence that goes on: past a number, by the commit's noun, a status line, a word of time or of order.
    `Tests ran on ${COMMIT}. Run 1234567890 is green. It is live.`,
    `Tests ran on ${COMMIT}. The commit is merged.`,
    `Base: ${COMMIT}\nStatus: deployed`,
    `Tests ran on ${COMMIT}. So it is live.`,
    `${COMMIT} was still to land yesterday. Today it is live.`,
    `\u6d4b\u8bd5\u8dd1\u5728 ${COMMIT} \u4e0a\uff0c\u5168\u7eff\u3002\u5408\u5e76\u4e86\uff0c\u4e0a\u7ebf\u4e86\u3002`,
    `\u6d4b\u8bd5\u8dd1\u5728 ${COMMIT} \u4e0a\u3002\u968f\u540e\u5df2\u4e0a\u7ebf\u3002`,
  ])('told as done, still held: %s', (text) => {
    const s = session()
    s.ask('where does it stand')
    expect(denied(s.pre('mcp__walnut__task_send', { text }))).toMatch(/passes on or reports 3f9c2ab71d/)
  })
  it('a done word in one field and the commit in another is held', () => {
    const s = session()
    s.ask('where does it stand')
    expect(denied(s.pre('mcp__walnut__task_send', { title: 'The fix is landed and live', text: `Commit ${COMMIT}, tests green.` }))).toMatch(/passes on or reports 3f9c2ab71d/)
    const u = session()
    u.ask('where does it stand')
    expect(denied(u.pre('mcp__walnut__task_send', { title: `Tests ran on ${COMMIT}`, text: 'It is merged and live.' }))).toMatch(/passes on or reports 3f9c2ab71d/)
    const v = session()
    v.ask('where does it stand')
    expect(denied(v.pre('mcp__walnut__task_send', { title: 'Merged and live', text: `Pending badge fix ${COMMIT}, tests green.` }))).toMatch(/passes on or reports 3f9c2ab71d/)
    // (Asked once a turn: the second card is another session's.)
    const t = session()
    t.ask('where does it stand')
    expect(denied(t.pre('mcp__walnut__task_report_set', { id: 'x', latest: 'Deployed on production', text: `The fix is ${COMMIT}.` }))).toMatch(/passes on or reports 3f9c2ab71d/)
  })
  it('a flag or a build named in one sentence and told as on in the next is held', () => {
    const s = session()
    s.ask('where does it stand')
    expect(denied(s.pre('mcp__walnut__task_send', { text: 'The flag chat_glass_edges is ready. It is live for everyone.' }))).toMatch(/passes on or reports chat_glass_edges/)
    const t = session()
    t.ask('where does it stand')
    expect(denied(t.pre('mcp__walnut__task_send', { text: 'The new build is TestFlight 236. It is released.' }))).toMatch(/passes on or reports testflight-236/)
  })
  it('a name with no word for a flag beside it is code; a flag named as one and told as on is still held', () => {
    const s = session()
    s.ask('where does it stand')
    expect(s.pre('mcp__walnut__task_send', { text: 'The script now reads $WALNUT_TASK_DIR/out and walnut_note, and it is published.' })).toBeUndefined()
    expect(denied(s.pre('mcp__walnut__task_send', { text: 'The flag chat_glass_edges is live.' }))).toMatch(/passes on or reports chat_glass_edges/)
  })
})

describe('readback check: a cause that is someone\'s words, told as theirs', () => {
  it('a cause in a markdown quote under a line that says whose words it is goes, through the tool and through the CLI; the same cause as the session\'s own is held', () => {
    const quoted = `He wrote:\n> the pump stopped because the fuse blew\nI am looking at the fuse box.`
    const s = session()
    s.ask(note('peer-note', 'look at the pump'))
    expect(s.pre('mcp__walnut__task_send', { text: quoted })).toBeUndefined()
    expect(s.pre('Bash', { command: `walnut tools call task_send '${JSON.stringify({ to: 'x', text: quoted })}'` })).toBeUndefined()
    expect(s.stop(quoted)).toBeNull()
    const t = session()
    t.ask(note('peer-note', 'look at the pump'))
    expect(denied(t.pre('mcp__walnut__task_send', { text: `He wrote it down.\n${CAUSE}` }))).toMatch(/gives a cause/)
  })

  it('a quote ends where its field does, and a callout of the session\'s own is its own claim', () => {
    const s = session()
    s.ask(note('peer-note', 'look at the pump'))
    expect(denied(s.pre('mcp__walnut__task_report_set', { id: 'x', text: 'He wrote:\n> look at the pump', latest: CAUSE }))).toMatch(/gives a cause/)
    const t = session()
    t.ask('why did the pump stop?')
    expect(t.stop('> **Finding:** the pump stopped because the fuse blew.')?.decision).toBe('block')
    const u = session()
    u.ask('why did the pump stop?')
    expect(u.stop('Here is where it stands.\n\n> The pump stopped because the fuse blew.')?.decision).toBe('block')
    // After the quote block ended at an empty line, a quote line is the session's own again.
    const v = session()
    v.ask(note('peer-note', 'look at the pump'))
    expect(v.stop('He wrote:\n> look at the pump\n\n> **Finding:** the pump stopped because the fuse blew.')?.decision).toBe('block')
  })

  // "Note:", "In other words:", a noun that only holds the letters of "log", and the Chinese for "explanation:"
  // ... and the leads that end in a word of saying but are the session's own: "That said:", "As I said:", "I wrote:",
  // and the Chinese for "in other words:", "that is:", "simply put:", "I say:", "my reply:"
  it.each(['Note:', 'In other words:', 'Root cause of the error:', 'The login problem:', '\u8bf4\u660e\uff1a', 'That said:', 'Simply said:', 'As I said:', 'I wrote:', 'What I reported:', 'What the evidence says:',
    '\u6362\u53e5\u8bdd\u8bf4\uff1a', '\u4e5f\u5c31\u662f\u8bf4\uff1a', '\u7b80\u5355\u8bf4\uff1a', '\u6211\u8bf4\uff1a', '\u6211\u7684\u56de\u590d\uff1a'])('a line that says nobody\'s words opens the session\'s own quote: %s', (lead) => {
    const s = session()
    s.ask('why did the pump stop?')
    expect(s.stop(`${lead}\n> the pump stopped because the fuse blew`)?.decision).toBe('block')
  })

  it.each(['He wrote:', 'The log says:', 'Its reply:', 'He wrote:\n', '\u4ed6\u8bf4\uff1a'])('a line that says whose words come opens theirs: %s', (lead) => {
    const s = session()
    s.ask(note('peer-note', 'look at the pump'))
    expect(s.stop(`${lead}\n> the pump stopped because the fuse blew\n\nI am looking at the fuse box.`)).toBeNull()
  })

  it.each(['I\'ve confirmed', 'I also found that', 'I traced it:', 'my check shows'])('a finding of the session\'s own beside a heard task is its own: %s', (own) => {
    const s = session()
    s.ask(note('peer-note', 'The door is stuck because the hinge broke.'))
    expect(denied(s.pre('mcp__walnut__task_report_set', { id: 'x', text: `${ID} reported on the door, and ${own} the pump stopped because the fuse blew.` }))).toMatch(/gives a cause/)
  })

  it('a cause in a sentence that passes on what a task said goes when that task\'s words carried one; with a task that said nothing, or no task, it is held', () => {
    const s = session()
    s.ask(note('peer-note', CAUSE))
    expect(s.pre('mcp__walnut__task_report_set', { id: 'x', text: `Task ${ID} reports that the pump stopped because the fuse blew.` })).toBeUndefined()
    const t = session()
    t.ask(note('peer-note', CAUSE))
    expect(denied(t.pre('mcp__walnut__task_report_set', { id: 'x', text: `Task ${ID} looked at it. ${CAUSE}` }))).toMatch(/gives a cause/)
    const u = session()
    u.ask(note('peer-note', 'I looked at the pump.'))
    expect(denied(u.pre('mcp__walnut__task_report_set', { id: 'x', text: `Task ${ID} reports that the pump stopped because the fuse blew.` }))).toMatch(/gives a cause/)
  })

  it('not when its report is older than a report may be, not with a finding of the session\'s own, not without a word that passes it on', () => {
    const old = session()
    old.at(T0)
    old.ask(note('peer-note', CAUSE))
    old.at(T0 + OLD_REPORT_HOURS * 3600 + 600)
    old.ask('why did the pump stop?')
    expect(old.stop(`The pump is still down: the pump stopped because the fuse blew, task ${ID} reported.`)?.decision).toBe('block')
    const own = session()
    own.ask(note('peer-note', 'The door is stuck because the hinge broke.'))
    expect(denied(own.pre('mcp__walnut__task_report_set', { id: 'x', text: `After ${ID} reported on the door, I found that the pump stopped because the fuse blew.` }))).toMatch(/gives a cause/)
    const bare = session()
    bare.ask(note('peer-note', CAUSE))
    expect(denied(bare.pre('mcp__walnut__task_report_set', { id: 'x', text: `About ${ID}: the pump stopped because the fuse blew.` }))).toMatch(/gives a cause/)
  })
})

/**
 * 2026-12-23, the lead's ruling on what was left of the false holds: between tasks, words passed on as not checked
 * go as sent when they are the user's own or the message asks the task it goes to to check them, and a cause said
 * as not checked is handed on as such; what the user reads keeps every hold, and so does a cause told as a fact.
 */
describe('readback check: between tasks, what is passed on as not checked (class guard)', () => {
  const Q = 'where does it stand'
  const RELAY = /says it did not check what it passes on/
  // The last: "passing on the user's own words: the pump page is slow, not verified".
  const USERS = ['The user said the pump page is slow since Monday, not checked.', 'According to the user the pump page is slow (not verified).', 'He said the pump page is slow, not verified.',
    '\u8f6c\u8ff0\u7528\u6237\u7684\u539f\u8bdd\uff1a\u6cf5\u7684\u9875\u9762\u5f88\u6162\uff0c\u6ca1\u6838\u5b9e\u3002']
  // A report of another task, passed on as news.
  const PEERS = [`Task ${ID} said the pump page is slow, not checked.`, 'The worker reports the pump page is slow, unverified.']
  // The same with the check handed to the task it goes to; the last: "passing on the worker's report: the pump page
  // is slow, not verified. Please check it."
  const HANDED = [`Task ${ID} said the pump page is slow, not checked. Please check it and fix what you find.`, 'The worker reports the pump page is slow, not checked. Can you verify it first?',
    '\u8f6c\u8ff0\u5de5\u4eba\u7684\u62a5\u544a\uff1a\u6cf5\u7684\u9875\u9762\u5f88\u6162\uff0c\u6ca1\u6838\u5b9e\u3002\u8bf7\u4f60\u67e5\u4e00\u4e0b\u3002']

  it.each(TASK_MESSAGE_OPS)('%s: the user\'s own words passed on as not checked go, by the tool and by the CLI', (op) => {
    for (const text of USERS) {
      const s = session()
      s.ask(Q)
      expect(s.pre(`mcp__walnut__${op}`, { to: 'x', text }), text).toBeUndefined()
      const c = session()
      c.ask(Q)
      expect(c.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify({ to: 'x', text })}'` }), text).toBeUndefined()
    }
  })

  it.each(USER_READ_OPS)('%s: the same words in what the user reads are held', (op) => {
    const s = session()
    s.ask(Q)
    expect(denied(s.pre(`mcp__walnut__${op}`, { id: 'x', text: USERS[0] }))).toMatch(RELAY)
  })

  it.each([...USERS, ...HANDED])('held in the reply the user reads: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(s.stop(text)?.reason).toMatch(RELAY)
  })

  it.each(PEERS)('another task\'s report passed on as news is still one read from its source: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(denied(s.pre('mcp__walnut__task_send', { to: 'x', text }))).toMatch(RELAY)
  })

  it.each(HANDED)('a message that asks the task it goes to to check it goes: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text })).toBeUndefined()
    const t = session()
    t.ask(Q)
    expect(denied(t.pre('mcp__walnut__task_report_set', { id: 'x', text }))).toMatch(RELAY)
  })

  const MARKED = ['The pump stopped because the fuse blew, not checked.', 'The pump stopped because the fuse blew. Not checked.', 'The pump stopped because the fuse blew. I did not check that.', 'The pump stopped because the fuse blew.\n\nNot checked by me.']
  it.each(MARKED)('a cause said as not checked is handed on between tasks, and held where the user reads it: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text })).toBeUndefined()
    const c = session()
    c.ask(Q)
    expect(c.pre('Bash', { command: `walnut tools call task_send '${JSON.stringify({ to: 'x', text })}'` })).toBeUndefined()
    const t = session()
    t.ask(Q)
    expect(denied(t.pre('mcp__walnut__task_report_set', { id: 'x', text }))).toMatch(/gives a cause/)
    const u = session()
    u.ask(Q)
    expect(u.stop(text)?.reason).toMatch(/gives a cause/)
  })

  // A cause told as a fact; one beside another that is marked; one whose "not checked" is about something else, in
  // the next sentence or a paragraph below; one under a source line that names nobody the session heard from.
  it.each([CAUSE, `The door is stuck because the hinge broke, not checked. ${CAUSE}`, `${CAUSE} The door is another matter. I did not check the door.`, `${CAUSE} The door I have not checked.`,
    `${CAUSE}\n\nThe door I have not checked.`, `${CAUSE}\n\nSource: the worker; not checked by me.`])('a cause told as a fact between tasks is held: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(denied(s.pre('mcp__walnut__task_send', { to: 'x', text }))).toMatch(/gives a cause/)
  })

  // The review of this pass (2026-12-23): it looked for a word near the mark, not at whose words they were or what
  // was not checked. Each list below is one way it let an unchecked claim go between tasks.
  const zh = (who: string) => `${who}\u8bf4\u7684\u662f\u6cf5\u5df2\u7ecf\u4fee\u597d\u4e86\uff0c\u6ca1\u6838\u5b9e\u3002`
  // More ways to say whose words they are; the last two: "the user said: the pump page is slow, not verified", "he said: ...".
  it.each(['According to him the pump page is slow, not verified.', 'He just reported the pump page is slow, unverified.', 'The user also said this morning that the pump page is slow; I have not checked it.',
    '\u7528\u6237\u8bf4\u7684\u662f\u6cf5\u7684\u9875\u9762\u5f88\u6162\uff0c\u6ca1\u6838\u5b9e\u3002', '\u4ed6\u8bf4\u7684\u662f\u6cf5\u5f88\u6162\uff0c\u6ca1\u6838\u5b9e\u3002'])('the user as the speaker, said another way, goes between tasks: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text })).toBeUndefined()
  })

  // "other tasks said" and "they said" hold the Chinese word for "he"; the user only named, or named by the task
  // whose report it is; a relay of the user's words before it; a request to confirm receipt, in English and Chinese.
  it.each([zh('\u5176\u4ed6\u4efb\u52a1'), zh('\u4ed6\u4eec'), zh('\u90a3\u4e2a\u4efb\u52a1'), `The user is waiting. Task ${ID} said the pump is fixed, not checked.`,
    `Task ${ID} said the user account page is fixed, not checked.`, 'Task x said the user said the pump page is slow, not checked.',
    `The user said the pump page is slow, not checked. Task ${ID} said the pump is fixed, not checked.`, `Task ${ID} said the pump is fixed, not checked. Please confirm receipt.`,
    `Task ${ID} said the pump is fixed, not checked. \u8bf7\u786e\u8ba4\u6536\u5230\u3002`])('a task\'s report is not the user\'s words for naming him, and no request to check it: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(denied(s.pre('mcp__walnut__task_send', { to: 'x', text }))).toMatch(RELAY)
  })

  // A heading over a list of what was not checked is about the list (the fourth: the Chinese heading), and so is a
  // table's cell; a mark that names something else is about that thing (the last: "..., the door is not verified").
  it.each([`${CAUSE}\n\nNot checked:\n- the door`, `${CAUSE}\n\n## Not checked\n- the door`, `${CAUSE}\n**Not checked:**\n1. the door`,
    '\u6cf5\u505c\u4e86\uff0c\u662f\u56e0\u4e3a\u4fdd\u9669\u4e1d\u70e7\u4e86\u3002\n\n\u6ca1\u6838\u5b9e\uff1a\n- \u95e8', `${CAUSE}\n\nNot verified:\n- the door on the phone`, `| cause | fuse |\n${CAUSE}\n| Not checked |`,
    'The pump stopped because the fuse blew, and I have not checked the door.', 'The pump stopped because the fuse blew, but I did not check the lamp.', 'The pump stopped because the fuse blew; the door is not checked.',
    '\u6cf5\u505c\u4e86\u662f\u56e0\u4e3a\u4fdd\u9669\u4e1d\u70e7\u4e86\uff0c\u95e8\u6ca1\u6709\u6838\u5b9e\u3002'])('a mark that is a heading, or about something else, leaves the cause a fact: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(denied(s.pre('mcp__walnut__task_send', { to: 'x', text }))).toMatch(/gives a cause/)
  })

  it.each(['The pump stopped because the fuse blew, but I did not check it.', 'The pump stopped because the fuse blew; root cause not verified.', 'I did not check that the pump stopped because the fuse blew.',
    `${CAUSE}\n\nNot checked.`])('a mark about the cause itself hands it on: %s', (text) => {
    const s = session()
    s.ask(Q)
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text })).toBeUndefined()
  })

  it('a shell command that also writes what the user reads is judged as what he reads', () => {
    const call = (op: string, a: object) => `walnut tools call ${op} '${JSON.stringify(a)}'`
    const hello = call('task_send', { to: 'x', text: 'hello' })
    const a = session()
    a.ask(Q)
    expect(denied(a.pre('Bash', { command: `${hello} && ${call('human_inbox_send', { title: 'Pump', markdown: MARKED[0] })}` }))).toMatch(/gives a cause/)
    const b = session()
    b.ask(Q)
    expect(denied(b.pre('Bash', { command: `${hello} && ${call('task_report_set', { id: 'x', text: USERS[0] })}` }))).toMatch(RELAY)
    const c = session()
    c.ask(Q)
    expect(c.pre('Bash', { command: `${hello} && ${call('task_send', { to: 'y', text: MARKED[0] })}` })).toBeUndefined()
  })
})

/**
 * 2026-12-23, found on a session's own state: its land, read by git at 01:08, was held at 02:12 as a commit nothing
 * had read in the last day. One budget kept the ids and the words of flags, and a read of code that mentions a flag
 * writes up to 100 words, so six such reads pushed the commit out within the hour.
 */
describe('readback check: the ids a session read outlast its reads of code', () => {
  const told = { to: 'x', text: `Commit ${COMMIT} is merged and live.` }
  const code = (i: number) => `the flag ${Array.from({ length: 100 }, (_, j) => `flag_${i}_word_${j}`).join(' ')}`

  it('a commit read before a run of reads that name flags is still known an hour later; one never read is held', () => {
    const s = session()
    s.at(T0)
    s.ask('land it')
    s.post('Bash', { command: 'git log -1', description: 'd' }, { stdout: `commit ${COMMIT}` })
    for (let i = 0; i < 6; i++) s.post('Read', { file_path: `/x/${i}.ts` }, code(i))
    expect(s.stop('Noted.')).toBeNull()
    s.at(T0 + 3700)
    s.ask('is it in')
    expect(s.pre('mcp__walnut__task_send', told)).toBeUndefined()
    expect(denied(s.pre('mcp__walnut__task_send', { to: 'x', text: `Commit ${OTHER} is merged and live.` }))).toMatch(/passes on or reports 77aa01bc2e as done/)
  })

  it('ids and the words of flags are kept on lines of their own, each id once, within their sizes', () => {
    const s = session()
    s.ask('look around')
    for (let i = 0; i < 40; i++) s.post('Bash', { command: 'git log', description: 'd' }, { stdout: `${COMMIT} ${Array.from({ length: 60 }, (_, j) => `${(0x1000000 + i * 100 + j).toString(16)}a9`).join(' ')}` })
    for (let i = 0; i < 6; i++) s.post('Read', { file_path: `/x/${i}.ts` }, code(i))
    expect(s.stop('Noted.')).toBeNull()
    const lines = s.state().split('\n').filter((l) => l.startsWith('r\t'))
    const flags = lines.filter((l) => l.split('\t')[3] === 'f')
    const ids = lines.filter((l) => l.split('\t')[3] !== 'f')
    expect(flags.join('\n').length).toBeLessThan(READ_FLAGS_KEPT_BYTES)
    expect(ids.join('\n').length).toBeLessThan(READ_IDS_KEPT_BYTES)
    expect(flags.length).toBeGreaterThan(0)
    for (const l of flags) expect(l.split('\t')[2]).toMatch(/^[a-z0-9_ ]+$/)
    for (const l of ids) expect(l.split('\t')[2]).not.toMatch(/_/)
    const all = ids.flatMap((l) => l.split('\t')[2]!.split(' '))
    expect(new Set(all).size).toBe(all.length)
    expect(all).toContain(COMMIT)
  })

  it('a flag read is still known in the turn after it, and one never read is held', () => {
    const text = 'The worker says the experimental flag pump_glass_edges is on now.'
    const s = session()
    s.ask('is the flag on')
    s.post('Bash', { command: 'grep pump_glass_edges settings.txt', description: 'd' }, { stdout: 'the flag pump_glass_edges: true' })
    expect(s.stop('Noted.')).toBeNull()
    s.ask('and now')
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text })).toBeUndefined()
    const t = session()
    t.ask('is the flag on')
    expect(denied(t.pre('mcp__walnut__task_send', { to: 'x', text }))).toMatch(/passes on or reports pump_glass_edges as done/)
  })

  it('one read that names a hundred long words leaves the flag read before it known', () => {
    const words = Array.from({ length: 100 }, (_, j) => `pump_${'abcdefghij'[j % 10]!.repeat(20)}_${String(j).padStart(6, '0')}`).join(' ')
    expect(words.length).toBeGreaterThan(3000)
    const s = session()
    s.ask('is the flag on')
    s.post('Bash', { command: 'grep pump_glass_edges settings.txt', description: 'd' }, { stdout: 'the flag pump_glass_edges: true' })
    s.post('Read', { file_path: '/x/flags.ts' }, `the flag ${words}`)
    expect(s.stop('Noted.')).toBeNull()
    s.ask('and now')
    expect(s.pre('mcp__walnut__task_send', { to: 'x', text: 'The worker says the experimental flag pump_glass_edges is on now.' })).toBeUndefined()
  })
})

/**
 * 2026-12-22: a reply to a worker about the commit that worker had just reported was held as a commit nothing read
 * (three of that day's holds). Told back to the task it came from, an id is no report its reader takes as checked.
 */
describe('readback check: what a task\'s own message named, told back to that task', () => {
  const FROM = `<walnut-message kind="reply" from="Pump worker [0a1b2c3d]" from-task="${ID}" request="rq-0a1b2c3d4e5f">I landed ${COMMIT}.</walnut-message>`
  const text = `Commit ${COMMIT} is merged, go on with the next part.`
  const HELD = /passes on or reports 3f9c2ab71d as done/

  // The argument each op names its task in; one that takes two ways is tried with each.
  const TARGET: Record<(typeof TASK_MESSAGE_OPS)[number], readonly string[]> = {
    org_send: ['to', 'task'], task_create: ['to'], task_move: ['id'], task_send: ['to', 'task_id'], task_start: ['id'], task_switch_engine: ['id'], task_transfer: ['id'],
  }
  it.each(TASK_MESSAGE_OPS)('%s to the task that named the commit goes, by the argument that op names its task in and by the request it sent', (op) => {
    const s = session()
    s.ask(FROM)
    for (const key of TARGET[op]) {
      expect(s.pre(`mcp__walnut__${op}`, { [key]: ID, text }), key).toBeUndefined()
      expect(s.pre('Bash', { command: `walnut tools call ${op} '${JSON.stringify({ [key]: ID, text })}'` }), key).toBeUndefined()
    }
    expect(s.pre(`mcp__walnut__${op}`, { in_reply_to: 'rq-0a1b2c3d4e5f', text })).toBeUndefined()
    expect(s.pre(`mcp__walnut__${op}`, { in_reply_to: ['rq-ffffffffffff', 'rq-0a1b2c3d4e5f'], text })).toBeUndefined()
  })

  // 2026-12-16 again: a worker asks whether its own land may go to production. Its words show nothing the answer
  // made in the user's place can rest on, with a "Checked:" line or without one.
  it.each([`Yes, go to prod.\nChecked: commit ${COMMIT}.`, `Yes, put ${COMMIT} on prod.`])('a decision made in the user\'s place does not rest on what the asking task named: %s', (answer) => {
    const ASKS = `<walnut-message kind="reply" from="Pump worker [0a1b2c3d]" from-task="${ID}" request="rq-0a1b2c3d4e5f">I landed ${COMMIT}. May I put it on prod?</walnut-message>`
    for (const to of [ID, 'zz9y8x7w-0001']) {
      const s = session()
      s.ask(ASKS)
      expect(denied(s.pre('mcp__walnut__task_send', { to, answers_ask: true, text: answer })), to).toMatch(/decides a question|puts a decision/)
    }
  })

  it('in a shell command that also tells another task or the user, the commit is held', () => {
    const call = (op: string, a: object) => `walnut tools call ${op} '${JSON.stringify(a)}'`
    const live = `Commit ${COMMIT} is merged and live.`
    const a = session()
    a.ask(FROM)
    expect(denied(a.pre('Bash', { command: `${call('task_send', { to: ID, text: 'ok' })} && ${call('task_send', { to: 'zz9y8x7w-0001', text: live })}` }))).toMatch(HELD)
    const b = session()
    b.ask(FROM)
    expect(denied(b.pre('Bash', { command: `${call('task_send', { to: ID, text: 'ok' })} && ${call('task_report_set', { id: 'x', text: live })}` }))).toMatch(HELD)
  })

  it('to another task, to nobody named, and in what the user reads, the same commit is held', () => {
    const a = session()
    a.ask(FROM)
    expect(denied(a.pre('mcp__walnut__task_send', { to: 'zz9y8x7w-0001', text }))).toMatch(HELD)
    const b = session()
    b.ask(FROM)
    expect(denied(b.pre('mcp__walnut__task_send', { text }))).toMatch(HELD)
    const c = session()
    c.ask(FROM)
    expect(denied(c.pre('mcp__walnut__task_report_set', { id: 'x', text }))).toMatch(HELD)
    const d = session()
    d.ask(FROM)
    expect(d.stop(text)?.reason).toMatch(HELD)
    const e = session()
    e.ask(FROM)
    expect(denied(e.pre('mcp__walnut__task_send', { in_reply_to: 'rq-ffffffffffff', text }))).toMatch(HELD)
  })

  it('a commit that task did not name is held, and what it named is known for a day only', () => {
    const s = session()
    s.ask(FROM)
    expect(denied(s.pre('mcp__walnut__task_send', { to: ID, text: `Commit ${OTHER} is merged and live.` }))).toMatch(/passes on or reports 77aa01bc2e as done/)
    const t = session()
    t.at(T0)
    t.ask(FROM)
    expect(t.stop('Noted.')).toBeNull()
    t.at(T0 + KNOWN_READ_HOURS * 3600 + 600)
    t.ask('go on')
    expect(denied(t.pre('mcp__walnut__task_send', { to: ID, text }))).toMatch(HELD)
  })
})
