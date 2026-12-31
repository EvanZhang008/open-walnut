/**
 * Versioned blocks in the default instructions are told as changes, never whole again
 * (a one-line USER.md save must not re-send the whole profile to every open session).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-instruction-diff'))
const role = vi.hoisted(() => ({ companion: false, follower: false }))
vi.mock('../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/server-role.js')>()),
  isCompanion: () => role.companion,
  isFollower: () => role.follower,
}))
import { USER_FILE, WALNUT_HOME } from '../../src/constants.js'
import { defaultInstructions, type InstructionTask } from '../../src/core/sessions/session-context.js'
import { refreshUserProfile } from '../../src/core/sessions/user-profile-context.js'
import { BLOCK_KIND_IDS, LEGACY_TAGS_NOTE, dueChanges, hash, parseInstructions, renderDue, versionedBlock, viewsAfter } from '../../src/core/sessions/instruction-diff.js'
import { _resetReplyLanguageForTesting } from '../../src/core/sessions/reply-language-context.js'
import { WALNUT_PROMPT_MARK } from '../../src/core/sessions/session-context.js'
import { instructionNoticeFor, toldOnto } from '../../src/core/sessions/instruction-notice.js'
import { LEGACY_TAG, versionedBlocks, legacyForm } from '../helpers/versioned-block.js'

/** Walnut tags no line with its version any more (2026-11-19: models began their replies with the tag). */
const noTags = (text: string) => expect(text.split('\n').filter((l) => LEGACY_TAG.test(l))).toEqual([])
const USER = (rules: string[]) => `---\nname: User Profile\n---\n\n# USER.md\n\n## Standing rules\n\n${rules.map((r) => `- ${r}`).join('\n')}\n`
const RULES = Array.from({ length: 30 }, (_, i) => `Rule number ${i + 1}: keep this standing preference in every task.`)
/** Enough lines that a one-line change is shorter told as a change than whole. */
const FILLER = Array.from({ length: 12 }, (_, i) => `Standing line ${i + 1}, kept as it is across every save.`)

async function writeUser(text: string) {
  await fs.mkdir(path.dirname(USER_FILE), { recursive: true })
  await fs.writeFile(USER_FILE, text)
  // A new mtime per save, as two real saves have.
  await new Promise((r) => setTimeout(r, 15))
  await refreshUserProfile()
}

const at = '2026-10-30T07:02:00.000Z'
const ROLES: Array<[string, InstructionTask]> = [
  ['worker', { id: 'w', project: 'marina' }],
  ['ask', { id: 'a', project: 'Ask Walnut', walnut_agent: true }],
  ['lead, default core instructions', { id: 'l', project: 'marina', org_role: 'lead' }],
  ['lead, own instructions', { id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: 'Keep the Board current.\nShip daily.', at, by: 'human' } }],
  ['lead, instructions an agent added', { id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: 'Check CI first.', at, by: 'task:main' } }],
  ['main', { id: 'm', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' }],
]

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await writeUser(USER(RULES))
})

describe('every versioned line belongs to a block the diff reads', () => {
  // The guard for the class: a versioned block the parser does not read whole would make its lines
  // plain lines again, and every save would re-send it whole. Every block the prompt carries is read
  // as one, each of its lines up to its blank line, and none of them, nor a head, as a plain line.
  it.each(ROLES)('%s: every line of every versioned block is read as that block\'s, never as a plain line', (_label, task) => {
    const text = defaultInstructions(task)
    const parsed = parseInstructions(text)
    const written = versionedBlocks(text)
    expect(written.length).toBeGreaterThan(0)
    expect([...parsed.blocks.values()].map((b) => [b.version, b.words])).toEqual(written.map((b) => [b.version, b.lines]))
    expect(parsed.plain.filter((c) => LEGACY_TAG.test(c.line) || /This version \(v[0-9a-f]{8}\)/.test(c.line))).toEqual([])
    noTags(text)
  })

  // A block named only by where it sits changes name when a heading is added above it, and a
  // session would then be told it whole and told it is gone in one notice.
  it.each(ROLES)('%s: every block has a name of its own', (_label, task) => {
    const ids = [...parseInstructions(defaultInstructions(task)).blocks.keys()]
    expect(ids.filter((id) => !BLOCK_KIND_IDS.includes(id))).toEqual([])
  })

  it('a block keeps its name under a heading added above it', () => {
    const task: InstructionTask = { id: 'l', project: 'marina', org_role: 'lead' }
    const text = defaultInstructions(task)
    const moved = text.replace('## Your user', '## Task Context\n\nSomething.\n\n## Your user')
    expect([...parseInstructions(moved).blocks.keys()].sort()).toEqual([...parseInstructions(text).blocks.keys()].sort())
    expect(dueChanges(parseInstructions(text), parseInstructions(moved), new Set(), {})?.blocks ?? []).toEqual([])
  })
})

describe('a one-line change is told as one line', () => {
  it('USER.md: one rule edited out of thirty', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const before = defaultInstructions(task)
    const edited = [...RULES]
    edited[4] = 'Rule number 5: now worded differently.'
    await writeUser(USER(edited))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    expect(due.plain).toEqual([])
    expect(due.blocks).toHaveLength(1)
    expect(due.blocks[0].added.map((l) => l.word)).toEqual(['- Rule number 5: now worded differently.'])
    expect(due.blocks[0].removed.map((l) => l.word)).toEqual([`- ${RULES[4]}`])
    const text = renderDue(due)
    expect(text.length).toBeLessThan(800)
    expect(text).not.toContain('Rule number 6')
  })

  it('core instructions: one line of a lead\'s own instructions edited', () => {
    const lead = (text: string): InstructionTask => ({ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text, at, by: 'human' } })
    const lines = ['Keep the Board current.', 'Ship daily, behind a flag.', 'Ask Main before any outward step.', ...FILLER]
    const before = defaultInstructions(lead(lines.join('\n')))
    const edited = [...lines]
    edited[1] = 'A line the user reworded.'
    const due = dueChanges(parseInstructions(defaultInstructions(lead(edited.join('\n')))), parseInstructions(before), new Set(), {})!
    const block = due.blocks.find((b) => b.added.length)!
    expect(block.added.map((l) => l.word)).toEqual(['A line the user reworded.'])
    expect(block.removed.map((l) => l.word)).toEqual([lines[1]])
    expect(renderDue(due)).not.toContain(lines[2])
  })

  it('a block the session never had comes whole; the same version is never told again', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    await fs.rm(USER_FILE)
    await refreshUserProfile()
    const before = defaultInstructions(task)
    await writeUser(USER(RULES))
    const current = parseInstructions(defaultInstructions(task))
    const due = dueChanges(current, parseInstructions(before), new Set(), {})!
    expect(due.blocks[0].whole).toBe(true)
    expect(renderDue(due)).toContain(RULES[29])
    const held = { [due.blocks[0].block.id]: { version: due.blocks[0].block.version, words: due.blocks[0].block.words } }
    expect(dueChanges(current, parseInstructions(before), new Set(due.plain.map(() => '')), held)?.blocks ?? []).toEqual([])
  })
})

describe('a change keeps the context it needs', () => {
  const sectioned = (home: string) => `---\nname: User Profile\n---\n\n# USER.md\n\n## Home\n\n- ${home}\n- Water the plants.\n\n## Work\n\n- use pnpm\n\n## Standing\n\n${FILLER.map((f) => `- ${f}`).join('\n')}\n`

  it('the same line under two sub-headings: an edit of one is a removal there, and the new line names its part', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    await writeUser(sectioned('use pnpm'))
    const before = defaultInstructions(task)
    await writeUser(sectioned('use npm'))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    expect(due.blocks[0].added).toEqual([{ word: '- use npm', section: '## Home' }])
    expect(due.blocks[0].removed).toEqual([{ word: '- use pnpm', section: '## Home' }])
    const text = renderDue(due)
    expect(text).toMatch(/New:\n## Home\n- use npm\n/)
    noTags(text)
    expect(text).toContain('- use pnpm (under "## Home")')
    expect(text).not.toContain('Water the plants')
  })

  it('a line an agent added to a lead\'s instructions comes with its "Added by" line', () => {
    const lead = (text: string): InstructionTask => ({ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text, at, by: 'task:main' } })
    const before = defaultInstructions(lead('Check CI first.'))
    const due = dueChanges(parseInstructions(defaultInstructions(lead('Check CI first.\nPost the Board daily.'))), parseInstructions(before), new Set(), {})!
    const block = due.blocks.find((b) => b.block.id === 'core-instructions')!
    expect(block.whole).toBe(false)
    const text = renderDue(due)
    expect(text).toMatch(/\nAdded by [^\n]+:\nPost the Board daily\.(?:\n\n|$)/)
    noTags(text)
  })

  it('a change of form (Walnut\'s default became the user\'s own words) comes whole, with its head', () => {
    const before = defaultInstructions({ id: 'l', project: 'marina', org_role: 'lead' })
    const now: InstructionTask = { id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: 'Keep the Board current.', at, by: 'human' } }
    const due = dueChanges(parseInstructions(defaultInstructions(now)), parseInstructions(before), new Set(), {})!
    const block = due.blocks.find((b) => b.block.id === 'core-instructions')!
    expect(block.whole).toBe(true)
    expect(renderDue(due)).toContain('They replace every earlier version and Walnut\'s default')
  })

  it('the head of a change reads as whole sentences in every form', async () => {
    const forms: Array<[InstructionTask, InstructionTask]> = [
      [{ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: `Keep the Board current.\nShip daily.\n${FILLER.join('\n')}`, at, by: 'human' } },
        { id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: `Keep the Board current.\nShip weekly.\n${FILLER.join('\n')}`, at: '2026-10-30T08:00:00.000Z', by: 'human' } }],
      [{ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: `Check CI first.\n${FILLER.join('\n')}`, at, by: 'task:main' } },
        { id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: `Check CI twice.\n${FILLER.join('\n')}`, at: '2026-10-30T08:00:00.000Z', by: 'task:main' } }],
    ]
    for (const [a, b] of forms) {
      const text = renderDue(dueChanges(parseInstructions(defaultInstructions(b)), parseInstructions(defaultInstructions(a)), new Set(), {})!)
      expect(text).not.toMatch(/\)\. and|\. and Walnut|They replace every earlier version\./)
      expect(text).toContain('Only what changed since the version you hold')
    }
  })

  it('a part told gone and then back comes whole', () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const current = parseInstructions(defaultInstructions(task))
    const prompt = parseInstructions(defaultInstructions(task))
    const due = dueChanges(current, prompt, new Set(), { 'user-profile': { version: 'v00000000', words: [] } })!
    expect(due.blocks[0].whole).toBe(true)
  })
})

describe('review cases (2026-10-30)', () => {
  const agentLead = (text: string, by_name?: string): InstructionTask => ({ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text, at, by: 'task:main', ...(by_name ? { by_name } : {}) } })

  it('a new line under a heading inside an agent\'s part keeps both its heading and whose words it is', () => {
    const base = `Check CI first.\n${FILLER.join('\n')}\n# Rules\nOne.`
    const before = defaultInstructions(agentLead(base))
    const text = renderDue(dueChanges(parseInstructions(defaultInstructions(agentLead(`${base}\nTwo.`))), parseInstructions(before), new Set(), {})!)
    expect(text).toMatch(/New:\nAdded by an agent:\n# Rules\nTwo\.(?:\n\n|$)/)
  })

  it('a long rule reworded at its end is told once, as its new wording, never also as removed (2026-11-11)', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const long = `Always ${'keep the release notes short and plain, '.repeat(5)}and send them. Post them to the whole team on Friday.`
    await writeUser(USER([long, 'Another rule.', ...FILLER]))
    const before = defaultInstructions(task)
    await writeUser(USER([long.replace('Friday', 'Monday'), 'Another rule.', ...FILLER]))
    const text = renderDue(dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!)
    expect(text).toMatch(/Reworded:\n## Standing rules\nIn your line that starts "- Always keep[^\n]+each sentence below replaces its older wording:\n"Post them to the whole team on Monday\."(?:\n\n|$)/)
    expect(text).not.toContain('Friday')
    expect(text).not.toContain('A reworded line takes the place of your line in the same part')
    expect(text).not.toContain('Removed, no longer in force')
    expect(text).not.toContain(long.replace('Friday', 'Monday'))
  })

  it('a short rule reworded is told whole, once, as the line it replaces', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const rule = 'Always keep the release notes short and plain, and send them on Friday.'
    await writeUser(USER([rule, 'Another rule.', ...FILLER]))
    const before = defaultInstructions(task)
    await writeUser(USER([rule.replace('Friday', 'Monday'), 'Another rule.', ...FILLER]))
    const text = renderDue(dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!)
    expect(text).toMatch(/Reworded:\n## Standing rules\n- Always keep[^\n]+Monday\./)
    expect(text).toContain('A reworded line takes the place of your line in the same part')
    expect(text).not.toContain('Removed, no longer in force')
    expect(text).not.toContain('Friday')
  })

  it('a reworded rule whose start a kept rule shares is named in full, so the kept one is never read as gone', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const stem = 'When you report to the user about a long running piece of work that spans several days, always'
    const kept = `${stem} name the task and say what changed since the last report.`
    const old = `${stem} give the link to the board and the time you checked it.`
    await writeUser(USER([kept, old, ...FILLER]))
    const before = defaultInstructions(task)
    await writeUser(USER([kept, `${stem} give the board link.`, ...FILLER]))
    const text = renderDue(dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!)
    expect(text).toContain(`- ${old} (its new wording is above)`)
    expect(text).not.toContain(`- ${kept}`)
  })

  it('the user\'s own words told as changes: "They replace Walnut\'s default", never "every earlier" next to "stays in force"', () => {
    const own = (t: string, when: string): InstructionTask => ({ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text: `${t}\n${FILLER.join('\n')}`, at: when, by: 'human' } })
    const text = renderDue(dueChanges(parseInstructions(defaultInstructions(own('A.\nC.', '2026-10-30T08:00:00.000Z'))), parseInstructions(defaultInstructions(own('A.\nB.', at))), new Set(), {})!)
    expect(text).toContain('They replace Walnut\'s default, and where any other part of these instructions says otherwise, they win.')
    expect(text).not.toContain('every earlier')
  })

  it('an agent named after the profile file does not turn its instructions into the profile', () => {
    const ids = [...parseInstructions(defaultInstructions(agentLead('Check CI first.', 'memory/USER.md keeper'))).blocks.keys()]
    expect(ids.sort()).toEqual(['core-instructions', 'user-profile'])
  })

  it('a record from before blocks were kept, told a version in between, gets the block whole once', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const v0 = defaultInstructions(task)
    await writeUser(USER([...RULES, 'Rule told in between, now removed.']))
    const v1 = parseInstructions(defaultInstructions(task))
    await writeUser(USER([...RULES.slice(0, 29), 'Rule thirty, reworded.']))
    expect(v0).toContain(WALNUT_PROMPT_MARK)
    const told = [...v1.blocks.get('user-profile')!.tagged].map(hash)
    const record = { appliedAppendSystemPrompt: v0, taskRoutingNoted: { version: 'x', promptHash: hash(v0), lines: told } }
    const notice = instructionNoticeFor(record, task)!
    expect(notice).toMatch(/This version \(v[0-9a-f]{8}\) is the lines below, up to the next blank line:/)
    expect(notice).toContain('Rule thirty, reworded.')
    expect(notice).toContain(RULES[0])
  })

  it('a delivery merged onto a newer record writes only the blocks it told', () => {
    const prompt = 'p'
    const base = { promptHash: hash(prompt) }
    const record = { appliedAppendSystemPrompt: prompt, taskRoutingNoted: { version: 'r', ...base, lines: ['l1'], blocks: { a: { version: 'v3', words: ['x'] } } } }
    const merged = toldOnto(record, { noted: { version: 'n', ...base, lines: ['l2'], blocks: { a: { version: 'v2', words: ['old'] }, b: { version: 'v9', words: ['y'] } } }, changed: ['b'] })!
    expect(merged.blocks).toEqual({ a: { version: 'v3', words: ['x'] }, b: { version: 'v9', words: ['y'] } })
    expect(merged.lines).toEqual(['l1', 'l2'])
  })

  it('a save that rewrote most lines is still told as changes, never the block whole (2026-11-03)', async () => {
    // A condensing edit reworded 10 of 27 lines and went whole, 5 to 6 KB, to every live session.
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const before = defaultInstructions(task)
    await writeUser(USER(RULES.map((r, i) => (i < 27 ? `Rule ${i + 1}, said shorter.` : r))))
    const current = parseInstructions(defaultInstructions(task))
    const due = dueChanges(current, parseInstructions(before), new Set(), {})!
    expect(due.blocks[0].whole).toBe(false)
    const text = renderDue(due)
    expect(text).not.toContain('They replace every earlier version')
    // Each new line in full, each old one by a short name: about the block's size, never more.
    const added = due.blocks[0].added.reduce((n, l) => n + l.word.length + 13, 0)
    expect(text.length).toBeLessThanOrEqual(added + due.blocks[0].removed.length * 110 + 900)
  })

  it('a line the budget cuts is never told as removed, and the change says not every line fits (2026-10-30)', async () => {
    // The 18:50Z save ran past 4000 characters: two rules still in the file were told "no longer in force".
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const long = Array.from({ length: 60 }, (_, i) => `Rule ${i + 1}: a standing preference worded at some length, like a real rule of the user.`)
    // As many rules as fit under the budget, then one more at the head pushes the last ones out.
    const { userProfileFit } = await import('../../src/core/sessions/user-profile-context.js')
    const head = 'A new first rule, which pushes the last ones past the budget of the profile.'
    let n = 1
    while (!userProfileFit(USER(long.slice(0, n + 1))).cut.length) n++
    await writeUser(USER(long.slice(0, n)))
    const before = defaultInstructions(task)
    expect(before).not.toContain('runs past')
    await writeUser(USER([head, ...long.slice(0, n)]))
    const now = defaultInstructions(task)
    expect(now).toContain('runs past 4000 characters')
    const { currentUserProfile } = await import('../../src/core/sessions/user-profile-context.js')
    const cut = currentUserProfile().cut!
    expect(cut).toContain(`- ${long[n - 1]}`)
    expect(cut.length).toBeGreaterThan(0)
    const due = dueChanges(parseInstructions(now), parseInstructions(before), new Set(), {}, { 'user-profile': new Set(cut) })!
    expect(due.blocks[0].whole).toBe(false)
    expect(due.blocks[0].removed).toEqual([])
    const text = renderDue(due)
    expect(text).not.toContain('Removed, no longer in force')
    expect(text).toContain('Not every line of it fits here: USER.md runs past 4000 characters here; memory_read doc "user" has the rest.')
    // Through the notice itself, which reads the cut lines from the profile.
    const notice = instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)!
    expect(notice).not.toContain('no longer in force')
    expect(notice).toContain('A new first rule')
  })

  it('a save past the budget answers with a warning that names what is left out', async () => {
    const { writeMemoryDoc } = await import('../../src/web/routes/memory.js')
    const long = Array.from({ length: 60 }, (_, i) => `Rule ${i + 1}: a standing preference worded at some length, like a real rule.`)
    const over = await writeMemoryDoc('user', USER(long))
    expect(over.warning).toMatch(/sessions read only the first 4000: \d+ line\(s\) from "- Rule \d+/)
    expect((await writeMemoryDoc('user', USER(long.slice(0, 5)))).warning).toBeUndefined()
  })
})

describe('a one-line change is told in about one line (2026-11-03)', () => {
  // The org reflection: 64 notices, about 287K characters, in 12 hours across 100 sessions; one
  // save sent the whole profile (5 to 6 KB) to every live session for a few changed lines.
  /** What a notice adds besides the changed line itself: the opening, the headings, the block's head. */
  const FIXED = 1_000
  const notice = (before: string, task: InstructionTask) =>
    instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)!

  it.each([5, 40])('USER.md with %i rules: one rule reworded', async (n) => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    const rules = Array.from({ length: n }, (_, i) => `Rule ${i + 1}: a standing preference of the user, worded the way real ones are.`)
    await writeUser(USER(rules))
    const before = defaultInstructions(task)
    const reworded = 'Rule 3: a standing preference of the user, now worded a little differently.'
    await writeUser(USER(rules.map((r, i) => (i === 2 ? reworded : r))))
    const text = notice(before, task)
    expect(text).toContain(reworded)
    expect(text).not.toContain('Rule 4:')
    expect(text.length).toBeLessThanOrEqual(`- ${reworded}`.length + `- ${rules[2]}`.length + FIXED)
  })

  it('USER.md: one rule added, one removed, the same bound', async () => {
    const task: InstructionTask = { id: 'w', project: 'marina' }
    await writeUser(USER(RULES))
    const before = defaultInstructions(task)
    await writeUser(USER([...RULES, 'A rule the user just added.']))
    expect(notice(before, task).length).toBeLessThanOrEqual('- A rule the user just added.'.length + FIXED)
    const added = defaultInstructions(task)
    await writeUser(USER(RULES.slice(1)))
    const removed = instructionNoticeFor({ appliedAppendSystemPrompt: added }, task)!
    expect(removed.length).toBeLessThanOrEqual('- A rule the user just added.'.length + `- ${RULES[0]}`.length + FIXED)
  })

  it('a lead\'s own instructions: one line changed among many', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Instruction ${i + 1} for the lead, kept across edits.`)
    const own = (text: string, when: string): InstructionTask => ({ id: 'l', project: 'marina', org_role: 'lead', org_instructions: { text, at: when, by: 'human' } })
    const before = defaultInstructions(own(lines.join('\n'), at))
    const text = notice(before, own(lines.map((l, i) => (i === 7 ? 'Instruction 8 for the lead, changed today.' : l)).join('\n'), '2026-11-03T01:00:00.000Z'))
    expect(text).toContain('Instruction 8 for the lead, changed today.')
    expect(text.length).toBeLessThanOrEqual('Instruction 8 for the lead, changed today.'.length + lines[7].length + FIXED)
  })
})

describe('a reworded line is told once, as its new wording', () => {
  // A USER.md save that adds one rule may reword many others to stay under the budget. A reworded
  // line must not go out twice (new wording, and again under "Removed"), and a renamed sub-heading
  // must not send every unchanged line under it again: each repeat costs context in every session.
  const task: InstructionTask = { id: 'w', project: 'marina' }
  const profile = (p: { standing: string; lines: string[]; extra?: string[] }) => `---\nname: User Profile\n---\n\n# USER.md\n\n`
    + `## Identity\nAlice, a sample profile for a garden project with a seed list and a watering plan.\n\n`
    + `## ${p.standing}\n${[...p.lines, ...(p.extra ?? [])].map((l) => `- ${l}`).join('\n')}\n\n`
    + `## Replies\n- Answer the exact question first, then the details, in plain words with one real example.\n`
  const LINES = [
    'Never post to the shared calendar on a weekend: no invites, no reminders, no time changes at all.',
    'Sort every photo in the lighthouse albums yourself, and ask him only for the ones that need his own memory, like a name.',
    'Bring him only the seeds worth planting, two lines on where and when, plus the earliest date and the reason for it.',
    'Archive only notes that are older than a year and were never opened, never the ones he pinned.',
    'A recipe he asks for again goes to the one list that already holds it, and gets updated in place.',
    'Tell him a price only once it was read on the shop page itself, not remembered and fixed a minute later.',
  ]
  /** The same rules said shorter, as a save that makes room under the budget writes them. */
  const SHORTER = [
    'Never post to the shared calendar on weekends: no invites, no reminders, no time changes.',
    'Sort every photo in the lighthouse albums yourself; ask him only for the ones that need his memory, like a name.',
    LINES[2],
    'Archive only notes over a year old and never opened, never the ones he pinned.',
    'A recipe asked for again goes to the one list already holding it, updated in place.',
    LINES[5],
  ]
  const ADDED = 'Tasks run on the default engine; another one only when he names it.'

  it('rewordings and a renamed sub-heading: no line listed as removed, unchanged lines not told, about the new words in size', async () => {
    await writeUser(profile({ standing: 'Standing rules (agents keep asking these)', lines: LINES }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Standing rules', lines: SHORTER, extra: [ADDED] }))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    const block = due.blocks[0]
    expect(block.whole).toBe(false)
    expect(block.removed).toEqual([])
    const reworded = block.added.filter((l) => l.reworded).map((l) => l.word)
    expect(reworded).toEqual(['## Standing rules', ...[0, 1, 3, 4].map((i) => `- ${SHORTER[i]}`)])
    expect(block.added.filter((l) => !l.reworded).map((l) => l.word)).toEqual([`- ${ADDED}`])
    const text = renderDue(due)
    expect(text).not.toContain('Removed, no longer in force')
    expect(text).not.toContain('its new wording is above')
    // Lines that kept their words under the renamed heading are not told again.
    expect(text).not.toContain(LINES[2])
    expect(text).not.toContain(LINES[5])
    // Each new or reworded line once, and the fixed words of the head: nothing more.
    for (const l of block.added) expect(text.split(l.word).length - 1).toBeGreaterThanOrEqual(1)
    const words = block.added.reduce((n, l) => n + Buffer.byteLength(l.word) + 13, 0)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(words + 700)
  })

  it('a sub-heading renamed with no word in common: the lines kept under it are not told again', async () => {
    // A renamed heading must not make the unchanged lines under it count as new and also as removed:
    // every open session would then be sent the same text twice.
    await writeUser(profile({ standing: 'How to answer Bob', lines: LINES }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Replying', lines: LINES, extra: [ADDED] }))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    const block = due.blocks[0]
    expect(block.removed).toEqual([])
    expect(block.added.map((l) => [l.word, !!l.reworded])).toEqual([['## Replying', true], [`- ${ADDED}`, false]])
    const text = renderDue(due)
    for (const l of LINES) expect(text).not.toContain(l)
    expect(text).not.toContain('Removed, no longer in force')
    // The session reads which heading it holds was renamed.
    expect(text).toContain('## Replying (renamed from "## How to answer Bob")')
  })

  it('one shared line is no rename: the old part is told removed', async () => {
    await writeUser(profile({ standing: 'How to answer Bob', lines: [LINES[0]] }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Replying', lines: [LINES[0], ...LINES.slice(1)] }))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    expect(due.blocks[0].removed.map((l) => l.word)).toContain('## How to answer Bob')
  })

  it('a heading dropped and another added over different lines is no rename', async () => {
    await writeUser(profile({ standing: 'How to answer Bob', lines: LINES.slice(0, 3) }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Replying', lines: LINES.slice(3) }))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!
    const block = due.blocks[0]
    expect(block.added.some((l) => l.word === '## Replying' && l.reworded)).toBe(false)
    expect(block.removed.map((l) => l.word)).toContain('## How to answer Bob')
  })

  // The class: every kind of rewording a budget trim makes. A reworded line is never also removed.
  const REWORDINGS: Array<[string, (l: string) => string]> = [
    ['a word dropped', (l) => l.replace(/ own\b| all\b| any of\b/, '')],
    // Each keeps the rule's never, always and negations: a rewording that drops one is another rule (tested below).
    ['a clause cut', (l) => l.replace(/, (?![^,]*\b(?:never|no|not)\b)[^,]+\.$/, '.')],
    ['a date added', (l) => l.replace(/\.$/, ' (11-11).')],
    ['comma to semicolon', (l) => l.replace(', ', '; ')],
    ['a word swapped', (l) => l.replace(/\bonly\b/, 'just').replace(/\bmachines\b/, 'computers').replace(/\bnumber\b/, 'figure')],
    ['said shorter', (l) => l.split(' ').filter((w, i) => i % 7 !== 6 || /^(never|no|not)$/i.test(w)).join(' ')],
  ]
  it.each(REWORDINGS)('%s in every rule: each is told as reworded, none as removed', async (_kind, reword) => {
    await writeUser(profile({ standing: 'Standing rules', lines: LINES }))
    const before = defaultInstructions(task)
    const now = LINES.map(reword)
    await writeUser(profile({ standing: 'Standing rules', lines: now }))
    const due = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})
    const changed = now.filter((l, i) => l !== LINES[i])
    expect(changed.length).toBeGreaterThan(0)
    const block = due!.blocks[0]
    expect(block.removed).toEqual([])
    expect(block.added.map((l) => [l.word, l.reworded])).toEqual(changed.map((l) => [`- ${l}`, true]))
  })

  it('another rule is never taken for a rewording: a removed rule and a new one stay removed and new', async () => {
    await writeUser(profile({ standing: 'Standing rules', lines: LINES }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES.slice(0, 3), ...LINES.slice(4)], extra: [ADDED] }))
    const block = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!.blocks[0]
    expect(block.added).toEqual([{ word: `- ${ADDED}`, section: '## Standing rules' }])
    expect(block.removed.map((l) => l.word)).toEqual([`- ${LINES[3]}`])
  })

  it('a rule turned around is told whole, as the new wording of its line', async () => {
    const [old, now] = ['Never water the lower beds before noon in summer.', 'Always water the lower beds before noon in summer.']
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, old] }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, now] }))
    const block = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!.blocks[0]
    expect(block.added).toMatchObject([{ word: `- ${now}`, reworded: true }])
  })

  it('other words for the same subject are never taken for a rewording: the old rule is listed as removed', async () => {
    const [old, now] = ['Reply in Chinese to the owner, in every line you write.', 'Reply in English to the reviewers, in every line you write.']
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, old] }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, now] }))
    const block = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!.blocks[0]
    expect(block.added).toEqual([{ word: `- ${now}`, section: '## Standing rules' }])
    expect(block.removed.map((l) => l.word)).toEqual([`- ${old}`])
  })

  it('Chinese rules, written without spaces, are compared character by character', async () => {
    const old = '\u6bcf\u6b21\u56de\u590d\u90fd\u7528\u4e2d\u6587\u5199\u6e05\u695a\u7ed3\u8bba\u548c\u4e0b\u4e00\u6b65'
    const now = '\u6bcf\u6b21\u56de\u590d\u90fd\u7528\u4e2d\u6587\u5199\u6e05\u7ed3\u8bba\u4e0e\u4e0b\u4e00\u6b65'
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, old] }))
    const before = defaultInstructions(task)
    await writeUser(profile({ standing: 'Standing rules', lines: [...LINES, now] }))
    const block = dueChanges(parseInstructions(defaultInstructions(task)), parseInstructions(before), new Set(), {})!.blocks[0]
    expect(block.removed).toEqual([])
    expect(block.added).toEqual([{ word: `- ${now}`, section: '## Standing rules', reworded: true, was: `- ${old}` }])
  })

  it('a session that missed several saves gets one net change against the version it holds', async () => {
    await writeUser(profile({ standing: 'Standing rules (agents keep asking these)', lines: LINES }))
    const before = defaultInstructions(task)
    // Three saves while the session took no message: an in-between wording it never held, then the last.
    await writeUser(profile({ standing: 'Standing rules (agents keep asking these)', lines: LINES.map((l, i) => (i === 0 ? `${l.slice(0, -1)}, ever.` : l)) }))
    await writeUser(profile({ standing: 'Standing rules', lines: SHORTER }))
    await writeUser(profile({ standing: 'Standing rules', lines: SHORTER, extra: [ADDED] }))
    const notice = instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)!
    expect(notice.match(/<walnut-message /g)).toHaveLength(1)
    expect(notice).not.toContain(', ever.')
    expect(notice).not.toContain('Removed, no longer in force')
    expect(notice).toContain(ADDED)
    expect(notice).toContain(SHORTER[0])
    // Told once: what it holds now is the last version, and nothing more is due.
    const current = parseInstructions(defaultInstructions(task))
    const due = dueChanges(current, parseInstructions(before), new Set(), {})!
    expect(dueChanges(current, parseInstructions(before), new Set(), viewsAfter({}, due))).toBeNull()
  })
})

describe('the reply language is a block: a change, a restore and a clear all reach a running session', () => {
  // 2026-11-06 review: as a plain line, a cleared setting and one set back to an earlier language
  // were never told (the old line was "told" already), and a new one waited out the 3-hour gap.
  const task: InstructionTask = { id: 'w', project: 'marina' }
  const promptWith = (lang: string | null) => { _resetReplyLanguageForTesting(lang); const p = parseInstructions(defaultInstructions(task)); _resetReplyLanguageForTesting(); return p }

  it('French to German is told as the new line, German back to French too, and a clear as gone', () => {
    const fr = promptWith('Answer in French.')
    const de = promptWith('Answer in German.')
    expect(fr.blocks.has('reply-language')).toBe(true)
    const toGerman = dueChanges(de, fr, new Set(), {})!
    expect(renderDue(toGerman)).toContain('Answer in German.')
    const held = viewsAfter({}, toGerman)
    const back = dueChanges(fr, fr, new Set(), held)!
    expect(back.blocks.map((b) => b.block.id)).toEqual(['reply-language'])
    expect(renderDue(back)).toContain('Answer in French.')
    const cleared = dueChanges(promptWith(null), fr, new Set(), {})!
    expect(cleared.gone.map((g) => g.id)).toEqual(['reply-language'])
    expect(renderDue(cleared)).toContain('none of its lines apply any more')
    expect(dueChanges(fr, fr, new Set(), {})).toBeNull()
  })

  it('on a replica (the companion or a host replica), whose config copy has no Reply language, a session is never told the line is gone', () => {
    _resetReplyLanguageForTesting('Answer in French.')
    const before = defaultInstructions(task)
    _resetReplyLanguageForTesting()
    try {
      Object.assign(role, { companion: true, follower: true })
      expect(instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)).toBeNull()
      Object.assign(role, { companion: false, follower: true })
      expect(instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)).toBeNull()
      Object.assign(role, { companion: false, follower: false })
      expect(instructionNoticeFor({ appliedAppendSystemPrompt: before }, task)).toContain('none of its lines apply any more')
    } finally { Object.assign(role, { companion: false, follower: false }) }
  })
})

describe('a prompt from before 2026-11-19, every block line tagged with its version, still reads the same', () => {
  // A session spawned before then still holds its prompt in that form (prompt-refresh.ts replays it).
  // Its blocks are the same blocks: nothing of them is told again, only once what the tags are.
  const same = (b: { version: string; form: string; words: string[]; tagged: string[] }) => [b.version, b.form, b.words, b.tagged]

  it('a block written by hand in the old form is the same block as in the new one', () => {
    const v = 'v0a1b2c3d'
    const head = `Reply language, the user's setting (${v}): it covers every line the user reads.`
    const old = parseInstructions(`## Rules\n\n${head} Each line of this version starts with [${v}]:\n[${v}] Answer in French.\n[${v}] Code stays English.\n- A plain rule after it.\n`)
    const now = parseInstructions(`## Rules\n\n${versionedBlock(head, v, 'Answer in French.\n\nCode stays English.')}- A plain rule after it.\n`)
    expect(same(old.blocks.get('reply-language')!)).toEqual(same(now.blocks.get('reply-language')!))
    expect(now.blocks.get('reply-language')!.words).toEqual(['Answer in French.', 'Code stays English.'])
    expect(old.plain).toEqual([{ line: '- A plain rule after it.', heading: '## Rules' }])
    expect(now.plain).toEqual(old.plain)
    expect([old.legacyTags, now.legacyTags]).toEqual([true, undefined])
    const due = dueChanges(now, old, new Set(), {})!
    expect(due).toEqual({ plain: [{ line: LEGACY_TAGS_NOTE }], blocks: [], gone: [] })
    expect(dueChanges(now, old, new Set([hash(LEGACY_TAGS_NOTE)]), {})).toBeNull()
  })

  it.each(ROLES)('%s: no block is told again, only the one line on what the tags are, and that once', (_label, task) => {
    const text = defaultInstructions(task)
    const legacy = legacyForm(text)
    expect(legacy).not.toContain('is the lines below, up to the next blank line')
    expect(legacy.split('\n').filter((l) => LEGACY_TAG.test(l)).length).toBeGreaterThan(0)
    const [current, prompt] = [parseInstructions(text), parseInstructions(legacy)]
    expect(prompt.legacyTags).toBe(true)
    expect(current.legacyTags).toBeUndefined()
    expect([...prompt.blocks.keys()]).toEqual([...current.blocks.keys()])
    for (const [id, b] of current.blocks) expect(same(prompt.blocks.get(id)!), id).toEqual(same(b))
    expect(prompt.plain).toEqual(current.plain)
    const due = dueChanges(current, prompt, new Set(), {})!
    expect(due).toEqual({ plain: [{ line: LEGACY_TAGS_NOTE }], blocks: [], gone: [] })
    expect(renderDue(due)).toBe(LEGACY_TAGS_NOTE)
    expect(dueChanges(current, prompt, new Set([hash(LEGACY_TAGS_NOTE)]), {})).toBeNull()
    // Through the notice: that line, once, and no block.
    const notice = instructionNoticeFor({ appliedAppendSystemPrompt: legacy }, task)!
    expect(notice.split(LEGACY_TAGS_NOTE)).toHaveLength(2)
    expect(notice).not.toContain('This version (')
  })

  it('a prompt in the new form is never told the line on tags', () => {
    const current = parseInstructions(defaultInstructions(ROLES[3]![1]))
    expect(dueChanges(current, current, new Set(), {})).toBeNull()
  })
})
