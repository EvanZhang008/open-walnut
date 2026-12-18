/**
 * Guard (threads_explicit_open): merges are calls, and a card line's merge= with no words of his merges
 * nothing (thread-agent-files-switch.ts mergeLineRefused). QA 2026-12-18: a node merged two threads of
 * one opening question by a line, unasked, and his next message there went unanswered. Review of
 * 6dc082bae6: the refusal alone filed the turn's answer on no card, the Stop check let the line through,
 * and Walnut's own words (a create's receipt, a proposal, the Stop check's) still asked for the line.
 *
 * So, with the switch on: no text Walnut gives a session asks for a merge= line (each says the call,
 * through joinWords); the turn end files such a line's words on its own thread and tells the session
 * (reply-card-merged.ts mergesAsked); off, every text and line is as before. Every source file that
 * writes the literal merge=" is listed in SITES with why it is no ask, so a new one is looked at.
 * Made-up garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { setAgentFiles, setChatFirst, setExplicitOpen, joinWords, mergeLineRefused } from '../../../src/core/org/thread-agent-files-switch.js'
import { proposalWords } from '../../../src/core/org/thread-for-now-propose.js'
import { forNowStopLine } from '../../../src/core/org/card-stop-for-now.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { createdAnswer, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { mergesAsked, onTarget } from '../../../src/core/org/reply-card-merged.js'
import { cardTagLine, type CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
const LEAVES = 'th-1ea0e5000001'
const MULCH = 'th-a01c40000001'
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const thread = (id: string, title: string): OrgThread => ({ id, title, state: 'answered', titled: true, messages: [], createdAt: at(0), updatedAt: at(0), latest: `${title}: weekly.` } as unknown as OrgThread)

/** Each source file that writes merge=" and why none of it asks a session for a merge line with the switch on. */
const SITES: Record<string, string> = {
  'src/core/org/thread-agent-files-switch.ts': 'joinWords itself: the line form only with the switch off',
  'src/core/org/threads-held.ts': 'a create\'s receipt: the line form only with the switch off',
  'src/core/org/thread-related.ts': 'the related threads\' \'line\' form, which thread-capture.ts never picks with the switch on',
  'src/core/org/thread-rules.ts': 'the card rules the switch replaces with AGENT_OPENS_TAG_RULE (session-context.ts withAgentFiles)',
  'src/lib/card-merge-line.ts': 'the reader\'s fix for a malformed merge line; such a line merges nothing on the switch anyway',
  'src/lib/card-pairs.ts': 'the reader\'s own pattern',
}

function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

const hint = (): ThreadHintState => ({
  threadId: LEAVES, title: 'Leaves', created: true, followUp: false, duplicate: false, closed: [], card: true,
  open: [{ id: MULCH, title: 'Mulch', state: 'answered' }],
} as unknown as ThreadHintState)

/** Every text Walnut gives a session that names a join, as the switch reads now. */
const texts = (): Record<string, string> => ({
  joinWords: joinWords(cardTagLine(LEAVES), LEAVES, MULCH),
  proposal: proposalWords(thread(LEAVES, 'Leaves'), thread(MULCH, 'Mulch'), 'both ask about mulch'),
  stopForNow: forNowStopLine({ thread: thread(LEAVES, 'Leaves'), candidates: [thread(MULCH, 'Mulch')] }),
  stopNothing: CARD_STOP_LINES.nothing(LEAVES, 'merged'),
  createReceipt: createdAnswer(LEAVES, heldStateOf('task-1', [thread(MULCH, 'Mulch')], [], Date.parse(at(30))).own, true)?.same_matter ?? '',
  messageNote: threadHintText(hint()),
})

describe('with threads_explicit_open, a join is a call and a merge= line merges nothing', () => {
  it('no text Walnut gives a session asks for a merge= line; each names thread_update merge_into', () => {
    on(true)
    for (const [name, text] of Object.entries(texts())) {
      expect(text, name).not.toContain('merge="')
      expect(text, name).toContain('merge_into')
    }
  })
  it('with the switch off the texts are as before (the line form)', () => {
    on(false)
    const t = texts()
    for (const name of ['joinWords', 'proposal', 'stopForNow', 'stopNothing', 'createReceipt']) expect(t[name], name).toContain('merge="')
  })
  it('the turn end files a merge line\'s words on its own thread and tells the session; his own ask still merges', () => {
    on(true)
    const told: string[] = []
    const refuse = (...rs: Array<{ reason?: string }>) => { told.push(...rs.map((r) => r.reason ?? '')) }
    const line: CardTag = { thread: LEAVES, merge: MULCH, part: 'Yes, rake them on as mulch.', latest: 'Leaves: rake them on.' } as CardTag
    const out = mergesAsked([line], refuse as never)
    expect(out.map((c) => [c.thread, c.merge, c.part])).toEqual([[LEAVES, undefined, 'Yes, rake them on as mulch.']])
    expect(told.join()).toContain('merges nothing')
    expect(told.join()).toContain(`filed as ${LEAVES}'s answer`)
    expect(told.join(), 'its latest= is told as not written').toContain('its latest= was not written')
    // Beside the thread's own wordless line: the words join that line, one line for the thread.
    const own: CardTag = { thread: LEAVES, state: 'answered' } as CardTag
    expect(mergesAsked([own, line], refuse as never).map((c) => [c.thread, c.state, c.part])).toEqual([[LEAVES, 'answered', 'Yes, rake them on as mulch.']])
    // His words: a merge he asked for goes through.
    const asked = { ...line, words: 'put them together' } as CardTag
    expect(mergeLineRefused(asked)).toBe(false)
    expect(mergesAsked([asked], refuse as never)).toEqual([asked])
  })
  it('a line moved onto the thread its own went into carries no latest= there (the target\'s TL;DR is its own)', () => {
    // Review 1d3df3e9c4: a merge he asked for moved the merged thread's line, its latest= with it, onto the parent.
    const line: CardTag = { thread: LEAVES, state: 'answered', part: 'Rake them on.', latest: 'Leaves: rake them on.' } as CardTag
    on(true)
    expect(onTarget(line, MULCH).latest).toBeUndefined()
    on(false)
    expect(onTarget(line, MULCH).latest).toBe('Leaves: rake them on.')
  })
  it('with the switch off the lines come back as given', () => {
    on(false)
    const line: CardTag = { thread: LEAVES, merge: MULCH, part: 'Yes.' } as CardTag
    const told: unknown[] = []
    expect(mergesAsked([line], ((...rs: unknown[]) => told.push(...rs)) as never)).toEqual([line])
    expect(told).toHaveLength(0)
  })
  it('the open-thread list asks to rewrite a stale TL;DR of yours, only with the switch on', () => {
    const file = [thread(MULCH, 'Mulch')]
    on(true)
    expect(threadsHeldText(heldStateOf('task-1', file, [], Date.parse(at(30))))).toContain('The line after each title of yours is its TL;DR: rewrite any')
    on(false)
    expect(threadsHeldText(heldStateOf('task-1', file, [], Date.parse(at(30)))) ?? '').not.toContain('TL;DR: rewrite any')
  })
  it('every source file that writes merge=" is listed with why it asks no merge line', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && fs.readFileSync(path.join(ROOT, rel), 'utf8').includes('merge="')) found.push(rel)
      }
    }
    walk('src')
    expect(found.sort()).toEqual(Object.keys(SITES).sort())
  })
})
