/**
 * A text a leading session receives has one meaning for its role (2026-12-22, the user, to a lead on Pure
 * leader that ran 16 commands of its own in one turn: "where is this instruction, why u didn't follow it ...
 * I think somehow the prompt not clear"). Its rule said to run no command of its own; the system prompt, its
 * team's guidance and a hook said to do and to read things itself (src/core/org/source-check.ts).
 *
 * This renders everything Walnut sends a Pure leader, a VP and Main: the whole system prompt, every message
 * hint, every hook's words, what they read after a compaction, the op descriptions and the MCP
 * instructions. A sentence that tells its reader to do, read or check something itself fails, unless the same
 * sentence says how a lead does it (its own task, a read-only subagent). The lists come from the registries, so a new block, hint, hook or op is
 * covered the day it is added; a new hint kind with no sample here fails too.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import { CHARTER_FOR_LEADERS, TEAM_CHARTER, TEAM_CHARTER_NODE, TEAM_CHARTER_PURE_LEADER } from '../../../src/core/team-charter.js'
import { GUIDANCE_FOR_LEADS, LEAD_AFTER_COMPACTION, LEAD_ORDER, LEAD_ORDER_SHORT, LEAD_WHY, SUMMARY_KEEPS_RULES } from '../../../src/core/org/source-check.js'
import { teamGuidanceChangeText, teamGuidanceIdentity, teamGuidanceText } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { defaultInstructions } from '../../../src/core/sessions/session-context.js'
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

/** Words that tell the reader to do the work, or to look or check, itself. */
const TELLS_DO: readonly RegExp[] = [
  /\bwith your own tools\b/i,
  /\byours to do\b/i,
  /\bdo(es)? (it|this|the work|this part|them)\b[^.;]{0,40}\b(yourself|here)\b/i,
  /\bfinish(es)? the work itself\b/i,
  /\b(read|check|verify|look|run|test|fix|search|measure|confirm|investigate)\b[^.;:]{0,50}\byourself\b/i,
]
/** Words that order a read of a source now ("read it once", "read the source now"), never a read told of ("what you read"). */
const TELLS_READ: readonly RegExp[] = [
  /(^|[,:(] ?|\b(and|or|then|to|must|please|first) )(re-?read|read|check|verify|look at|open) (it|them|that|its source|the sources?|the original)\b[^.;]{0,40}\b(now|once|again|back|first|next turn|at the source|at its source)\b/i,
]
/** Words that say, in the same sentence, how a role that leads does it. */
const SAYS_HOW = /\bnever (do|you|this session)\b|\bif you lead\b|\brare exception\b|\bhave (it|them|a subagent|a worker|one read-only subagent)\b|\bread-only subagent\b|\bthe opposite\b/i
/** Sentences read one by one and found no work of the reader's: a part of the sentence, and why. */
const READ_AND_FINE: ReadonlyArray<{ has: string; why: string }> = [
  { has: 'is written for whoever does the work', why: 'the Pure leader rule quoting those texts to say they are not for it' },
  { has: 'A full slot is no reason to do the work yourself', why: 'it forbids it' },
  { has: LEAD_WHY.slice(LEAD_WHY.indexOf('Each log')), why: 'the reason not to' },
  { has: 'Read it back (task_get on your own task)', why: 'its own note, by a Walnut op' },
]

const sentences = (text: string): string[] => text.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

/** The sentences of `text` that tell a session that leads to do it itself and do not say how it does. */
function conflicts(text: string, tells: readonly RegExp[] = [...TELLS_DO, ...TELLS_READ]): string[] {
  // A description of several roles says the leader's part in the sentence after the worker's.
  const list = sentences(text)
  return list.filter((s, i) => tells.some((re) => re.test(s))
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
  return out.flatMap((c) => [...c.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]!).concat([...c.matchAll(/'([^'\n]{30,})'/g)].map((m) => m[1]!)))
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
}
/** Kinds whose words are the user's, a page's or a list of threads: Walnut writes no rule there. */
const HINTS_OF_DATA = new Set(['object-context', 'threads-held', 'org-rules'])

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

  it('nothing reminds it every few messages', () => {
    const hint = effectiveHints({ session: {} }).find((h) => h.kind === 'hand-on')!
    expect(hint.triggers).toEqual(['session_start'])
  })

  it('what it reads after a compaction', () => {
    expect(conflicts(LEAD_AFTER_COMPACTION)).toEqual(NONE)
    expect(LEAD_AFTER_COMPACTION).toContain('never a practice, an exception or a permission')
  })

  it('the op descriptions and the MCP instructions', () => {
    // An op reads Walnut's own state ("read it first" before a whole write), which is no command of the reader's.
    const ops = listOps().flatMap((op) => conflicts(op.description, TELLS_DO).map((s) => `${op.name}: ${s}`))
    expect([...ops, ...conflicts(walnutMcpInstructions(), TELLS_DO)]).toEqual(NONE)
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
    ]) expect(conflicts(s), s).not.toEqual([])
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
