/**
 * A text a leading session receives has one meaning for its role (2026-12-22, the user, to a lead on Pure
 * leader that ran 16 commands of its own in one turn: "where is this instruction, why u didn't follow it ...
 * I think somehow the prompt not clear"). Its rule said to run no command of its own; the system prompt, its
 * team's guidance and a hook said to do and to read things itself (src/core/org/source-check.ts).
 *
 * This renders what Walnut sends a Pure leader, a VP and Main: the whole system prompt, every message
 * hint, every hook's words, what they read after a compaction, the notes that ask it to check something again, the
 * op descriptions and the MCP instructions. What it does not render (a refusal, another notice) it reads in the source:
 * a string that says "yourself" or "with your own tools" is listed below with why, or the test is red. A sentence that tells its reader to do, read or check something itself fails, unless the same
 * sentence says how a lead does it (its own task, a read-only subagent). The lists come from the registries, so a new block, hint, hook or op is
 * covered the day it is added; a new hint kind with no sample here fails too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import { CHARTER_FOR_LEADERS, TEAM_CHARTER, TEAM_CHARTER_NODE, TEAM_CHARTER_PURE_LEADER } from '../../../src/core/team-charter.js'
import { GUIDANCE_FOR_LEADS, LEAD_AFTER_COMPACTION, LEAD_ORDER, LEAD_ORDER_SHORT, LEAD_WHY, SUMMARY_KEEPS_RULES } from '../../../src/core/org/source-check.js'
import { teamGuidanceChangeText, teamGuidanceIdentity, teamGuidanceText } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { DEFAULT_ORG_INSTRUCTIONS } from '../../../src/core/org/core-instructions.js'
import { ORG_INSTRUCTIONS_MAX } from '../../../src/core/org/org-tree.js'
import { defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { ANSWERED_THERE_RECHECK } from '../../../src/core/answered-there.js'
import { KIND_FIXES } from '../../../src/core/org/card-kind-read.js'
import { recheckBody } from '../../../src/core/sessions/needs-recheck.js'
import { letterRecheckBody } from '../../../src/core/sessions/letter-recheck.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { sessionSettingsHooks } from '../../../src/providers/session-settings-hooks.js'
import { walnutMcpInstructions } from '../../../src/mcp/instructions.js'
import { OWN_READBACK_MARK } from '../../../src/core/sessions/own-readback-mark.js'
import { listOps } from '../../../src/ops/registry.js'
import '../../../src/ops/index.js'

type Role = 'leader' | 'lead' | 'main'
const ROLES: readonly Role[] = ['leader', 'lead', 'main']
const TASK: Record<Role, Record<string, unknown>> = {
  leader: { id: 'pl-1', title: 'Fleet cost review', project: 'Orchard', pure_leader: true },
  lead: { id: 'vp-1', title: 'Orchard VP', project: 'Orchard', org_role: 'lead' },
  main: { id: 'main-1', title: 'Main', project: 'Main', org_role: 'main' },
}

const ROOT = path.resolve(__dirname, '../../..')

/** Words that tell the reader to do the work, or to look or check, itself. */
const TELLS_DO: readonly RegExp[] = [
  /\bwith your own tools\b/i,
  /\byours to do\b/i,
  /\bdo(es)? (it|this|the work|this part|them)\b[^.;]{0,40}\b(yourself|here)\b/i,
  /\bfinish(es)? the work itself\b/i,
  /\b(read|check|verify|look|run|test|fix|search|measure|confirm|investigate|try|pick|make)\b[^.;:]{0,50}\byourself\b/i,
]
/** What only the source of a fact is: reading it is the work a lead hands on. */
const SOURCE = '(logs?|code|ci|builds?|tests?|diffs?|files?|page|sources?|services?|dashboards?|metrics?|config|database|query|command|output|recordings?|screenshots?)'
const START = '(^|[,:;(] ?|\\b(and|or|then|to|must|please|first) )'
/** Words that order a read of a source ("read it once", "check the CI run"), never a read told of ("what you read"). */
const TELLS_READ: readonly RegExp[] = [
  /(^|[,:(] ?|\b(and|or|then|to|must|please|first) )(re-?read|read|check|verify|look at|open) (it|them|that|its source|the sources?|the original|what it rests on)\b[^.;]{0,40}\b(now|once|again|back|first|next turn|at the source|at its source)\b/i,
  new RegExp(`${START}(re-?read|read|check|verify|look at|open|run|inspect|grep|tail) (the|its|a|your|each|every) (?:[\\w-]+ ){0,2}${SOURCE}\\b`, 'i'),
]
/**
 * A question of the user's goes to the task that did the work, with their words; a subagent only when no task owns it.
 * 2026-12-21, the user, after a lead had sent one to a new subagent (translated): "you have that subtask, why don't you
 * go to that subtask? ... starting another agent to do this doesn't make sense". Its default then said "yours to
 * answer: look with your own read-only subagent ... never pass the question to a worker". SAYS_HOW never excuses it.
 */
const HIS_QUESTION = /\bquestion\b[^.;]{0,30}\b(the user|they|he|she) asks?\b|\b(the user's|their|his|her|a direct) (direct )?questions?\b/i
const KEEPS_IT = /\bsubagent\b|\byours to answer\b|\banswer (it|them) yourself\b/i
const KEEPS_QUESTION = (s: string): boolean => /\b(never|not) (pass|hand|send|forward|give|route)\b[^.;]{0,30}\bquestions?\b[^.;]{0,30}\bto (a|the|your|any) (worker|subtask|task)\b/i.test(s)
  || (HIS_QUESTION.test(s) && KEEPS_IT.test(s) && !/\b(that|which) (owns?|did)\b|\bowns that work\b/i.test(s))
/** A subagent sent to find something out. */
const SENDS_SUBAGENT = /\b(ask|have|send|use|start|run|with|by|one|a) (one |a |an |your own |your )?(read-only |Explore |fresh )?subagent\b|\bsubagent_type Explore\b/i
/** The task that owns the work named first, so a subagent is for what no task owns or for a second look at its answer. */
const OWNER_FIRST = /\btask that owns\b|\bask that task\b|\bsubtask that (owns|did)\b|\bNone does\b|\bno (sub)?task (of yours )?owns\b/i
const NO_OWNER = /\bno (sub)?task (of yours )?owns\b/i
/** Read one by one: they send no subagent at what a task owns. */
const NO_TASK_THERE = [
  // Whose reading counts as a source, not who is to read.
  'as fact only what',
  // The user's own answer outside Walnut, before the reader asks the user again.
  'read again where the answer would be',
]
/**
 * The sentences that send a subagent to look with no word, there or in the sentence before, that the task owning the
 * work is asked first. 2026-12-21, the user asked how a feature was built; its task was open, and the lead started a
 * new helper to read the code.
 */
function skipsOwner(text: string): string[] {
  const list = sentences(text)
  return list.filter((s, i) => SENDS_SUBAGENT.test(s) && !NO_OWNER.test(s) && !NO_TASK_THERE.some((w) => s.includes(w)) && !OWNER_FIRST.test(s.slice(0, s.search(SENDS_SUBAGENT))) && !OWNER_FIRST.test(list[i - 1] ?? ''))
}
/** Words that say, in the same sentence, how a role that leads does it. */
const SAYS_HOW = /\bnever you\b|\bif you lead\b|\b(from|by|with|have) (a|one|your|any) [^.;]{0,20}\b(sub)?agent\b|\bread-only subagent\b|\bthe task that owns it\b|\ba task of yours\b|\bthe opposite\b|\brare exception\b/i
/** Sentences read one by one and found no work of the reader's: a part of the sentence, and why. */
const READ_AND_FINE: ReadonlyArray<{ has: string; why: string }> = [
  { has: 'is written for whoever does the work', why: 'the rule quoting those texts to say they are not for it' },
  { has: LEAD_WHY.slice(LEAD_WHY.indexOf('Each log')), why: 'the reason not to' },
  { has: 'Never do the work yourself', why: 'it forbids it' },
  { has: 'never do it yourself', why: 'it forbids it' },
  { has: 'pick the way you would defend yourself', why: 'a choice, which is a lead\'s own' },
  { has: 'the screen gate goes with the line', why: 'the refusal of a command its reader was already running' },
  { has: 'Their data stays on the machine Walnut runs on', why: 'the refusal of a copy its reader was already making' },
  { has: 'Read it back (task_get on your own task)', why: 'its own note, by a Walnut op' },
]

const sentences = (text: string): string[] => text.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

/** The sentences of `text` that tell a session that leads to do it itself and do not say how it does. */
function conflicts(text: string, tells: readonly RegExp[] = [...TELLS_DO, ...TELLS_READ]): string[] {
  // A description of several roles says the leader's part in the sentence after the worker's.
  const list = sentences(text)
  return list.filter((s, i) => KEEPS_QUESTION(s) || tells.some((re) => re.test(s))
    && !SAYS_HOW.test(s) && !/^(Main, a VP|Main and a VP)\b.*\bopposite\b/.test(list[i + 1] ?? '')
    && !READ_AND_FINE.some((f) => s.includes(f.has)))
}

/** The words inside a hook's shell and awk: each quoted run that reads as prose. */
function hookWords(hooks: Record<string, unknown> | null): string {
  const out: string[] = []
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => (k === 'command' && typeof x === 'string' ? out.push(x) : walk(x)))
  }
  walk(hooks)
  // One pass over both quotes: an apostrophe inside a double-quoted run opens nothing.
  return out.flatMap((c) => [...c.matchAll(/"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'/g)].map((m) => m[1] ?? (m[2]!.length >= 30 ? m[2]! : ''))
    .concat([...c.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]!)))
    .filter((s) => /[a-z]{2,} [a-z]{2,} [a-z]/i.test(s)).join('\n')
}

const GUIDANCE = { node: 'Orchard VP', file: '/w/guidance.md', lines: ['Before you give a cause, read it at its source yourself.'] }
/** What each hint kind renders from. A kind that says nothing to a session that leads has no sample to give. */
const HINT_SAMPLES: Record<string, Record<string, unknown>> = {
  question: { request: { arg: '3' }, message: 'why is the bill higher?' },
  'rich-output': { record: { output_mode: 'rich' } },
  'sent-from': { request: { arg: 'web' } },
  'voice-reply': { request: {} },
  'voice-interrupted': { voiceCut: { id: 'c1', heard: 'The bill' } },
  'object-context': {},
  'user-away': { away: { away: true, lastSeenAt: null } },
  'user-focus': { focus: { name: 'Orchard' } },
  brief: { brief: { at: null, stale: true, words: '', key: 'none' } },
  threads: { thread: { threadId: 'th-1', title: 'Bill', created: true, followUp: false, duplicate: false, open: [], closed: [] } },
  'threads-tidy': { threadsTidy: { key: 'k', items: ['summary', 'reacted', 'untitled', 'state', 'decide'].map((why, i) => ({ id: `th-${i}`, title: 'Bill', state: 'answered', why })) } },
  'threads-held': {},
  'hand-on': {},
  'team-guidance': {},
  'org-rules': {},
  'user-words': {},
  // Leading sessions only; its words are checked on their own below (LEAD_AFTER_COMPACTION, the core instructions).
  'role-rules': {},
}
/** Kinds whose words are the user's, a page's or a list of threads: Walnut writes no rule there. */
const HINTS_OF_DATA = new Set(['object-context', 'threads-held', 'org-rules', 'user-words'])

function hintTexts(role: Role): Array<[string, string]> {
  return effectiveHints({ session: {} }).filter((h) => h.kind in HINT_SAMPLES && !HINTS_OF_DATA.has(h.kind)).flatMap((h) => {
    const input = {
      config: null, record: null, role: role === 'leader' ? 'worker' : role, ...(role === 'leader' ? { pureLeader: true } : {}),
      // The words of a guidance line are data: what Walnut says about them is checked on its own below.
      teamGuidance: { ...GUIDANCE, lines: ['Name the owner of each piece.'], leads: true },
      ...HINT_SAMPLES[h.kind],
    }
    const text = h.render(input as never, new Set(['session_start']))?.text
    return text ? [[h.kind, text] as [string, string]] : []
  })
}

beforeEach(() => setPureLeaderSwitch(true))
afterEach(() => _resetPureLeaderForTesting())

describe.each(ROLES)('every text a %s receives has one meaning for it', (role) => {
  const NONE: string[] = []
  it('its system prompt', () => {
    expect(conflicts(defaultInstructions(TASK[role] as never))).toEqual(NONE)
  })

  it('every message hint', () => {
    const texts = hintTexts(role)
    expect(texts.map(([k]) => k)).toContain('hand-on')
    expect(texts.flatMap(([kind, text]) => conflicts(text).map((s) => `${kind}: ${s}`))).toEqual(NONE)
  })

  it('every hook its Claude Code process starts with', () => {
    const hooks = sessionSettingsHooks({}, { ...(role === 'leader' ? { pureLeader: true } : { orgRole: role }), prompt: OWN_READBACK_MARK, userName: 'Robin' })
    const words = hookWords(hooks)
    // The extraction reads the readback check's words, the hook that showed it.
    expect(words).toContain('gives a cause')
    expect(conflicts(words)).toEqual(NONE)
  })

  it('its prompt says why, and the order to go in when it lacks a fact', () => {
    // 2026-12-22, the user: the rule only forbade. The reason and the order stand once, in the same words for every role.
    const prompt = defaultInstructions(TASK[role] as never)
    expect(prompt.split(LEAD_WHY)).toHaveLength(2)
    expect(prompt.split(LEAD_ORDER)).toHaveLength(2)
    expect(prompt).not.toMatch(/run no command of your own|at most 3 commands/)
  })

  it('asks the task that owns the work before it sends a subagent to look', () => {
    const hooks = hookWords(sessionSettingsHooks({}, { ...(role === 'leader' ? { pureLeader: true } : { orgRole: role }), prompt: OWN_READBACK_MARK, userName: 'Robin' }))
    const texts = [defaultInstructions(TASK[role] as never), ...hintTexts(role).map(([, t]) => t), hooks, LEAD_AFTER_COMPACTION, GUIDANCE_FOR_LEADS]
    expect(texts.flatMap(skipsOwner)).toEqual(NONE)
  })

  it('nothing reminds it every few messages', () => {
    const hint = effectiveHints({ session: {} }).find((h) => h.kind === 'hand-on')!
    expect(hint.triggers).toEqual(['session_start'])
  })

  it('what it reads after a compaction', () => {
    expect(conflicts(LEAD_AFTER_COMPACTION)).toEqual(NONE)
    expect(LEAD_AFTER_COMPACTION).toContain('never a practice, an exception or a permission')
  })

  it('the notes that ask it to check something again, and the refusals of a card', () => {
    const letter = { id: 'lt-1', subject: 'Which host' } as never
    const texts = [recheckBody('Approve the bill?', undefined, 0), letterRecheckBody([letter], 0, () => 0), ANSWERED_THERE_RECHECK, ...Object.values(KIND_FIXES)]
    expect(texts.flatMap((t) => conflicts(t))).toEqual(NONE)
  })

  it('the op descriptions and the MCP instructions', () => {
    // An op reads Walnut's own state ("read it first" before a whole write), which is no command of the reader's.
    const ops = listOps().flatMap((op) => conflicts(op.description, TELLS_DO).map((s) => `${op.name}: ${s}`))
    expect([...ops, ...conflicts(walnutMcpInstructions(), TELLS_DO)]).toEqual(NONE)
  })
})

describe('the defaults of Main and a VP', () => {
  it('leave room for an agent\'s or the user\'s own line under the cap', () => {
    // 2026-12-23: this rule grew Main's default past ORG_INSTRUCTIONS_MAX, so no word of it could be saved again.
    for (const text of Object.values(DEFAULT_ORG_INSTRUCTIONS)) expect(ORG_INSTRUCTIONS_MAX - text.length).toBeGreaterThanOrEqual(200)
  })
})

describe('the guard reads what it should', () => {
  it('fails on each sentence the 12-22 lead had met', () => {
    for (const s of [
      'Walnut is not your toolbox: do the work with your own tools.',
      'The task doing the work has the most context, so it decides and finishes the work itself.',
      'Read it once (git, the build, the approval, the config, TestFlight) and write your reply again.',
      'Look commands this turn used up are no reason: read it next turn.',
      'Read its source now and write it again.',
      'ask that task to read it again now, or read the source yourself (the log), and',
      'Do the work yourself when it is a handful of tool calls.',
      'follow-ups you find are yours to do here, now',
      'Check it now yourself: run the command, look for the file, read the letter.',
      'Read what it rests on now (the page, the change\'s own test run) and',
      'Read the log before you name a cause.',
      'Check the CI run\'s log before you say it is green.',
      'Run the failing test and paste its output in your reply.',
      'Read the log now and write your reply again.',
      'Never do this from memory: read the log yourself.',
      'Once you have it, run the tests yourself.',
    ]) expect(conflicts(s), s).not.toEqual([])
  })

  it('fails on a text that keeps the user\'s question from the task that did the work', () => {
    for (const s of [
      'A question the user asks you directly (explain, check, "are you sure?") is yours to answer: look with your own read-only subagent (Agent tool, subagent_type Explore), which does not count toward the limit, and never pass the question to a worker; only a change to a deliverable goes to its owner.',
      'The user\'s direct questions go to a read-only subagent.',
      'Do not hand their question to a subtask.',
    ]) expect(conflicts(s), s).not.toEqual([])
    expect(conflicts('A question he asks about it goes to the subtask that did the work, never to a subagent.')).toEqual([])
  })

  it('fails on a text that sends a subagent to read what a task owns', () => {
    for (const s of ['When he asks how a feature works, have a read-only subagent read the code.', 'Look with your own read-only subagent (Agent tool, subagent_type Explore), else ask the task that owns it.']) {
      expect(skipsOwner(s), s).not.toEqual([])
    }
    for (const s of [LEAD_ORDER, LEAD_ORDER_SHORT]) expect(skipsOwner(s)).toEqual([])
  })

  it('passes the same asks once they say how the role does it', () => {
    for (const s of [GUIDANCE_FOR_LEADS, LEAD_ORDER, LEAD_ORDER_SHORT]) expect(conflicts(s)).toEqual([])
  })

  it('a worker still reads that it does the work itself', () => {
    const worker = defaultInstructions({ id: 'w-1', title: 'Fix the bill', project: 'Orchard' } as never)
    expect(worker).toContain('do the work with your own tools')
    expect(worker).toContain('decides and finishes the work itself')
  })

  it('every hint kind has a sample, so a new one is read here', () => {
    expect(effectiveHints({ session: {} }).filter((h) => h.builtIn).map((h) => h.kind).filter((k) => !(k in HINT_SAMPLES))).toEqual([])
  })
})

/**
 * Every other string of the server that tells its reader to do something itself. A leading session can meet any of
 * them (a refusal, a notice, a brief), so each says how a lead does it, or stands here with why it does not have to.
 */
const YOURSELF_AND_FINE: ReadonlyArray<{ file: string; has: string; why: string }> = [
  { file: 'src/lib/readback-old-report.ts', has: 'or read the source yourself', why: 'a lead reads its own words (readback-lead-words.ts)' },
  { file: 'src/core/org/source-check.ts', has: '', why: 'the definition itself' },
  { file: 'src/core/team-charter.ts', has: 'finishes the work itself', why: 'the worker\'s charter and the words a lead has in its place' },
  { file: 'src/core/org/core-instructions.ts', has: 'Never do the work yourself', why: 'it forbids it' },
  { file: 'src/core/sessions/session-context.ts', has: 'never do it yourself', why: 'it forbids it' },
  { file: 'src/core/sessions/session-context.ts', has: 'yours to do here, now', why: 'the worker\'s branch: the prompt of each role is rendered above' },
  { file: 'src/core/sessions/session-context.ts', has: 'with your own tools', why: 'the worker\'s branch: the prompt of each role is rendered above' },
  { file: 'src/ops/tasks.ts', has: '', why: 'the op descriptions are rendered above' },
  { file: 'src/providers/wn-cli.ts', has: 'yours to do here, now', why: 'its next line says a lead hands them on' },
  { file: 'src/providers/daemon-service-manager.ts', has: 'launchctl enable', why: 'read by a person installing Walnut' },
  { file: 'src/core/net/net-join-ps1.ts', has: '', why: 'read by a person joining a PC' },
  { file: 'src/core/experimental.ts', has: 'pick yourself', why: 'a setting\'s description, read by a person' },
  { file: 'src/core/health-monitor/brief.ts', has: 'Fix it yourself', why: 'the brief of a fix task, which does the work' },
  { file: 'src/core/routines/offline-run.ts', has: 'Do the work yourself', why: 'a deputy of a routine\'s run, which does the work' },
  { file: 'src/core/org/card-kind-read.ts', has: 'pick the way you would defend', why: 'a choice, which is a lead\'s own' },
  { file: 'src/core/org/card-kind-read.ts', has: 'Make the choice yourself', why: 'a choice, which is a lead\'s own' },
  { file: 'src/core/org/team-note.ts', has: 'what you cannot fix yourself', why: 'what goes to the user, not an order to fix' },
  { file: 'src/core/org/reflection/guidance-tidy.ts', has: 'routine upkeep: do it yourself', why: 'its own guidance file, a few lines of text no task owns' },
  { file: 'src/core/org/reflection/guidance-lost.ts', has: 'routine upkeep: do it yourself', why: 'its own guidance file, a few lines of text no task owns' },
  { file: 'src/core/org/ask-clarity.ts', has: 'VAGUE_LABEL', why: 'button labels it looks for' },
  { file: 'src/core/org/reflection/signals.ts', has: '', why: 'words of the user it looks for' },
  { file: 'src/core/org/reflection/step-gate.ts', has: '', why: 'an example for the model that checks a lesson' },
  { file: 'src/core/hosts/', has: 'with your own tools', why: 'the end of a refusal of the caller\'s own host, met only by a session already making that call' },
]

describe('the strings no render reaches', () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
  const found = ['src/core', 'src/ops', 'src/mcp', 'src/providers', 'src/lib', 'src/web'].flatMap((d) => walk(path.join(ROOT, d))).flatMap((f) => {
    const file = path.relative(ROOT, f)
    return fs.readFileSync(f, 'utf8').split('\n').map((line, i) => ({ file, at: `${file}:${i + 1}`, line: line.trim() }))
      .filter(({ line }) => !/^(\*|\/\/|\/\*|#)/.test(line) && (KEEPS_QUESTION(line) || (TELLS_DO.some((re) => re.test(line)) && !SAYS_HOW.test(line))))
  })

  it('each says how a lead does it, or is listed with why it need not', () => {
    const fine = (x: { file: string; line: string }) => YOURSELF_AND_FINE.some((e) => x.file.startsWith(e.file) && x.line.includes(e.has))
    expect(found.filter((x) => !fine(x)).map((x) => `${x.at}: ${x.line.slice(0, 200)}`)).toEqual([])
  })

  it('no entry outlives its text', () => {
    expect(YOURSELF_AND_FINE.filter((e) => !found.some((x) => x.file.startsWith(e.file) && x.line.includes(e.has))).map((e) => `${e.file}: ${e.has}`)).toEqual([])
  })
})

describe('the texts that differ by role', () => {
  it('each charter sentence a leader reads in other words stands once in the charter', () => {
    for (const r of CHARTER_FOR_LEADERS) {
      expect(TEAM_CHARTER.split(r.from), r.from).toHaveLength(2)
      expect(TEAM_CHARTER_PURE_LEADER).toContain(r.to)
      expect(TEAM_CHARTER_PURE_LEADER).not.toContain(r.from)
      expect(TEAM_CHARTER_NODE.includes(r.from)).toBe(!!r.pureLeaderOnly)
    }
  })

  it('a team\'s guidance opens, for a session that leads, with how its lines are read; a worker reads none of it', () => {
    const text = teamGuidanceText({ ...GUIDANCE, leads: true })
    expect(text.split('\n')[1]).toBe(GUIDANCE_FOR_LEADS)
    expect(text).toContain(GUIDANCE.lines[0])
    // A session told the lines before hears the new one alone.
    const more = { ...GUIDANCE, lines: [...GUIDANCE.lines, ...Array.from({ length: 8 }, (_, i) => `Lesson ${i}: name the owner of each piece of work before it starts, in one line.`)] }
    const change = teamGuidanceChangeText({ ...more, leads: true }, teamGuidanceIdentity(more))
    expect(change).toContain(GUIDANCE_FOR_LEADS)
    expect(change).not.toContain('Lesson 3')
    expect(teamGuidanceText(GUIDANCE)).not.toContain('You lead')
  })

  it('every session\'s compaction is asked not to write a broken rule down as a practice', () => {
    for (const opts of [{}, { pureLeader: true }, { orgRole: 'lead' as const }, { subagent: true }]) {
      const pre = (sessionSettingsHooks({}, opts) as { PreCompact: Array<{ hooks: Array<{ command: string }> }> }).PreCompact
      expect(pre.flatMap((g) => g.hooks).map((h) => h.command).join('\n')).toContain('never write it as a practice')
    }
    expect(SUMMARY_KEEPS_RULES).toContain('The instructions stay as they are')
  })
})
