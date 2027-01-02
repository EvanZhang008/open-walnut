/**
 * An e2e test reads what a session was told from what its queue stored (tests/helpers/session-told.ts
 * recordTold), never from the queue as it is now.
 *
 * The bug (2026-12-21, an e2e test of a card check since removed): a `notes(sid)` helper read the card check's
 * notes out of getQueue and the test counted them at each step: told once, told again after a reword.
 * The file believed no CLI ran, but the note started the session's CLI stand-in
 * (tests/setup/claude-stand-in.ts), which took the first note and answered it, so its row left the
 * queue; when the stand-in was quick, the second count found 1 where the session had been told 2.
 *
 * The scan, over tests/e2e/ (its Playwright specs in browser/ excluded): a named function (an arrow
 * held by a const or let, or a function declaration) whose own text calls getQueue( and reads the
 * rows' words (`.message`, or JSON.stringify of a row) is a log of what a session was told built on
 * the live queue. A site where the queue as it is now is the subject (a row withdrawn, still waiting,
 * merged), or whose session provably never runs a CLI, is listed in KEPT with its reason; an entry
 * that matches no site fails.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { stripComments } from '../helpers/kept-work-scan.js'

/** `proof`: text that must stand in `proof.file` (default: the entry's file) for `why` to hold. */
interface Kept { file: string; name: string; why: string; proof?: { file?: string; text: string } }

// Not "no session is started in the file": that was card-owed's premise, and the stand-in
// (tests/setup/claude-stand-in.ts) starts for a daemon the test never started. Only a stub that keeps
// the runner from taking any row proves no CLI can take one; the guard checks the stub is there.
const NO_PROCESS_NEXT = "sessionRunner.processNext is stubbed before the server starts, so the runner never takes a row and no CLI (the stand-in included) starts; the test takes each row itself, as a CLI does"
const PROCESS_NEXT_STUB = "'processNext').mockResolvedValue(undefined)"
const NO_MARK = "the queue's markProcessing is mocked to take nothing, so no runner hands a row to any CLI (the stand-in included); the test takes each row itself, as a CLI does"
const MARK_STUB = 'markProcessing: (async () => []) as typeof real.markProcessing'
const OWN_ROW = 'reads at once the row its own send just stored (by its id or words) for what that row holds, not a log of what the session was told over time'
const KEPT: Kept[] = [
  { file: 'tests/e2e/answer-earlier-owed-relayed.test.ts', name: 'turn', why: `${NO_PROCESS_NEXT} (by startFlow)`, proof: { file: 'tests/helpers/reply-card-flow.ts', text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/ask-answer-no-wake.test.ts', name: 'queued', why: 'the queue as it is now is the subject: a note withdrawn from it, or never put in it, when an answer is taken back' },
  { file: 'tests/e2e/ask-answer-withdraw.test.ts', name: 'queued', why: `${NO_MARK}; a withdrawn note must leave the queue`, proof: { text: MARK_STUB } },
  { file: 'tests/e2e/automated-client-sender.test.ts', name: 'row', why: `${OWN_ROW}: its sentBy` },
  { file: 'tests/e2e/branch-out-open-decision.test.ts', name: 'send', why: NO_MARK, proof: { text: MARK_STUB } },
  { file: 'tests/e2e/org-v1.test.ts', name: 'handoverRows', why: 'the queue as it is now is the subject: a handover given back before it was read is withdrawn from it' },
  { file: 'tests/e2e/queue-person-row-delete.test.ts', name: 'held', why: 'the held row itself is the subject: the test deletes it from the queue' },
  { file: 'tests/e2e/queued-edit-keeps-pictures.test.ts', name: 'waiting', why: 'the waiting row itself is the subject: the test edits it in the queue' },
  { file: 'tests/e2e/quick-input.test.ts', name: 'rows', why: 'the queue as it is now is the subject: a resend collapses onto the one queued row' },
  { file: 'tests/e2e/reply-card-line.test.ts', name: 'typeIntoChat', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/reply-is-card.test.ts', name: 'typeIntoChat', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/reply-unread-shows.test.ts', name: 'typeIntoChat', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/sent-from-e2e.test.ts', name: 'queued', why: OWN_ROW },
  { file: 'tests/e2e/session-undelivered-e2e.test.ts', name: 'subtaskNoticesTo', why: 'already reads what the CLI was given (the daemon\'s send and start history) beside what still waits in the queue' },
  { file: 'tests/e2e/thread-ack-owed-unanswered.test.ts', name: 'typeIntoChat', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/thread-pick-back.test.ts', name: 'rows', why: 'the queue as it is now is the subject: a pick taken back before it was read must leave it' },
  { file: 'tests/e2e/thread-ack-owed-unanswered.test.ts', name: 'typeQueued', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/thread-box-follow-up.test.ts', name: 'taken', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/thread-decision-box-follow-up.test.ts', name: 'send', why: NO_PROCESS_NEXT, proof: { text: PROCESS_NEXT_STUB } },
  { file: 'tests/e2e/voice-cut-v1.test.ts', name: 'sendAndRead', why: OWN_ROW },
  { file: 'tests/e2e/companion-start-cut-at-once-e2e.test.ts', name: 'owedWhileAway', why: 'the queue as it is now is the subject: the words of a cut start wait there, and words the machine has taken show as its stream file beside it' },
  { file: 'tests/e2e/companion-start-cut-at-once-e2e.test.ts', name: 'ranOnce', why: 'what the machine ran is read from the machine (ranWith); of the queue it only asks that nothing is left in it' },
  { file: 'tests/e2e/stop-keeps-first-message-e2e.test.ts', name: 'parkedFirstLine', why: 'the queue as it is now is the subject: the message a stop set aside, which stays there until a person retries it' },
]

/** The text from `open` (a `(` or `{`) to its match, both included. */
function balanced(src: string, open: number): string {
  const close = src[open] === '(' ? ')' : '}'
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === src[open]) depth++
    else if (src[i] === close && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

/** An arrow's body: a block, or its expression up to the end of the line it ends on (brackets closed). */
function arrowBody(src: string, from: number): string {
  let i = from
  while (/\s/.test(src[i] ?? '')) i++
  if (src[i] === '{') return balanced(src, i)
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (--depth < 0) return src.slice(i, j) }
    else if (c === '\n' && depth === 0) return src.slice(i, j)
  }
  return src.slice(i)
}

const DECL = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:\([^)\n]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=\n]+?)?=>|\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g
const READS_WORDS = /\.message\b|JSON\.stringify\(/

/** The named functions of `source` that read a session's told words from its live queue. */
export function queueToldCollectors(source: string): string[] {
  const src = stripComments(source)
  const found: string[] = []
  for (const m of src.matchAll(DECL)) {
    const end = m.index! + m[0].length
    let body: string
    if (m[1]) body = arrowBody(src, end)
    else {
      const params = balanced(src, end - 1)
      const brace = src.indexOf('{', end - 1 + params.length)
      body = brace < 0 ? '' : balanced(src, brace)
    }
    if (body.includes('getQueue(') && READS_WORDS.test(body)) found.push(m[1] ?? m[2]!)
  }
  return found
}

const ROOT = path.resolve(import.meta.dirname, '../..')
const E2E = path.join(ROOT, 'tests/e2e')

function e2eFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'browser' && e.name !== 'node_modules') walk(p) }
      else if (/\.(test\.)?ts$/.test(e.name)) out.push(p)
    }
  }
  walk(E2E)
  return out.sort()
}

describe('the scan finds each shape of a told log built on the live queue', () => {
  it.each([
    ['a one-line arrow filtering on .message', "const notes = async (sid: string) => (await getQueue(sid)).filter((m) => m.message.includes('x'))", ['notes']],
    ['an arrow with no parameters, JSON of each row', "const notes = async () => (await getQueue(w.sid)).filter((m) => JSON.stringify(m).includes('x')).length", ['notes']],
    ['a typed arrow mapping the words', "const queued = async (sid: string): Promise<string> => (await getQueue(sid)).map((m) => m.message).join('\\n')", ['queued']],
    ['a block arrow', 'const rows = async () => {\n  const q = await getQueue(SID)\n  return q.map((r) => r.message)\n}', ['rows']],
    ['a function declaration', 'async function told(sid: string) {\n  return (await getQueue(sid)).filter((m) => m.message.includes("x"))\n}', ['told']],
  ])('%s', (_name, src, want) => {
    expect(queueToldCollectors(src)).toEqual(want)
  })

  it.each([
    ['a read of the queue by id or status', 'const parked = async () => (await getQueue(SID)).filter((m) => m.status === "parked").map((m) => m.id)'],
    ['the told record', "const notes = async (sid: string) => toldLog.told(sid, (t) => t.includes('x'))"],
    ['an inline read in a test, not a reusable log', "it('x', async () => { expect((await getQueue(SID)).some((m) => m.message.includes('x'))).toBe(true) })"],
    ['a comment that shows the old shape', '// const notes = async () => (await getQueue(sid)).filter((m) => m.message.includes("x"))'],
  ])('%s is not one', (_name, src) => {
    expect(queueToldCollectors(src)).toEqual([])
  })
})

describe('an e2e test reads what a session was told from what its queue stored', () => {
  it('no told log on the live queue outside KEPT, and every KEPT entry is still a site', () => {
    const sites: string[] = []
    for (const file of e2eFiles()) {
      const rel = path.relative(ROOT, file)
      for (const name of queueToldCollectors(fs.readFileSync(file, 'utf8'))) sites.push(`${rel} ${name}`)
    }
    const kept = KEPT.map((k) => `${k.file} ${k.name}`)
    expect(sites.filter((s) => !kept.includes(s)), 'read what the session was told with recordTold (tests/helpers/session-told.ts): its CLI may take a row out of the queue at any time').toEqual([])
    expect(kept.filter((k) => !sites.includes(k)), 'a KEPT entry that is no longer a site').toEqual([])
    for (const k of KEPT) expect(k.why.length, `${k.file} ${k.name}: a reason`).toBeGreaterThan(20)
    for (const k of KEPT.filter((e) => e.proof)) {
      const where = k.proof!.file ?? k.file
      expect(fs.readFileSync(path.join(ROOT, where), 'utf8'), `${k.file} ${k.name}: its proof in ${where}`).toContain(k.proof!.text)
    }
  })
})
