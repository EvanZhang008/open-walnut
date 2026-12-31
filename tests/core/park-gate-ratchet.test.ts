/**
 * Ratchet: every code path that writes WAITING goes through the park gate (since 2026-10-30;
 * src/core/sessions/outside-wait.ts). A task parks only on a wait outside Walnut and the user,
 * such as a running pipeline, a Slack reply or a CR approval; a wait on the user's input, review
 * or decision is Needs you.
 *
 * Scans src/ for a literal WAITING write (`phase: 'WAITING'`, `newPhase = 'WAITING'`, a
 * `? 'WAITING'` branch, `return 'WAITING'`, SQL `SET phase = 'WAITING'`) and fails on one no entry
 * below names, or on a listed file whose count moved. Each entry says which gate it goes through,
 * and the file must still carry that gate. A new path that parks a task either asks the gate
 * (outsideWaitEvidence / admitSessionPark / triggers that are not `watchesUser`) and is listed
 * here with it, or is not a park.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { functionsOf, variablesOf } from '../helpers/source-calls.js'
import { triggersHoldWait, triggersStanding } from '../../src/core/task-wait-resume.js'
import { reportNamesOutsideWait, waitWordsNameUser } from '../../src/core/sessions/outside-wait.js'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')

// Any assignment, object value, branch of a ternary or return of the literal; comparisons are not writes.
const WRITE_RE = /(?<![=!<>])=\s*['"]WAITING['"]|:\s*['"]WAITING['"]|\?\s*['"]WAITING['"]|\breturn\s+['"]WAITING['"]/g

/** The file without its comment lines (a doc line quoting a write is no write). */
function code(text: string): string {
  return text.split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l)).join('\n')
}

/**
 * `answered`: how the site keeps a turn that answered the user's message off WAITING, which is for
 * external waits only (since 2026-10-31; tests/core/answered-turn-stays-needs.test.ts), and the
 * code that does it. A new site names its own, or is not a park after a turn.
 */
/**
 * `chosen`: whose choice the park is, and the code that keeps it that (decided 2026-11-18: a task is
 * Waiting only when it is blocked on an external event and has itself chosen to park). Every site
 * is the task's own explicit choice (its call, its turn's report), a person's or its lead's
 * deliberate one, or Walnut bringing back a park the task had set before. Walnut never makes one.
 */
interface Site { count: number; gate: string; mustContain: RegExp; answered: string; answeredGate: RegExp; chosen: string; chosenGates: RegExp[] }

const SITES: Record<string, Site> = {
  'src/core/sessions/report-phase.ts': {
    count: 1, gate: 'a waiting report parks only on a named outside wait or outsideWaitEvidence',
    mustContain: /outsideWaitEvidence\(/,
    answered: 'a report of a turn that answered a person reads NEED_ACTION', answeredGate: /case 'waiting': if \(report\.answered_person\) return 'NEED_ACTION'/,
    chosen: 'the turn\'s own report says it waits outside; its own work is In Progress, done stays handed back',
    chosenGates: [/report\.waiting_kind === 'own'\) return alive \? 'IN_PROGRESS' : null/, /case 'done': return null;/],
  },
  'src/core/routines/trigger-api.ts': {
    count: 1, gate: 'a trigger parks its task only when it does not watch the user (`watches`)',
    mustContain: /const park = !watches &&/,
    answered: 'parks only on the session\'s own trigger call, a step it chose (its prompt: never right after answering the user)', answeredGate: /const park = !watches &&/,
    chosen: 'the session\'s own wait:true, never on a watch of its own work', chosenGates: [/const park = !watches && !ownWork && b\.wait === true/],
  },
  'src/core/phase.ts': {
    count: 3, gate: 'an interrupted wait, a standing routine and an idle reap come back only on triggers that are not watchesUser',
    mustContain: /resumableWait\(|triggersStanding\(/,
    answered: 'a person\'s send ends an interrupted wait for good and unmarks a fire turn', answeredGate: /noteTurnSend\([^\n]*isPersonSendSource\(/,
    chosen: 'brings back only a park the task had: a wait a message interrupted, a fire into a parked task; an idle reap parks only on its own last report; each restored park yields to the turn\'s report',
    chosenGates: [
      /noteTurnSend\([^\n]*task\.phase === 'WAITING' \|\| \(task\.phase === 'IN_PROGRESS' && leftRecently\(taskId, 'WAITING'\)\)\)/,
      /phaseForReport\(task\.status_report, task, false, true\) === 'WAITING'/,
      /if \(\(resume \|\| routine\) && newPhase === 'WAITING'\) noteRestoredPark\(/,
    ],
  },
  'src/core/session-health-monitor.ts': {
    count: 1, gate: 'an idle reap parks only on standingRoutineWaits (triggers that are not watchesUser)',
    mustContain: /standingRoutineWaits\(/,
    answered: 'parks only work in flight: a task handed back to the user stays so', answeredGate: /shouldApply: \(current[^\n]*sessionErrorPhase\(current\.phase\) !== null/,
    chosen: 'standingRoutineWaits: only when the task\'s own last report parks it (phase.ts)', chosenGates: [/const parks = await standingRoutineWaits\(/],
  },
  'src/core/task-db.ts': {
    count: 1, gate: 'v12 migration: a live pre-0.5.2 `waiting` record becomes the phase once; no new park',
    mustContain: /migrateWaitingRecordsToPhase/,
    answered: 'a one-time migration, no turn', answeredGate: /migrateWaitingRecordsToPhase/,
    chosen: 'a record its owner had set to waiting before 0.5.2, carried over once', chosenGates: [/migrateWaitingRecordsToPhase/],
  },
  'src/providers/offline-host-core.ts': {
    count: 2, gate: 'a trigger created on a host while the server is away queues its park only with wait:true and no watch of the user (its own check, or the host\'s own server\'s: followerPark takes the park away-triggers.ts asked); the queued task_update is replayed through admitSessionPark (apply-v2.ts, or the PATCH for a v1 record)',
    mustContain: /args\.wait === true && !watches/,
    answered: 'parks only on the session\'s own trigger call with wait:true, a step it chose (its prompt: never right after answering the user)', answeredGate: /args\.wait === true && !watches/,
    chosen: 'the session\'s own wait:true (watches:"own" is a watch, so it never parks)', chosenGates: [/args\.wait === true && !watches/],
  },
  'src/replica/away-triggers.ts': {
    count: 1, gate: 'a host\'s own server arms a trigger while the Mac is away and asks its park only with wait:true and no watch (watches "own" included); the daemon queues it as the task-fields record offline-host-core.ts writes (followerPark), replayed through admitSessionPark (apply-v2.ts)',
    mustContain: /b\.wait === true && !watches/,
    answered: 'parks only on the session\'s own trigger call with wait:true, a step it chose (its prompt: never right after answering the user)', answeredGate: /b\.wait === true && !watches/,
    chosen: 'the session\'s own wait:true (watches:"own" is a watch, so it never parks)', chosenGates: [/b\.wait === true && !watches/],
  },
  'src/web/routes/api-v1.ts': {
    count: 1, gate: 'the phase_ignored answer for Main (no write); a session PATCH to WAITING asks admitSessionPark',
    mustContain: /admitSessionPark\(/,
    answered: 'a session\'s own deliberate park (its prompt: never right after answering the user)', answeredGate: /admitSessionPark\(/,
    chosen: 'a session\'s own task_update, or a person\'s or lead\'s deliberate one', chosenGates: [/admitSessionPark\(/],
  },
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every literal WAITING write goes through the park gate', () => {
  const found = new Map<string, number>()
  for (const file of walk(SRC)) {
    const n = (code(fs.readFileSync(file, 'utf8')).match(WRITE_RE) ?? []).length
    if (n) found.set(path.relative(ROOT, file), n)
  }

  it('no WAITING write outside the listed sites, and no listed count moved', () => {
    const unlisted = [...found.keys()].filter((f) => !SITES[f])
    expect(unlisted, `New WAITING write(s): route them through src/core/sessions/outside-wait.ts and list them here: ${unlisted.join(', ')}`).toEqual([])
    for (const [file, site] of Object.entries(SITES)) {
      expect(found.get(file) ?? 0, `${file}: ${site.gate}`).toBe(site.count)
    }
  })

  it('each listed site still carries its gate', () => {
    for (const [file, site] of Object.entries(SITES)) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), `${file}: ${site.gate}`).toMatch(site.mustContain)
    }
  })

  it('each listed site keeps a turn that answered the user off WAITING', () => {
    for (const [file, site] of Object.entries(SITES)) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), `${file}: ${site.answered}`).toMatch(site.answeredGate)
    }
    // The report records it for every turn whose status is asked (native side question and summary).
    expect(fs.readFileSync(path.join(SRC, 'core/sessions/status-question.ts'), 'utf8')).toMatch(/personsAnswer\(rec\?\.humanInputAt, turnEndedMs, prev, /)
    // personsAnswer takes a person's message for unanswered only where the turn left him an emoji and no words; every other turn is turnAnsweredPerson's.
    const says = functionsOf(fs.readFileSync(path.join(SRC, 'core/sessions/report-phase.ts'), 'utf8'), 'personsAnswer')
    expect(says).toHaveLength(1)
    expect(says[0]).toMatch(/if \(left\?\.only\)\s*return \{ answered: false,/)
    expect(says[0].match(/\banswered: (?!boolean)/g), 'the emoji alone is the one turn it answers for itself').toHaveLength(1)
    expect(variablesOf(says[0], 'answered')).toEqual([expect.stringMatching(/^turnAnsweredPerson\(humanInputAt, turnEndedAt, prev\) \|\| /)])
  })

  it('each listed site parks only by the task\'s own choice, or brings back a park it had', () => {
    for (const [file, site] of Object.entries(SITES)) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
      for (const gate of site.chosenGates) expect(src, `${file}: ${site.chosen}`).toMatch(gate)
    }
    // The idle reap's own-report rule lives in phase.ts.
    expect(fs.readFileSync(path.join(SRC, 'core/phase.ts'), 'utf8')).toMatch(/export async function standingRoutineWaits[\s\S]{0,900}phaseForReport\(task\.status_report, task, false, true\) === 'WAITING'/)
  })

  it('every reader that lets a trigger hold a park asks triggerHoldsPark (a watch of the user or of its own work never does)', () => {
    const inline: string[] = []
    for (const file of walk(SRC)) {
      const rel = path.relative(ROOT, file)
      if (rel === 'src/core/task-wait-wake.ts') continue
      // Any reader of the two flags outside the predicate is a second copy of the rule.
      if (/!\s*[\w$.?]*\.(?:watchesUser|ownWork)\b|\.(?:watchesUser|ownWork)\s*(?:!==\s*true|===\s*(?:false|undefined))/.test(code(fs.readFileSync(file, 'utf8')))) inline.push(rel)
    }
    expect(inline, `Ask task-wait-wake.ts triggerHoldsPark instead of an inline watchesUser/ownWork check: ${inline.join(', ')}`).toEqual([])
  })

  it('the session PATCH asks the gate exactly when it writes WAITING', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/web/routes/api-v1.ts'), 'utf8')
    expect(src).toMatch(/if \(phase === 'WAITING'\) \{[\s\S]{0,400}admitSessionPark\(id, actor,/)
  })
})

// A phase from a request body is a write of whatever the caller names, WAITING included: every
// route that takes one asks the gate for a session caller, and so does the replay of a session's
// queued write (a phase the host journalled while the server was away).
describe('every phase a caller names goes through the park gate', () => {
  const GATED: Record<string, RegExp> = {
    'src/web/routes/api-v1.ts': /admitSessionPark\(/,
    'src/web/routes/tasks.ts': /admitSessionPark\([\s\S]*splitSessionParks\(|splitSessionParks\([\s\S]*admitSessionPark\(/,
    'src/web/routes/task-v1.ts': /splitSessionParks\(/,
    'src/core/offline-merge/apply-v2.ts': /admitSessionPark\(/,
  }
  it('each route that validates a phase from the body is gated', () => {
    const routes = walk(path.join(SRC, 'web')).filter((f) => /VALID_PHASES(?:_ARRAY)?\.(?:has|includes)\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
    const ungated = routes.filter((f) => !GATED[f])
    expect(ungated, `A route takes a phase from its caller without the park gate: ${ungated.join(', ')}`).toEqual([])
  })
  it('each gated path still carries its gate', () => {
    for (const [file, gate] of Object.entries(GATED)) expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(gate)
  })
})

describe('the gates', () => {
  it('a trigger on the user\'s ask never holds a wait', () => {
    expect(triggersHoldWait([{ state: 'armed', watchesUser: true }])).toBe(false)
    expect(triggersHoldWait([{ state: 'armed' }])).toBe(true)
    expect(triggersHoldWait([{ state: 'armed', watchesUser: true }, { state: 'armed' }])).toBe(true)
    expect(triggersStanding([{ state: 'armed', fires: 5, watchesUser: true }])).toBe(false)
    expect(triggersStanding([{ state: 'armed', fires: 5 }])).toBe(true)
  })

  it('a trigger on the task\'s own work never holds a wait nor makes a standing routine', () => {
    expect(triggersHoldWait([{ state: 'armed', ownWork: true }])).toBe(false)
    expect(triggersStanding([{ state: 'armed', fires: 50, ownWork: true }])).toBe(false)
    expect(triggersStanding([{ state: 'armed', fires: 50, ownWork: true }, { state: 'armed', fires: 3 }])).toBe(true)
  })

  it('a named wait is outside only when it is not the user', () => {
    expect(reportNamesOutsideWait({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the PR review' }, {})).toBe(true)
    expect(reportNamesOutsideWait({ state: 'waiting', waiting_kind: 'other', waiting_on: 'the PR review' }, {})).toBe(false)
    // With no lead above it, `lead` names another task's lead (2026-12-25), but not an ask it gave no kind of the user's own.
    expect(reportNamesOutsideWait({ state: 'waiting', waiting_kind: 'lead' }, {})).toBe(true)
    expect(reportNamesOutsideWait({ state: 'waiting', waiting_kind: 'lead', kindless_ask: true }, {})).toBe(false)
    expect(reportNamesOutsideWait({ state: 'waiting', waiting_kind: 'lead' }, { parent_task_id: 'l' })).toBe(true)
    expect(waitWordsNameUser('you: paste the meeting notes')).toBe(true)
    expect(waitWordsNameUser('User\uff1a a decision')).toBe(true)
    // Only the fixed prefix is read; a sentence about the user is no ask.
    expect(waitWordsNameUser('the user to paste the notes')).toBe(false)
  })
})
