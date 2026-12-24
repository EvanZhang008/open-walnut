/**
 * Guard: merges are calls, and a card line's merge= with no words of his merges
 * nothing (thread-agent-files-switch.ts mergeLineRefused). QA 2026-12-18: a node merged two threads of
 * one opening question by a line, unasked, and his next message there went unanswered. Review of
 * 6dc082bae6: the refusal alone filed the turn's answer on no card, the Stop check let the line through,
 * and Walnut's own words (a create's receipt, a proposal, the Stop check's) still asked for the line.
 *
 * So no text Walnut gives a session asks for a merge= line (each says the call, through joinWords);
 * the turn end files such a line's words on its own thread and tells the session
 * (reply-card-merged.ts turnWordsNow). Every source file that
 * writes the literal merge=" is listed in SITES with why it is no ask, so a new one is looked at.
 * Made-up garden data.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { joinWords, mergeLineRefused } from '../../../src/core/org/thread-agent-files-switch.js'
import { proposalWords } from '../../../src/core/org/thread-for-now-propose.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { createdAnswer, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { onTarget, turnWordsNow } from '../../../src/core/org/reply-card-merged.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
const LEAVES = 'th-1ea0e5000001'
const MULCH = 'th-a01c40000001'
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const thread = (id: string, title: string): OrgThread => ({ id, title, state: 'answered', titled: true, messages: [], createdAt: at(0), updatedAt: at(0), latest: `${title}: weekly.` } as unknown as OrgThread)

/** Each source file that writes merge=" and why none of it asks a session for a merge line. */
const SITES: Record<string, string> = {
  'src/core/org/thread-rules.ts': 'the card rules that AGENT_OPENS_TAG_RULE replaces (session-context.ts withAgentFiles)',
  'src/lib/card-merge-line.ts': 'the reader\'s fix for a malformed merge line; such a line merges nothing anyway',
  'src/lib/card-pairs.ts': 'the reader\'s own pattern',
}

const hint = (): ThreadHintState => ({
  threadId: LEAVES, title: 'Leaves', created: true, followUp: false, duplicate: false, closed: [], card: true,
  open: [{ id: MULCH, title: 'Mulch', state: 'answered' }],
} as unknown as ThreadHintState)

/** Every text Walnut gives a session that names a join. */
const texts = (): Record<string, string> => ({
  joinWords: joinWords(LEAVES, MULCH),
  proposal: proposalWords(thread(LEAVES, 'Leaves'), thread(MULCH, 'Mulch'), 'both ask about mulch'),
  stopNothing: CARD_STOP_LINES.nothing(LEAVES, 'merged'),
  createReceipt: createdAnswer(LEAVES, heldStateOf('task-1', [thread(MULCH, 'Mulch')], [], Date.parse(at(30))).own)?.same_matter ?? '',
  messageNote: threadHintText(hint()),
})

describe('a join is a call and a merge= line merges nothing', () => {
  it('no text Walnut gives a session asks for a merge= line; each names thread_update merge_into', () => {
    for (const [name, text] of Object.entries(texts())) {
      expect(text, name).not.toContain('merge="')
      expect(text, name).toContain('merge_into')
    }
  })
  it('the turn end files a merge line\'s words on its own thread and tells the session; his own ask still merges', () => {
    const told: string[] = []
    const refuse = (...rs: Array<{ reason?: string }>) => { told.push(...rs.map((r) => r.reason ?? '')) }
    const line: CardTag = { thread: LEAVES, merge: MULCH, part: 'Yes, rake them on as mulch.', latest: 'Leaves: rake them on.' } as CardTag
    const file = { version: 1, taskId: 'task-1', threads: [thread(MULCH, 'Mulch'), thread(LEAVES, 'Leaves')] } as never
    const now = (cards: CardTag[]) => turnWordsNow(file, cards, [{ cards }], refuse as never)
    const out = now([line])
    expect(out.map((c) => [c.thread, c.merge, c.part])).toEqual([[LEAVES, undefined, 'Yes, rake them on as mulch.']])
    expect(told.join()).toContain('merges nothing')
    expect(told.join()).toContain(`filed as ${LEAVES}'s answer`)
    expect(told.join(), 'its latest= is told as not written').toContain('its latest= was not written')
    // Beside the thread's own wordless line: the words join that line, one line for the thread.
    const own: CardTag = { thread: LEAVES, state: 'answered' } as CardTag
    expect(now([own, line]).map((c) => [c.thread, c.state, c.part])).toEqual([[LEAVES, 'answered', 'Yes, rake them on as mulch.']])
    // His words: a merge he asked for goes through.
    const asked = { ...line, words: 'put them together' } as CardTag
    expect(mergeLineRefused(asked)).toBe(false)
    expect(now([asked])).toEqual([asked])
  })
  it('a line moved onto the thread its own went into carries no latest= there (the target\'s TL;DR is its own)', () => {
    // Review 1d3df3e9c4: a merge he asked for moved the merged thread's line, its latest= with it, onto the parent.
    const line: CardTag = { thread: LEAVES, state: 'answered', part: 'Rake them on.', latest: 'Leaves: rake them on.' } as CardTag
    expect(onTarget(line, MULCH).latest).toBeUndefined()
  })
  it('the open-thread list asks to rewrite a stale TL;DR of yours', () => {
    const file = [thread(MULCH, 'Mulch')]
    expect(threadsHeldText(heldStateOf('task-1', file, [], Date.parse(at(30))))).toContain('The line after each title of yours is its TL;DR: rewrite any')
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
