/**
 * Ratchet: every op or notice that tells a session to end its turn while something runs or is
 * pending says how, in one of two words:
 *   - OWN_WAIT_TURN_END, a wait on the session's own work (a background command, a subagent, its own
 *     job's watch, a reply Walnut brings back): with nothing new, the agent-ack line alone, so the
 *     turn folds away in every chat and its lead hears nothing; news in words. 2026-12-14, the org
 *     reflection: 118 overnight "the review subagent is still running" lines, 20 in one lead's chat.
 *   - PERSON_WAIT_TURN_END, a wait on a person's answer (an approval, a browser or password ask):
 *     one sentence, never the ack line; the chat says what waits on him.
 * 2026-11-18, the org reflection: sessions took a bare "end your turn" as "answer with the ack line"
 * and acked with work undone; "do what waits on nothing now" stays in the ack rule.
 *
 * A NEW "end your turn" literal in src/ fails here until it uses a constant, or is a listed copy of
 * the person wording, or is listed below with why it is not about such a wait. A NEW text that asks
 * a session for a sentence on what it waits for outside the person waits fails too.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  NO_ACTION_TAG, OWN_WAIT_TURN_END, PERSON_WAIT_TURN_END, noActionRows, type MarkerTurnMessage,
} from '../../../src/lib/turn-end-marker.js'
import { ackOnlyStop } from '../../../src/core/sessions/subtask-notices.js'
import { noticeWordsOf } from '../../../src/core/sessions/session-request-notify.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
/** Files whose "end your/the turn" is not a wait on the session's own work. */
const NOT_A_WAIT: Record<string, string> = {
  'src/core/sessions/session-control-guard.ts': 'a session asked to stop itself: complete the task or end the turn',
  'src/core/sessions/user-asks-model.ts': 'an answer to the user, never an agent message',
  'src/core/task-wait-resume.ts': 'a phase to set before the turn ends',
  'src/core/sessions/brief-refresh.ts': 'a Brief reminder with no change: the ack line is the right answer there',
  'src/ops/task-lifecycle.ts': 'a session asked to stop itself (own_session), as session-control-guard.ts',
  'src/core/sessions/owed-to-user.ts': 'a close refused while the user\'s own items are open: the turn ends with them open',
  'src/core/org/org-autostart.ts': 'the first note to a new Main or lead: nobody waits on an answer once its Brief is written',
  'src/lib/turn-end-marker.ts': 'the constants themselves',
  'src/core/sessions/session-context.ts': 'the prompt\'s background-job line; its ack paragraph says how (session-context.test.ts pins it)',
}
/**
 * Waits on a person whose words are written out in place, a copy of PERSON_WAIT_TURN_END: the CLI's
 * own words (cli-core.ts, browser-cli.ts), the process manager's held ask, which loads no approvals
 * module (offline-host-core.ts), and the approval hold's note (approvals/types.ts).
 */
const PERSON_WAIT_IN_PLACE: Record<string, string> = {
  'src/core/approvals/cli-core.ts': 'walnut approve: the person has not answered yet',
  'src/core/approvals/types.ts': 'an approval the person has not answered within a few holds',
  'src/core/browser-control/browser-cli.ts': 'walnut browser: the person has not answered the ask',
  'src/providers/offline-host-core.ts': 'an approval held while the Mac is away: it reaches the person later',
}
/** The only files that may tell a session to end on PERSON_WAIT_TURN_END: each is a wait on a person. */
const PERSON_WAIT_USERS: Record<string, string> = {
  'src/ops/approvals.ts': 'approval_request and approval_wait: the person decides',
  'src/ops/browser.ts': 'a browser step the person must allow',
  'src/ops/vault.ts': 'a password the person must hand over',
}
const PHRASE = /\b(?:end your turn|end the turn)\b/
/** The wording that put "still running" lines in the user's chat: a sentence on what the session waits for or what runs. */
const WAIT_SENTENCE = /sentence on what (?:you wait for|runs|is running)|never the agent-ack line/

function walk(dir: string, exts: readonly string[], out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, exts, out)
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p)
  }
  return out
}

/** Lines inside string literals (quotes or template) that match; comments are skipped. */
function literalHits(file: string, re: RegExp): number[] {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const hits: number[] = []
  lines.forEach((line, i) => {
    const code = line.trimStart()
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return
    for (const m of line.matchAll(/'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"/g)) {
      if (re.test(m[0])) { hits.push(i + 1); return }
    }
  })
  return hits
}

const srcFiles = () => walk(path.join(ROOT, 'src'), ['.ts'])
  .map((abs) => path.relative(ROOT, abs))
  // The daemon twins only describe CLI turns.
  .filter((rel) => !rel.startsWith('src/providers/daemon-'))

describe('a turn that only waits on its own work and brought nothing new puts no line in the chat', () => {
  it('the own-work wording asks for the ack line alone, never a waiting sentence, news in words', () => {
    expect(OWN_WAIT_TURN_END).toMatch(/^end your turn on the agent-ack line alone when it brought nothing new/)
    expect(OWN_WAIT_TURN_END).toContain('never a sentence that you still wait')
    expect(OWN_WAIT_TURN_END).toContain('your status report says what runs')
    // Words before the line fold away with the turn, and a turn the user started is answered (ack-on-person.ts).
    expect(OWN_WAIT_TURN_END).toMatch(/News \(.*\) and the answer to a turn the user started go in words, as your last message with no ack line after it$/)
    // A wait on a lead or a reviewer reads waiting, not working: the wording claims no state.
    expect(OWN_WAIT_TURN_END).not.toMatch(/shows as working/)
    expect(OWN_WAIT_TURN_END).not.toMatch(WAIT_SENTENCE)
  })

  it('the person wording asks for one sentence, never the ack line', () => {
    expect(PERSON_WAIT_TURN_END).toBe('end your turn with one plain sentence on what you wait for, never the agent-ack line')
  })

  it('every "end your turn" literal in src uses a constant, is a listed person-wait copy, or is listed as no wait', () => {
    const offenders: string[] = []
    for (const rel of srcFiles()) {
      if (NOT_A_WAIT[rel]) continue
      const fileText = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      for (const n of literalHits(path.join(ROOT, rel), PHRASE)) {
        const line = fileText.split('\n')[n - 1]
        // A person wait written out in place: only in a listed file, and with the person wording.
        if (PERSON_WAIT_IN_PLACE[rel] && line.includes(PERSON_WAIT_TURN_END)) continue
        offenders.push(`${rel}:${n}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('no text Walnut gives a session asks for a sentence on what it waits for, outside the person waits', () => {
    const offenders: string[] = []
    for (const rel of srcFiles()) {
      if (rel === 'src/lib/turn-end-marker.ts') continue
      const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n')
      for (const n of literalHits(path.join(ROOT, rel), WAIT_SENTENCE)) {
        // A listed person wait written out in place, with the person wording: only that line.
        if (PERSON_WAIT_IN_PLACE[rel] && lines[n - 1].includes(PERSON_WAIT_TURN_END)) continue
        offenders.push(`${rel}:${n}`)
      }
    }
    // The skills Walnut installs for every session are text it gives them too, and the docs agents read.
    for (const abs of [...walk(path.join(ROOT, 'src/data/skills'), ['.md']), ...walk(path.join(ROOT, 'docs'), ['.md'])]) {
      const rel = path.relative(ROOT, abs)
      // A wrapped line: the words may break across two lines of the markdown.
      if (WAIT_SENTENCE.test(fs.readFileSync(abs, 'utf8').replace(/\s+/g, ' '))) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it('only the listed waits on a person use the person wording', () => {
    const users = srcFiles().filter((rel) => rel !== 'src/lib/turn-end-marker.ts'
      && /\bPERSON_WAIT_TURN_END\b/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
    expect(users.sort()).toEqual(Object.keys(PERSON_WAIT_USERS).sort())
  })

  it('the ops that send a session to wait carry their wording', async () => {
    const { getOp } = await import('../../../src/ops/index.js')
    const desc = (name: string) => (getOp(name) as { description?: string } | undefined)?.description ?? ''
    expect(desc('subagent_run')).toContain(OWN_WAIT_TURN_END)
    expect(desc('approval_request')).toContain(PERSON_WAIT_TURN_END)
  })

  // What the wording buys, read by the readers the web, the phone and the lead's notice share.
  const turn = (end: string): MarkerTurnMessage[] => [
    { role: 'user', text: 'Review the fix.' },
    { role: 'assistant', text: 'A reviewer subagent checks it now.', tools: [{ name: 'Agent', result: 'started' }] },
    { role: 'assistant', text: 'It is running.' },
    // The background agent's notice opens a turn the chat does not show (history-parse.ts opensTurn).
    { role: 'assistant', text: 'Starting the second reviewer.', opensTurn: true, tools: [{ name: 'Agent', result: 'started' }] },
    { role: 'assistant', text: end },
  ]

  it('a wait turn its own background work started, ending on the ack line alone, folds away; a waiting sentence does not', () => {
    expect([...noActionRows(turn(NO_ACTION_TAG), false, undefined, undefined, (m) => m.role === 'user', (m) => m.role === 'user')]).toEqual([4])
    expect([...noActionRows(turn('The second reviewer is still running.'), false, undefined, undefined, (m) => m.role === 'user', (m) => m.role === 'user')]).toEqual([])
  })

  it('its lead gets no notice of an ack-only stop', () => {
    expect(ackOnlyStop('stopped', noticeWordsOf(NO_ACTION_TAG))).toBe(true)
    expect(ackOnlyStop('stopped', noticeWordsOf('The second reviewer is still running.'))).toBe(false)
  })
})
