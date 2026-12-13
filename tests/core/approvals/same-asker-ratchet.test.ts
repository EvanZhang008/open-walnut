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
 *      not its own;
 *   5. a step's memory (its denials, its misses) is the task's for every asker: the one kind of
 *      place that matches by the task alone, because it only remembers and never acts. The places
 *      that ask for it are listed; a new one is red until it is listed as one that only remembers.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sameAsker } from '../../../src/core/approvals/same-asker.js'
import { fenceRefusal, notHeldNow, ownPending } from '../../../src/core/approvals/single-use-fence.js'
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

  it('a place that only remembers gets the task alone for every asker, a host\'s word or not', () => {
    for (const [a, b] of [[hostWord, copyKnown], [copyKnown, hostWord], [hostWord, copyKnownOther], [copyKnown, copyKnownOther]] as const) expect(sameAsker(a, b, 'memory')).toBe(true)
    expect(sameAsker(hostWord, { ...hostWord, sessionId: 'sess-new-2' }, 'memory')).toBe(true)
    expect(sameAsker({ taskId: TASK, hostWord: true }, { taskId: TASK }, 'memory')).toBe(true)
    // Never across tasks, and never with no task.
    expect(sameAsker(hostWord, { ...hostWord, taskId: 'task-acme' }, 'memory')).toBe(false)
    expect(sameAsker({ sessionId: 's' }, { sessionId: 's' }, 'memory')).toBe(false)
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

  it('the fence names its own session\'s ask to a host\'s word', () => {
    const own = fenceRefusal(file(ask('apr-mine', hostWord)), { singleUse: true, requester: hostWord, what: 'Deploy the acme docs', ring: false }, NOW, HERE)!
    expect(own.message).toContain('This task already has a single-use approval pending on the person\'s devices (apr-mine')
    expect(own.notHeld).toBe('same_pending')
  })
})

describe('a step\'s denials and misses are the task\'s, for every asker', () => {
  const no = { decision: 'deny' as const, at: new Date(NOW - 10_000).toISOString(), mode: 'tap' as const, device: { name: 'Phone', kind: 'iphone' as const } }
  const denied = (id: string, requester: ApprovalRecord['requester']) => ask(id, requester, { status: 'denied', answer: no })
  const missed = (id: string, requester: ApprovalRecord['requester'], ago: number) => ask(id, requester, { status: 'expired', untilBack: undefined, expiresAt: new Date(NOW - ago).toISOString() })
  // He did nothing since that no.
  const BEFORE = { lastSeenAt: NOW - 20_000, streaming: false }
  const step = { singleUse: true, what: 'Deploy the acme docs', ring: false as const }
  const hostWordOther = { ...hostWord, sessionId: 'sess-new-2' }
  /** Every kind of session of the task: two the copy knows, the one a host named, another one that host names. */
  const everyone = { copyKnown, copyKnownOther, hostWord, hostWordOther }

  it('a denial by any session of the task, host-named or known, closes the step for every session of the task', () => {
    for (const [by, denier] of Object.entries(everyone)) {
      for (const [to, asker] of Object.entries(everyone)) {
        const refusal = fenceRefusal(file(denied('apr-denied', denier)), { ...step, requester: asker }, NOW, BEFORE)!
        expect(refusal, `${by} denied, ${to} asks`).toMatchObject({ code: 'unanswered_retry', notHeld: 'denied', holdable: false })
        expect(refusal.message, `${by} denied, ${to} asks`).toMatch(/^The user denied this same step and has done nothing in Walnut since\. .*Walnut does not hold it/)
      }
    }
    // Another task's denial of the same words is not this task's, and another step of the task is not this step.
    expect(fenceRefusal(file(denied('apr-denied', { ...copyKnown, taskId: 'task-acme' })), { ...step, requester: hostWord }, NOW, BEFORE)!.holdable).toBe(true)
    expect(fenceRefusal(file(denied('apr-denied', hostWord)), { ...step, what: 'Rotate the marina key', requester: copyKnown }, NOW, BEFORE)!.holdable).toBe(true)
  })

  it('a host\'s word reads the denial, never the id of an ask that is not its own session\'s; the task\'s own sessions read the id', () => {
    const told = (denier: ApprovalRecord['requester'], asker: ApprovalRecord['requester']) => fenceRefusal(file(denied('apr-denied', denier)), { ...step, requester: asker }, NOW, BEFORE)!
    for (const denier of [copyKnown, copyKnownOther, hostWordOther]) {
      const refusal = told(denier, hostWord)
      expect(refusal.message).toContain('The user denied this same step: ask again only if something changed.')
      for (const secret of ['apr-denied', TASK, 'sess-plain', 'sess-build', 'sess-new-2', 'plain-box', 'Phone']) expect(refusal.message, secret).not.toContain(secret)
      expect(refusal.owner).toBeUndefined()
    }
    // Its own session's denied ask, by its id.
    expect(told(hostWord, hostWord).message).toContain('The user denied this same step (apr-denied): ask again only if something changed.')
    // Without the mark on the asker, as before the mark existed: the task's denial, named.
    for (const denier of [copyKnown, hostWord]) expect(told(denier, copyKnownOther).message).toContain('The user denied this same step (apr-denied)')
    // Behind another ask on his devices too: the denial is said, the id is not.
    const behind = fenceRefusal(file(denied('apr-denied', copyKnown), ask('apr-theirs', { ...copyKnown, taskId: 'task-acme' }, { what: 'Rotate the marina key' })), { ...step, requester: hostWord }, NOW, HERE)!
    expect(behind).toMatchObject({ code: 'biometric_pending', notHeld: 'denied' })
    for (const secret of ['apr-denied', 'apr-theirs', 'task-acme']) expect(behind.message, secret).not.toContain(secret)
  })

  it('unanswered MAX_UNANSWERED times counts every session of the task, and his later yes to any of them starts the count again', () => {
    const misses = [missed('apr-miss-1', hostWord, 40_000), missed('apr-miss-2', copyKnown, 30_000)]
    for (const [to, asker] of Object.entries(everyone)) {
      const subject = { ...step, requester: asker }
      expect(notHeldNow(file(...misses), subject, NOW), to).toBe('unanswered')
      expect(notHeldNow(file(misses[0]!), subject, NOW), to).toBeUndefined()
      const yes = ask('apr-yes', hostWordOther, { status: 'approved', answer: { ...no, decision: 'approve', at: new Date(NOW - 5_000).toISOString() } })
      expect(notHeldNow(file(...misses, yes), subject, NOW), to).toBeUndefined()
    }
    // He did nothing since the last miss.
    const refusal = fenceRefusal(file(...misses), { ...step, requester: hostWordOther }, NOW, { lastSeenAt: NOW - 60_000, streaming: false })!
    expect(refusal).toMatchObject({ code: 'unanswered_retry', notHeld: 'unanswered' })
    for (const secret of ['apr-miss', TASK, 'sess-plain', 'plain-box']) expect(refusal.message, secret).not.toContain(secret)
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
  'src/core/approvals/single-use-fence.ts': 4, // ownPending (replace, the held sweep), a step's history, "this task already has", whose denied ask's id a host's word reads
  'src/core/approvals/withdraw.ts': 2, // a withdrawal with no token, and its words
  'src/core/approvals/away-asks.ts': 2, // a kept step asked since, and the cloud companion's ask of the note's own call (sameCall: the rule, and the same session id for every asker)
  'src/core/approvals/supersedes.ts': 1, // an ask asked again withdraws its asker's earlier one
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

  it('a host\'s note is matched to the companion\'s ask of its own session only: the rule, and the same session id for every asker', () => {
    // A call comes from one session; another session of the task could name its call (a call id is no secret) and end that session's note.
    const away = fs.readFileSync(path.join(ROOT, 'src/core/approvals/away-asks.ts'), 'utf8')
    expect(away).toMatch(/sameAsker\(ask\.requester, asker\) && !!asker\.sessionId && ask\.requester\.sessionId === asker\.sessionId\n/)
    // The host is not compared there beyond the rule: the two boxes may name one host differently.
    expect(away).not.toMatch(/\.host [!=]==/)
  })

  it('only a place that remembers, and never acts on an ask, matches by the task for every asker', () => {
    // Each one listed with what it remembers: a place that replaces, withdraws, spends or names an ask never belongs here.
    const REMEMBERS: Record<string, { calls: number; what: string }> = {
      'src/core/approvals/single-use-fence.ts': { calls: 1, what: 'stepHistory: what became of the task\'s earlier asks of this step (denied, unanswered how often, approved since); it can only refuse the new ask' },
    }
    // The quoted word itself is counted, wherever it stands in the code of a file: held in a variable it is still seen.
    const found = Object.fromEntries(approvalsSource()
      .map((file) => [file, (fs.readFileSync(path.join(ROOT, file), 'utf8').match(/(['"])memory\1/g) ?? []).length] as const)
      .filter(([file, n]) => n > 0 && file !== 'src/core/approvals/same-asker.ts'))
    expect(found, 'a new place matches an asker by the task\'s memory: list it in REMEMBERS with what it remembers, or match as a place that acts').toEqual(Object.fromEntries(Object.entries(REMEMBERS).map(([file, r]) => [file, r.calls])))
    for (const r of Object.values(REMEMBERS)) expect(r.what.length).toBeGreaterThan(20)
  })

  it('the guard sees a comparison written any of the usual ways', () => {
    for (const line of ['if (a.requester.taskId === b.taskId) x()', 'return caller.taskId !== rec.requester.taskId', 'x = y === rec.requester?.taskId', '(a.taskId) === b']) expect(COMPARES_TASK.test(line), line).toBe(true)
    for (const line of ['if (!rec.requester.taskId) return', 'const taskId = own?.taskId ?? rec.requester.taskId', 'sameAsker(a.requester, b)']) expect(COMPARES_TASK.test(line), line).toBe(false)
  })
})
