/**
 * What Walnut restates after a compaction reaches the session whole, or says what is missing.
 * 2026-12-23: the main hook's text was cut at its end, where the ORG rules stood, and the cut rules
 * were already recorded as told: the hook gave "CEO, rules:" and no rule, and the next hour's messages none.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-restatement-parts'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { BACKGROUND_PARTS, layOutRestatement, MORE_HOOK_PARTS } from '../../../src/core/sessions/restatement-parts.js'
import { collectOpenItems, HOOK_CONTEXT_MAX, READ_ALL_AFTER_COMPACTION } from '../../../src/core/sessions/open-items.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { buildSessionContext } from '../../../src/core/sessions/session-context.js'
import { orgRuleNodeOf, writeOrgRule } from '../../../src/core/org/org-rules-store.js'
import { prepareUserAskCapture } from '../../../src/core/sessions/user-asks.js'
import { changeNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { orgSelfWorkRule } from '../../../src/core/org/core-instructions.js'
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js'
import { prepareHintedSend, prepareQueuedHintedSend } from '../../../src/core/hints/hint-send.js'
import { agentAnswer } from '../../../src/ops/answer.js'
import { getOp } from '../../../src/ops/index.js'
import { resetCache } from '../../../src/core/session-message-queue.js'

const READ = 'read-it-all'
const lay = (sections: Array<[string, number]>, maxParts: number, max = 9_500) => {
  const list = sections.map(([name, n]) => ({ name, text: Array.from({ length: Math.ceil(n / 50) }, (_, i) => `${name} line ${String(i).padStart(5, '0')} `.padEnd(49, '.')).join('\n') }))
  return { list, ...layOutRestatement(list, { max, maxParts, readAll: READ }) }
}

describe('laying the restatement over the hooks', () => {
  it('one that fits is one text, unchanged', () => {
    const r = lay([['rules', 3_000], ['teams', 2_000]], 3)
    expect(r.parts).toEqual([r.list.map((s) => s.text).join('\n\n')])
    expect(r.left).toEqual([])
  })

  it('a rule ahead of a long background is never the one left out', () => {
    const r = lay([['asks', 3_900], ['role', 3_000], ['org rules', 8_900], ['guidance', 4_000], ['teams', 60_000]], 3)
    for (const s of r.list.slice(0, 4)) expect(r.whole.has(s.text), s.name).toBe(true)
    expect(r.parts[0]).toMatch(/Not here, no room in these hooks: the rest of teams \(\d+ characters\)/)
    expect(r.parts[0]).toContain(READ)
  })

  it('background fills no hook past BACKGROUND_PARTS; the rules may', () => {
    const text = (name: string, n: number) => Array.from({ length: n / 50 }, (_, i) => `${name} ${i} `.padEnd(49, '.')).join('\n');
    const max = { max: 9_500, maxParts: 1 + MORE_HOOK_PARTS, readAll: READ };
    const long = { name: 'teams', text: text('teams', 90_000), background: true as const };
    expect(layOutRestatement([{ name: 'role', text: text('role', 3_000) }, long], max).parts).toHaveLength(BACKGROUND_PARTS);
    const rules = { name: 'org rules', text: text('rule', 28_000) };
    const r = layOutRestatement([{ name: 'role', text: text('role', 3_000) }, rules, long], max);
    expect(r.whole.has(rules.text)).toBe(true);
    expect(r.left).toEqual([expect.stringMatching(/teams/)]);
  });

  it('one hook: a rule longer than what is left stands ahead of any background', () => {
    const text = (name: string, n: number) => Array.from({ length: n / 50 }, (_, i) => `${name} ${i} `.padEnd(49, '.')).join('\n');
    const role = { name: 'role', text: text('role', 7_000), rule: true };
    const r = layOutRestatement([{ name: 'open work', text: text('open', 3_000) }, role, { name: 'teams', text: text('teams', 17_000), background: true }], { max: 9_500, maxParts: 1, readAll: READ });
    expect(r.whole.has(role.text)).toBe(true);
    expect(r.parts[0]).toMatch(/Not here[^\n]*open work[^\n]*teams/);
  });

  it('one hook: the first rule is never without a word while a later one stands there', () => {
    const text = (name: string, n: number) => Array.from({ length: n / 50 }, (_, i) => `${name} ${i} `.padEnd(49, '.')).join('\n');
    const r = layOutRestatement([['asks', 4_200], ['role', 4_000], ['org rules', 10_000]].map(([n, l]) => ({ name: n as string, text: text(n as string, l as number), rule: true })), { max: 9_500, maxParts: 1, readAll: READ });
    expect(r.parts[0]).toContain('role 0 ');
    expect(r.parts[0]).not.toContain('org rules 0 ');
  });

  it('a section name of any length keeps every part within the hook', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ name: `${i} ${'n'.repeat(3_200)}`, text: `line ${i}\n`.repeat(900), rule: true }));
    for (const maxParts of [1, 3, 5]) for (const p of layOutRestatement(list, { max: 9_500, maxParts, readAll: READ }).parts) expect(p.length).toBeLessThanOrEqual(9_500);
  });

  it('many left out: every one is named', () => {
    const r = lay(Array.from({ length: 16 }, (_, i): [string, number] => [`section number ${i}`, 7_000]), 1);
    for (let i = 1; i < 16; i++) expect(r.parts[0]).toContain(`section number ${i} (`);
  });

  it('every line stands in a part, or its section is named with the call that reads it', () => {
    let x = 11
    const next = () => (x = (x * 48271) % 2147483647) / 2147483647
    for (let round = 0; round < 300; round++) {
      const sections = Array.from({ length: 1 + Math.floor(next() * 9) }, (_, i): [string, number] => [`s${i}`, Math.floor(next() * (next() < 0.2 ? 25_000 : 4_000)) + 60])
      const maxParts = 1 + Math.floor(next() * 4)
      const r = lay(sections, maxParts)
      const all = r.parts.join('\n')
      expect(r.parts.length).toBeLessThanOrEqual(maxParts)
      for (const p of r.parts) expect(p.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX)
      for (const s of r.list) {
        const missing = s.text.split('\n').filter((l) => !all.includes(l))
        expect(missing.length === 0, `${s.name} whole`).toBe(r.whole.has(s.text))
        if (missing.length) expect(r.left.some((l) => l.includes(`${s.name} (`))).toBe(true)
      }
      if (r.left.length) expect(r.parts[0]).toMatch(/Not here, no room in these hooks: .*Read it before you act on it: read-it-all/s)
      if (r.parts.length > 1) expect(r.parts[0]).toContain(`in ${r.parts.length} parts`)
    }
  })
})

describe('a session under an org with many rules, right after a compaction', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    resetCache()
  })
  const rule = (who: string, i: number) => `Rule ${who}-${i}: ${'check the watering plan of the garden before you change it, '.repeat(5)}then say so.`

  /** `role`: whose session. The CEO and the VP each hold 20 rules, near the length limit. */
  async function seed(role: 'worker' | 'lead', rules = 20) {
    const { task: main } = await addTask({ title: 'Main agent', project: 'Ask Walnut', org_role: 'main' } as never)
    const { task: lead } = await addTask({ title: 'Garden VP', project: 'garden', org_role: 'lead' } as never)
    for (const [who, node] of [['ceo', main], ['vp', lead]] as const) {
      const at = orgRuleNodeOf(node, await listTasks())!
      for (let i = 0; i < rules; i++) await writeOrgRule(at, { action: 'add', kind: 'rule', text: rule(who, i) }, 'you')
    }
    let task = lead
    if (role === 'worker') {
      task = (await addTask({ title: 'Plant the beds', project: 'garden', parent_task_id: lead.id } as never)).task
      await updateTaskRaw(task.id, { parent_task_id: lead.id } as never)
    } else {
      await changeNodeMemory(lead.id, () => ({ text: Array.from({ length: 300 }, (_, i) => `- line ${i}: a tracking note about one of the beds, long enough to matter.`).join('\n'), at: new Date().toISOString() }))
    }
    task = (await getTask(task.id))!
    for (let i = 0; i < 6; i++) await (await prepareUserAskCapture({ task, message: `Question ${i}: ${'what about this bed? '.repeat(45)}`, inChat: true, now: Date.now() - (9 - i) * 3_600_000 }))?.commit()
    const sid = randomUUID()
    await createSessionRecord(sid, task.id, 'garden', WALNUT_HOME)
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(task.id)).systemPrompt, lastCompactUuid: `c-${sid}`, lastCompactAt: new Date().toISOString() } as never)
    return sid
  }
  const everyRule = (n = 20) => (['ceo', 'vp'] as const).flatMap((w) => Array.from({ length: n }, (_, i) => rule(w, i)))
  const hooks = (sid: string) => Promise.all([
    collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: 4, wordsParts: 3, moreParts: MORE_HOOK_PARTS }),
    ...Array.from({ length: MORE_HOOK_PARTS }, (_, i) => collectOpenItems(sid, Date.now(), { afterCompaction: true, morePart: i + 1, moreOf: MORE_HOOK_PARTS })),
  ])
  const nextMessage = async (sid: string) => (await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'agent' })).enqueueText

  it.each(['worker', 'lead'] as const)('%s: every ORG rule and the role\'s own rules reach it at once, and the next message brings none again', async (role) => {
    const sid = await seed(role)
    const answers = await hooks(sid)
    const all = answers.map((a) => a.text).join('\n')
    for (const a of answers) expect(a.text.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX)
    expect(everyRule().filter((r) => !all.includes(r))).toEqual([])
    if (role === 'lead') expect(all).toContain(orgSelfWorkRule('lead'))
    // Told only once every answer left the server.
    expect(await nextMessage(sid)).toContain('Rule ceo-0')
    for (const a of answers) await a.delivered?.()
    expect(await nextMessage(sid)).not.toContain('Rule ceo-0')
  })

  // Whichever hooks came: what the session then holds is every rule to its last word.
  it.each(['worker', 'lead'] as const)('%s: a hook that never came leaves every rule due, whole, with the next message', async (role) => {
    for (const lost of [0, 1]) {
      const sid = await seed(role)
      const answers = await hooks(sid)
      for (const [i, a] of answers.entries()) if (i !== lost) await a.delivered?.()
      const next = await nextMessage(sid)
      expect(everyRule().filter((r) => !next.includes(r)), `hook ${lost} lost`).toEqual([])
      if (role === 'lead') expect(next).toContain(orgSelfWorkRule('lead'))
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
      await fsp.mkdir(WALNUT_HOME, { recursive: true })
      resetCache()
    }
  })

  it.each(['worker', 'lead'] as const)('%s with the main hook only: what has no room is named, not told, and comes whole with the next message', async (role) => {
    const sid = await seed(role)
    const hook = await collectOpenItems(sid, Date.now(), { afterCompaction: true, parts: 4 })
    expect(hook.text.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX)
    expect(hook.text).toMatch(/Not here, no room in these hooks: [^\n]*ORG rules and memory/)
    expect(hook.text).toContain(READ_ALL_AFTER_COMPACTION)
    if (role === 'lead') expect(hook.text).toContain(orgSelfWorkRule('lead'))
    await hook.delivered?.()
    const next = await nextMessage(sid)
    expect(everyRule().filter((r) => !next.includes(r))).toEqual([])
  })

  // A health alarm, a line sent into a running turn, a source added later: the session acts on it too.
  it('the rules are due with whatever message comes next, from any sender, once', async () => {
    const sid = await seed('lead')
    for (const source of ['health-alarm', undefined]) {
      const send = await prepareQueuedHintedSend(sid, source, 'look at this')
      expect(everyRule().filter((r) => !send.enqueueText.includes(r)), String(source)).toEqual([])
      expect(send.enqueueText).toContain(orgSelfWorkRule('lead'))
    }
    await (await prepareQueuedHintedSend(sid, 'health-alarm', 'look at this')).commit?.()
    expect((await prepareQueuedHintedSend(sid, 'health-alarm', 'and this')).enqueueText).toBe('and this')
  })

  it('two compactions minutes apart: what the first one\'s hooks gave never counts for the second', async () => {
    const sid = await seed('worker')
    const t = Date.now() - 200_000
    await updateSessionRecord(sid, { lastCompactUuid: 'first', lastCompactAt: new Date(t).toISOString() } as never)
    // The first one's boundary was read just before its hooks answered.
    const at = t + 1_000
    const answers = await Promise.all([
      collectOpenItems(sid, at, { afterCompaction: true, parts: 4, wordsParts: 3, moreParts: MORE_HOOK_PARTS }),
      ...Array.from({ length: MORE_HOOK_PARTS }, (_, i) => collectOpenItems(sid, at, { afterCompaction: true, morePart: i + 1, moreOf: MORE_HOOK_PARTS })),
    ])
    for (const a of answers) await a.delivered?.()
    expect(await nextMessage(sid)).not.toContain('Rule ceo-0')
    await notePlaceCompaction(sid, 'second', t + 120_000)
    const next = await nextMessage(sid)
    expect(everyRule().filter((r) => !next.includes(r))).toEqual([])
  })

  it('a fork that compacts minutes later never vouches for what its session\'s hooks lost', async () => {
    const sid = await seed('worker')
    const t = Date.now() - 200_000
    await updateSessionRecord(sid, { lastCompactUuid: 'own', lastCompactAt: new Date(t).toISOString() } as never)
    // The fork runs the same hooks under the same session id, and gets them all.
    const at = t + 120_000
    const answers = await Promise.all([
      collectOpenItems(sid, at, { afterCompaction: true, parts: 4, wordsParts: 3, moreParts: MORE_HOOK_PARTS }),
      ...Array.from({ length: MORE_HOOK_PARTS }, (_, i) => collectOpenItems(sid, at, { afterCompaction: true, morePart: i + 1, moreOf: MORE_HOOK_PARTS })),
    ])
    for (const a of answers) await a.delivered?.()
    const next = await nextMessage(sid)
    expect(everyRule().filter((r) => !next.includes(r))).toEqual([])
  })

  it('the call a hook names reads it all: no answer limit cuts it', async () => {
    const sid = await seed('worker')
    const full = await collectOpenItems(sid, Date.now(), { afterCompaction: true, full: true })
    const args = JSON.parse(/'(\{.*\})'/.exec(READ_ALL_AFTER_COMPACTION)![1])
    const shown = JSON.stringify(agentAnswer(getOp('open_items')!, args, { text: full.text }))
    expect(everyRule().filter((r) => !shown.includes(r))).toEqual([])
  })

  it('nothing else cuts the text a compaction hook gives', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/sessions/open-items.ts'), 'utf8')
    // A cut of the composed text belongs to layOutRestatement, which names what it leaves out.
    expect(src.split('\n').filter((l) => /text[^=]*\.slice\(0/.test(l))).toEqual([])
    expect(src).toMatch(/layOutRestatement\(/)
  })
})
