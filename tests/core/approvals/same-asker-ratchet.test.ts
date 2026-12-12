/**
 * A host's word speaks for its own session only, never for the task
 * (src/core/approvals/same-asker.ts).
 *
 * The class this guards: "an asker and an ask are matched as the same asker by their task alone".
 * A box that leads a host takes a session its copy lacks on the host's word (`hostWord`), and the
 * host names the task. Matched by the task alone, a host could name another host's task and
 * replace, withdraw or read about the asks of that task's real sessions. So:
 *
 *   1. the rule is one function, and its table is fixed here;
 *   2. the places that match an asker to an ask call it (a place that stops calling it is red);
 *   3. every other comparison of a task id in the approvals source is listed with its reason: a
 *      new one is red until it calls the function or is listed;
 *   4. the single-use fence tells a session known by its host's word nothing of an ask that is
 *      not its own.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sameAsker } from '../../../src/core/approvals/same-asker.js'
import { fenceRefusal, ownPending } from '../../../src/core/approvals/single-use-fence.js'
import { notAskerWhy } from '../../../src/core/approvals/withdraw.js'
import type { ApprovalRecord, ApprovalsFile } from '../../../src/core/approvals/types.js'

const ROOT = path.resolve(__dirname, '../../..')
const TASK = 'task-marina'
const copyKnown = { host: 'plain-box', taskId: TASK, sessionId: 'sess-plain' }
const copyKnownOther = { host: 'build-box', taskId: TASK, sessionId: 'sess-build' }
const hostWord = { host: 'build-box', taskId: TASK, sessionId: 'sess-new', hostWord: true as const }

describe('the one rule', () => {
  it('neither side is a host\'s word: the task speaks, as before the mark existed', () => {
    expect(sameAsker(copyKnown, copyKnownOther)).toBe(true)
    expect(sameAsker({ taskId: TASK }, copyKnown)).toBe(true)
    expect(sameAsker(copyKnown, { ...copyKnown, taskId: 'task-acme' })).toBe(false)
    // No task on either side is no match: a place that counts a session with no task says so itself.
    expect(sameAsker({ sessionId: 's' }, { sessionId: 's' })).toBe(false)
    expect(sameAsker({}, {})).toBe(false)
  })

  it('either side is a host\'s word: only the same session on the same host, under the same task', () => {
    expect(sameAsker(hostWord, { ...hostWord })).toBe(true)
    // The mark on one side only (the box's copy knows the session by now): still that very session.
    expect(sameAsker(hostWord, { host: 'build-box', taskId: TASK, sessionId: 'sess-new' })).toBe(true)
    for (const [a, b] of [[hostWord, copyKnown], [copyKnown, hostWord], [hostWord, copyKnownOther], [copyKnownOther, hostWord]] as const) expect(sameAsker(a, b)).toBe(false)
    expect(sameAsker(hostWord, { ...hostWord, sessionId: 'sess-new-2' })).toBe(false)
    expect(sameAsker(hostWord, { ...hostWord, host: 'plain-box' })).toBe(false)
    expect(sameAsker(hostWord, { ...hostWord, taskId: 'task-acme' })).toBe(false)
    expect(sameAsker({ taskId: TASK, hostWord: true }, { taskId: TASK })).toBe(false)
  })

  it('a place that needs the very session (a consume) gets it for every asker', () => {
    expect(sameAsker(copyKnown, { ...copyKnown }, 'session')).toBe(true)
    expect(sameAsker(copyKnown, copyKnownOther, 'session')).toBe(false)
    expect(sameAsker(copyKnown, { ...copyKnown, host: 'build-box' }, 'session')).toBe(false)
    expect(sameAsker({ taskId: TASK, host: 'h' }, { taskId: TASK, host: 'h' }, 'session')).toBe(false)
    expect(sameAsker(hostWord, { ...hostWord }, 'session')).toBe(true)
  })
})

const ask = (id: string, requester: ApprovalRecord['requester'], over: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  id, what: 'Deploy the acme docs', digest: 'd', mode: 'tap', requester, singleUse: true, untilBack: true,
  createdAt: new Date(1_000_000).toISOString(), expiresAt: new Date(9_000_000_000).toISOString(), status: 'pending', waitTokenHash: 'h', ...over,
})
const file = (...approvals: ApprovalRecord[]): ApprovalsFile => ({ version: 1, approvals })
const NOW = 1_060_000
const HERE = { lastSeenAt: NOW, streaming: false }

describe('the places that match an asker to an ask', () => {
  it('replace: a host\'s word replaces only its own session\'s ask, and only it replaces that one', () => {
    const theirs = ask('apr-theirs', copyKnown)
    const mine = ask('apr-mine', hostWord)
    const f = file(theirs, mine)
    expect(ownPending(f, { requester: hostWord })).toEqual([mine])
    expect(ownPending(f, { requester: copyKnownOther })).toEqual([theirs])
    expect(ownPending(f, { requester: { ...hostWord, sessionId: 'sess-new-2' } })).toEqual([])
  })

  it('withdraw with no token: the same', () => {
    const seen = { identity: 'verified' as const }
    expect(notAskerWhy({ requester: copyKnown }, { ...copyKnownOther, ...seen })).toBeUndefined()
    expect(notAskerWhy({ requester: copyKnown }, { ...hostWord, ...seen })).toMatch(/another session asked it/)
    expect(notAskerWhy({ requester: hostWord }, { ...copyKnownOther, ...seen })).toMatch(/another session asked it/)
    expect(notAskerWhy({ requester: hostWord }, { ...hostWord, sessionId: 'sess-new-2', ...seen })).toMatch(/another session asked it/)
    expect(notAskerWhy({ requester: hostWord }, { ...hostWord, ...seen })).toBeUndefined()
    expect(notAskerWhy({ requester: copyKnown }, { ...copyKnown, taskId: 'task-acme', ...seen })).toBe('another task asked it')
  })

  it('the fence tells a host\'s word nothing of an ask that is not its own: no id, no task, no end', () => {
    const theirs = ask('apr-theirs', copyKnown, { what: 'Rotate the marina key' })
    const refusal = fenceRefusal(file(theirs), { singleUse: true, requester: hostWord, what: 'Rotate the marina key', ring: false }, NOW, HERE)!
    expect(refusal.code).toBe('biometric_pending')
    expect(refusal.message).toMatch(/^Another single-use approval is pending on the person's devices\. Nothing was sent/)
    for (const secret of ['apr-theirs', TASK, 'Rotate', 'until', 'sess-plain', 'plain-box']) expect(refusal.message, secret).not.toContain(secret)
    expect(refusal.owner).toBeUndefined()
    // The same step of another session is not "this same step": held, never final.
    expect(refusal.holdable).toBe(true)
  })

  it('the fence names its own session\'s ask to a host\'s word, and another session\'s denials are not its history', () => {
    const own = fenceRefusal(file(ask('apr-mine', hostWord)), { singleUse: true, requester: hostWord, what: 'Deploy the acme docs', ring: false }, NOW, HERE)!
    expect(own.message).toContain('This task already has a single-use approval pending on the person\'s devices (apr-mine')
    expect(own.notHeld).toBe('same_pending')
    const denied = ask('apr-denied', copyKnown, { status: 'denied', answer: { decision: 'deny', at: new Date(NOW - 10_000).toISOString(), mode: 'tap', device: { name: 'Phone', kind: 'iphone' } } })
    // He did nothing since that no.
    const BEFORE = { lastSeenAt: NOW - 20_000, streaming: false }
    const step = { singleUse: true, what: 'Deploy the acme docs', ring: false as const }
    // Without the mark, as before: the task's own denial is its history, named and final.
    const task = fenceRefusal(file(denied), { ...step, requester: copyKnownOther }, NOW, BEFORE)!
    expect(task.notHeld).toBe('denied')
    expect(task.message).toContain('apr-denied')
    // His no to the task's real session is not a no to the session a host named, and its id is not told to it.
    const named = fenceRefusal(file(denied), { ...step, requester: hostWord }, NOW, BEFORE)!
    expect(named.holdable).toBe(true)
    expect(named.message).not.toContain('apr-denied')
    // The other way: a host's word denied a step does not close that step for the task's real sessions.
    const hostDenied = ask('apr-host-denied', hostWord, { status: 'denied', answer: denied.answer })
    const real = fenceRefusal(file(hostDenied), { ...step, requester: copyKnown }, NOW, BEFORE)!
    expect(real.holdable).toBe(true)
    expect(real.message).not.toContain('apr-host-denied')
  })
})

/** The approvals source: the store and its helpers, the approvals routes, the led asks gateway. */
function approvalsSource(): string[] {
  const dir = (rel: string, keep: (name: string) => boolean) => fs.readdirSync(path.join(ROOT, rel)).filter((n) => n.endsWith('.ts') && keep(n)).map((n) => `${rel}/${n}`)
  return [
    ...dir('src/core/approvals', () => true),
    ...dir('src/web/routes', (n) => n.startsWith('approvals') || n === 'bridge-approvals.ts'),
    ...dir('src/core/leader', (n) => n.startsWith('led-asks')),
  ].sort()
}

/** A task id on either side of `===` or `!==` (a `typeof x.taskId === 'string'` is not one). */
const COMPARES_TASK = /\btaskId\b\s*[)?]?\s*[!=]==|[!=]==\s*[\w.?!]*\btaskId\b/

function taskComparisons(): Array<{ file: string; line: string }> {
  const out: Array<{ file: string; line: string }> = []
  for (const file of approvalsSource()) {
    for (const raw of fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')) {
      const line = raw.trim()
      if (/^(\*|\/\/|\/\*)/.test(line)) continue
      if (COMPARES_TASK.test(line.replace(/typeof [\w.]+ [!=]== '\w+'/g, ''))) out.push({ file, line })
    }
  }
  return out
}

/** Every comparison of a task id that does not go through sameAsker: the line's own words, and why it need not. */
const KNOWN: Record<string, Array<{ has: string; why: string }>> = {
  'src/core/approvals/same-asker.ts': [
    { has: 'if (!a.taskId || a.taskId !== b.taskId) return false', why: 'the rule itself: the one place a task id decides who an asker is' },
  ],
  'src/core/approvals/store.ts': [
    { has: 'a.requester.taskId !== taskId || a.unasked', why: 'withdrawTaskAsks: a task that finished or was deleted takes back every ask made under its id. Walnut\'s own event, no asker calls it' },
    { has: 'value.taskId === requester.taskId && value.host === requester.host', why: 'singleUseDetailMatches: an ask\'s own envelope against its own requester, session and host too' },
  ],
  'src/core/approvals/ask-again.ts': [
    { has: 'a.requester.sessionId === r.sessionId && a.requester.taskId === r.taskId', why: 'a copy of the same asking write: session, task, host and identity all equal, a bare script\'s undefined ones too, and the write\'s own hash. Stricter than the rule for every asker' },
  ],
  'src/core/approvals/cli-core.ts': [
    { has: 'env.taskId !== req.taskId', why: 'the asking command reads the record\'s envelope against the record\'s own requester: one record, no second asker' },
  ],
  'src/core/approvals/held-asks.ts': [
    { has: 'h.requester.taskId === s.taskId', why: 'a held ask of the leader against a step of its task: held asks exist only on the leader (a led ask is never held), where no asker carries hostWord' },
  ],
  'src/core/approvals/single-use-fence.ts': [
    { has: 'reserved.taskId !== input.requester.taskId', why: 'a held ask released just now, on the leader only: store.ts passes none for a led ask' },
  ],
  'src/core/approvals/led-mirror-effects.ts': [
    { has: 'own.requester.taskId === led.requester.taskId', why: 'sameAsk: the leader\'s own ask against a mirror of the same asking write. The session is compared for every asker, with the write\'s hash, which only the asking call holds; the host is not (the two boxes may name one host differently)' },
  ],
  'src/core/approvals/tell-asker.ts': [
    { has: 'own.taskId === rec.requester.taskId && await fromHost(', why: 'targetSession: this server\'s own record of the session a hostWord ask names, its task and its host (through fromHost, for two names of one host)' },
  ],
  'src/web/routes/approvals-led.ts': [
    { has: 'if (task.id === requester.taskId) requester.taskTitle = task.title', why: 'this box\'s own task read by the id the asker names: the title is taken only for the whole id' },
  ],
}

/** The places that match an asker to an ask, and how often each calls the rule. */
const CALLS: Record<string, number> = {
  'src/core/approvals/store.ts': 2, // the count of a task's asks waiting, a consume
  'src/core/approvals/single-use-fence.ts': 3, // ownPending (replace, the held sweep), a step's history, "this task already has"
  'src/core/approvals/withdraw.ts': 2, // a withdrawal with no token, and its words
  'src/core/approvals/away-asks.ts': 1, // a kept step asked since
}

describe('no place matches an asker to an ask by the task alone', () => {
  it('every comparison of a task id in the approvals source is the rule, or listed with its reason', () => {
    const hits = taskComparisons()
    const unlisted = hits.filter((h) => !(KNOWN[h.file] ?? []).some((k) => h.line.includes(k.has)))
    expect(unlisted, 'a new comparison of a task id: call sameAsker (same-asker.ts), or list it in KNOWN with why it is not an asker matched to an ask').toEqual([])
    const stale = Object.entries(KNOWN).flatMap(([file, rows]) => rows.filter((k) => !hits.some((h) => h.file === file && h.line.includes(k.has))).map((k) => `${file}: ${k.has}`))
    expect(stale, 'listed, and no longer in the source: remove the row').toEqual([])
    for (const rows of Object.values(KNOWN)) for (const k of rows) expect(k.why.length, k.has).toBeGreaterThan(20)
  })

  it('the places that match an asker to an ask call the rule', () => {
    const calls = Object.fromEntries(approvalsSource()
      .map((file) => [file, (fs.readFileSync(path.join(ROOT, file), 'utf8').match(/\bsameAsker\(/g) ?? []).length] as const)
      .filter(([file, n]) => n > 0 && file !== 'src/core/approvals/same-asker.ts'))
    expect(calls).toEqual(CALLS)
  })

  it('the guard sees a comparison written any of the usual ways', () => {
    for (const line of ['if (a.requester.taskId === b.taskId) x()', 'return caller.taskId !== rec.requester.taskId', 'x = y === rec.requester?.taskId', '(a.taskId) === b']) expect(COMPARES_TASK.test(line), line).toBe(true)
    for (const line of ['if (!rec.requester.taskId) return', 'const taskId = own?.taskId ?? rec.requester.taskId', 'sameAsker(a.requester, b)']) expect(COMPARES_TASK.test(line), line).toBe(false)
  })
})
