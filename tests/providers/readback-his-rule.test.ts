/**
 * The readback check's hold of a rule cited as the user's with nothing read this turn that holds it
 * (src/lib/readback-his-rule.ts; hisrule() and claim() of src/providers/readback-guard-hook.ts), run for real through
 * the hook's own commands.
 *
 * 2026-12-17: asked "why not u do it", a lead answered with "the rule you set on 12-15" (in Chinese). Its memory held a
 * rule like it with no date, not that day's; it read nothing and told the date and the source as fact. The first guard
 * let it go when the reply said "so" instead of "because", when anything at all was read first, and it never looked at
 * a date or at words quoted as his. The class: a citation of his rule goes only when this turn's message or a read of
 * where his rules are kept holds the sentence's words, a date it gives with those words near it, and every word it
 * quotes as his.
 *
 * Class guard: every entry of RULE_CITE_EN and RULE_CITE_ZH has an example that its entry matches, held with nothing
 * read and let go once a read holds the rule; every way RULE_DATE writes a date is checked on a read. STILL_HELD guards
 * against loosening. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { removeReadbackRoot, session } from './readback-session.js'
import { RULE_CITE_EN, RULE_CITE_ZH, RULE_READ_OPS, RULE_NAME } from '../../src/lib/readback-his-rule.js'
import { readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const HELD = /cites a rule of the user/
type S = ReturnType<typeof session>
/** Every hold the reply meets, written again as it is after each (at most 4): the rule hold may come after another. */
const holds = (s: S, text: string): string[] => {
  const out: string[] = []
  for (let i = 0; i < 5; i++) {
    const r = s.stop(text, { active: i > 0 })?.reason
    if (!r) break
    out.push(r)
  }
  return out
}
const held = (s: S, text: string) => holds(s, text).some((r) => HELD.test(r))
/** The user's own name in his config (made up): a citation may name him by it. */
const NAME = 'Alice Smith'
/** A turn the person started, with a read of his memory that answers `memory`. */
const turn = (memory?: string, ask = 'why not you do it?'): S => {
  const s = session(undefined, { name: NAME })
  s.ask(ask)
  if (memory !== undefined) s.post('mcp__walnut__memory_read', { path: 'memory/USER.md' }, { content: memory })
  return s
}

// "you said on 12-15 <<water the ferns first>>, so I watered the ferns first"
const CHOOSE = '\u4f60 12-15 \u8bf4\u8fc7\u300cwater the ferns first\u300d\uff0c\u6240\u4ee5\u6211\u5148\u6d47\u4e86\u8568\u7c7b\u3002'
// The rule as his memory keeps it: "the VP runs at most 3 commands itself, more go to the team" (no date), and dated.
const RULE = 'VP \u81ea\u5df1\u6700\u591a\u8dd1 3 \u6761\u547d\u4ee4\uff0c\u8d85\u8fc7\u5c31\u4ea4\u7ed9\u56e2\u961f'
const RULE_DATED = `- ${RULE} (12-15)`

/** One example per entry, in order; each is a reply that cites the rule. */
const EN: string[] = [
  'Your standing rule says the VP runs at most 3 commands itself, more go to the team.',
  'You said the VP runs at most 3 commands itself, more go to the team.',
  'Per your rule, the VP runs at most 3 commands itself, more go to the team.',
  'The rule you set is that the VP runs at most 3 commands itself, more go to the team.',
  'You set the rule that the VP runs at most 3 commands itself, more go to the team.',
  'As you said, the VP runs at most 3 commands itself, more go to the team.',
]
const EN_RULE = 'The VP runs at most 3 commands itself, more go to the team.'
const ZH: string[] = [
  // "the rule you set: ...", "by the rule you said, ...", "you said before: ...", "your rule: ..."
  `\u4f60\u4e4b\u524d\u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`,
  `\u6309\u4f60\u8bf4\u7684\u89c4\u77e9\uff0c${RULE}\u3002`,
  // "by his rule, ..." (told to another)
  `\u6309\u4ed6\u7684\u89c4\u77e9\uff0c${RULE}\u3002`,
  `\u4f60\u4e4b\u524d\u8bf4\u8fc7\uff1a${RULE}\u3002`,
  `\u4f60\u7684\u89c4\u77e9\u662f${RULE}\u3002`,
]

describe('a rule cited as his is held unless something read this turn holds it', () => {
  it('every entry has its example, matched by its own entry', () => {
    expect(EN.length).toBe(RULE_CITE_EN.length)
    expect(ZH.length).toBe(RULE_CITE_ZH.length)
    EN.forEach((t, i) => expect(t.toLowerCase(), RULE_CITE_EN[i]).toMatch(new RegExp(RULE_CITE_EN[i]!, 'u')))
    ZH.forEach((t, i) => expect(t.toLowerCase(), RULE_CITE_ZH[i]).toMatch(new RegExp(RULE_CITE_ZH[i]!, 'u')))
  })
  it.each([...EN, ...ZH].map((t) => [t]))('held with nothing read, let go when his memory holds it: %s', (text) => {
    expect(held(turn(), text), text).toBe(true)
    const rule = /[^\x00-\x7f]/.test(text) ? RULE : EN_RULE
    expect(holds(turn(rule), text), text).toEqual([])
  })

  // The guard against loosening.
  const STILL_HELD: Array<[string, string | undefined, string]> = [
    // The 12-17 reply's shape: a date his memory does not give, with "because" and with "so".
    ['the date of 12-17, with because', RULE, `\u56e0\u4e3a\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    ['the date, with so', RULE, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\u662f${RULE}\uff0c\u6240\u4ee5\u6211\u6ca1\u505a\u3002`],
    ['the date on another rule', '- Never water the ferns after dark (12-15)\n- ' + RULE + ' (11-02)', `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    ['an English date', RULE.replace(/./g, (c) => c), `Per your rule from 12-15, the VP runs at most 3 commands itself.`],
    // Words quoted as his that no read holds.
    ['quoted words', RULE_DATED, `\u4f60 12-15 \u8bf4\u8fc7\u300c\u6700\u591a\u8dd1\u4e09\u6761\u300d\uff0c${RULE}\u3002`],
    // Words of another rule.
    ['another rule', '- Never water the ferns after dark (11-07)', `\u4f60\u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    // Words in straight quotes, and a rule cited with nothing after it but the next line.
    ['straight quotes', '- Deploy with the script only (12-15)', 'You said "never run the deploy by hand", so I left it.'],
    ['a colon, then a list', '- Never water the ferns after dark (11-07)', `Your rule:\n- ${EN_RULE}`],
    ['a citation with no words of the rule', '- Never water the ferns after dark (11-07)', 'As you said.'],
    // Forms of 12-18's review: a date with spaces, "to me", ding xia, last week, a curly apostrophe, "your 12-15 rule".
    ['a date with spaces', RULE, `\u56e0\u4e3a\u4f60\u5728 12 \u6708 15 \u65e5\u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    ['you told me', '- Never water the ferns after dark (11-07)', `\u4f60\u8ddf\u6211\u8bf4\u8fc7\uff1a${RULE}\u3002`],
    ['ding xia', '- Never water the ferns after dark (11-07)', `\u4f60\u5b9a\u4e0b\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    ['last week', '- Never water the ferns after dark (11-07)', `\u4f60\u4e0a\u5468\u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`],
    ['a curly apostrophe', '- Never water the ferns after dark (11-07)', `Alice\u2019s rule: ${EN_RULE}`],
    ['your 12-15 rule', EN_RULE, `Because of your 12-15 rule, ${EN_RULE}`],
    // A row of the session's own in a task's conversation is no rule of his, whatever its date.
    ['its own dated row', undefined, CHOOSE],
    ['its own dated row, in English', undefined, 'You set this rule on 12-15: water the ferns first, only call me for the big pots.'],
  ]
  it.each(STILL_HELD)('%s', (name, memory, text) => {
    const s = turn(memory)
    if (name.startsWith('its own dated row')) s.post('mcp__walnut__task_history', { id: 'abcd1234' }, { messages: [{ role: 'assistant', timestamp: '2026-12-15T10:00:00Z', text: 'water the ferns first, only call me for the big pots' }] })
    expect(held(s, text), text).toBe(true)
  })
  it.each(STILL_HELD.filter(([n]) => !['another rule', 'its own dated row', 'its own dated row, in English', 'a citation with no words of the rule', 'the date on another rule', 'quoted words'].includes(n)))('let go once his memory holds it: %s', (name, _memory, text) => {
    const rule = /[^\x00-\x7f]/.test(text.replace(/\u2019/g, '')) ? RULE : EN_RULE
    const kept = name === 'straight quotes' ? '- Never run the deploy by hand (12-15)' : `- ${rule} (12-15)`
    expect(holds(turn(kept), text), text).toEqual([])
  })
  it('a file the session wrote itself is no read of his rules', () => {
    const s = session()
    s.ask('why not you do it?')
    s.post('Write', { file_path: '/home/u/.open-walnut/memory/USER.md', content: RULE_DATED }, { type: 'create', filePath: '/home/u/.open-walnut/memory/USER.md', content: RULE_DATED })
    expect(held(s, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toBe(true)
  })
  it('a read of something else first is no read of his rules', () => {
    const s = session()
    s.ask('why not you do it?')
    s.post('Read', { file_path: '/src/a.ts' }, { file: { content: 'export const a = 1' } })
    s.bash('git log -1')
    expect(held(s, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toBe(true)
  })
  it('a report op is refused for it', () => {
    const s = session(undefined, { name: NAME })
    s.ask('<walnut-message kind="peer-note" from="Lead">why is it not done?</walnut-message>')
    const r = s.pre('mcp__walnut__task_send', { to: 'Main', text: `Alice 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002` })
    expect(r?.permissionDecision).toBe('deny')
    expect(r?.permissionDecisionReason).toMatch(HELD)
  })
  it('asked once a turn, and again in the next turn; the hold says where his rules are and what it held', () => {
    const s = turn()
    const text = `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`
    let first = ''
    for (let i = 0; i < 5 && !first; i++) { const r = s.stop(text, { active: i > 0 })?.reason ?? ''; if (HELD.test(r)) first = r }
    expect(first).toContain('the date 12-15 is on no rule read this turn')
    expect(first).toContain('memory_read memory/USER.md')
    expect(first).toContain('leave the date and his words out')
    expect(s.stop(text, { active: true })?.reason ?? '').not.toMatch(HELD)
    s.ask('and the other one?')
    expect(held(s, text)).toBe(true)
  })
})

describe('a citation that a read of this turn holds goes', () => {
  it('his memory with the date', () => {
    expect(holds(turn(RULE_DATED), `\u56e0\u4e3a\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
  })
  it.each([
    ['12-15', '12-15'], ['12/15', '12/15'], ['2026-12-15', '2026-12-15'], ['12-15 in the memory as 12/15', '12/15'],
    ['12\u670815\u65e5', '12-15'], ['12-15 in the memory as 12 yue 15', '12\u670815\u65e5'],
  ])('a date written as %s', (cited, kept) => {
    const c = cited.split(' ')[0]!
    expect(holds(turn(`- ${RULE} (${kept})`), `\u4f60 ${c} \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
  })
  it('a notice in a turn the person started keeps what the turn read', () => {
    const s = turn(RULE_DATED)
    s.ask('<walnut-message kind="notification" from="Walnut">a background command finished</walnut-message>')
    expect(holds(s, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
  })
  it('a date with a time after it, and words a file of rules wraps onto its next line', () => {
    expect(holds(turn(`- ${RULE} (2026-12-15 10:00)`), `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
    const wrapped = '- Seeds are sown in clay pots or wooden trays, never\n  paper cups, cuttings too (12-09).'
    expect(holds(turn(wrapped), 'Your rule says \u201cnever paper cups\u201d for seeds, cuttings too.')).toEqual([])
  })
  it.each([
    // A version, a fraction, a count: no date to check, only the words.
    ['- Bump the SDK to 1.12 when it ships', 'You said the SDK goes to 1.12, so I bumped it.'],
    ['- Three of four (3/4) runs passing is enough for a flaky spec', 'You said 3/4 runs passing is enough for a flaky spec.'],
    ['- Retry the upload 3-4 times before you stop', 'You said to retry the upload 3-4 times before stopping.'],
  ])('not a date: %s', (memory, text) => {
    expect(holds(turn(memory), text)).toEqual([])
  })
  it('the person\'s own message of this turn', () => {
    // "make the button blue" / "as you said, I made the button blue"
    expect(holds(turn(undefined, '\u628a\u6309\u94ae\u6539\u6210\u84dd\u8272'), '\u6309\u4f60\u8bf4\u7684\uff0c\u6211\u628a\u6309\u94ae\u6539\u6210\u84dd\u8272\u4e86\u3002')).toEqual([])
    expect(holds(turn(undefined, 'make the save button blue please'), 'As you asked, I will make the save button blue.')).toEqual([])
    // Its own words for what he said: English words count by their stems.
    expect(holds(turn(undefined, 'please skip the flaky test'), 'I skipped the flaky test because you told me to.')).toEqual([])
  })
  it('an ORG rule Walnut put in this turn\'s message', () => {
    const ask = '<system-reminder>ORG rules: 4. Any fence that needs paint goes to a new crew, never to the foreman\'s own helper (Alice, 12-15).</system-reminder>\nwhy a crew?'
    expect(holds(turn(undefined, ask), 'Per your rule from 12-15, any fence that needs paint goes to a new crew.')).toEqual([])
  })
  it('his message in a task\'s conversation, with its date and the words it quotes', () => {
    const s = session()
    s.ask('why did you pick that one?')
    s.post('mcp__walnut__task_history', { id: 'abcd1234' }, { messages: [{ role: 'user', timestamp: '2026-12-15T10:00:00Z', sentBy: 'person', personText: 'water the ferns first, only call me for the big pots' }] })
    expect(holds(s, CHOOSE)).toEqual([])
  })
  it('a thread message of his, dated by its "at"', () => {
    const s = session()
    s.ask('why did you pick that one?')
    s.post('mcp__walnut__thread_get', { id: 'th-1' }, { messages: [{ id: 'm1', at: '2026-12-15T10:00:00Z', text: 'water the ferns first, only call me for the big pots' }] })
    expect(holds(s, CHOOSE)).toEqual([])
  })
  it('his words read anywhere this turn (a chat tool), and a read of his rules even after the turn read a lot', () => {
    const s = session()
    s.ask('what about the old fix?')
    s.post('mcp__chat__read_messages', { channel: 'D1' }, { messages: [{ from: 'alice', text: 'we will not do the old disk fix, leave it' }] })
    expect(holds(s, "You said we will not do the old disk fix, so I left it.")).toEqual([])
    const big = 'x'.repeat(31000)
    const t = session()
    t.ask('why not you do it?')
    for (let i = 0; i < 21; i++) t.post('Bash', { command: `cat /src/big-${i}.txt`, description: 'd' }, { stdout: big })
    // Past the turn's keep, another read is not kept; one of where his rules are kept is.
    t.post('mcp__chat__read_messages', { channel: 'D1' }, { messages: [{ from: 'alice', text: 'we will not do the old disk fix, leave it' }] })
    expect(held(t, 'You said we will not do the old disk fix, so I left it.')).toBe(true)
    const u = session()
    u.ask('why not you do it?')
    for (let i = 0; i < 21; i++) u.post('Bash', { command: `cat /src/big-${i}.txt`, description: 'd' }, { stdout: big })
    u.post('mcp__walnut__memory_read', { path: 'memory/USER.md' }, { content: RULE_DATED })
    expect(holds(u, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
  })
  it.each(RULE_READ_OPS.map((op) => [op]))('a read through %s, and through the CLI', (op) => {
    const s = session()
    s.ask('why not you do it?')
    s.post(`mcp__walnut__${op}`, { id: 'abcd1234' }, { text: RULE_DATED })
    expect(holds(s, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`), op).toEqual([])
    const c = session()
    c.ask('why not you do it?')
    c.post('Bash', { command: `walnut tools call ${op} '{"id":"abcd1234"}'`, description: 'd' }, { stdout: RULE_DATED })
    expect(holds(c, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`), op).toEqual([])
  })
  it.each([['Read', { file_path: '/home/u/.open-walnut/memory/USER.md' }], ['Bash', { command: 'cat ~/notes/guidance.md', description: 'd' }]] as const)('a file of rules read with %s', (tool, input) => {
    const s = session()
    s.ask('why not you do it?')
    s.post(tool, input, { stdout: RULE_DATED, file: { content: RULE_DATED } })
    expect(holds(s, `\u4f60 12-15 \u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toEqual([])
  })
  it.each([
    // Not a citation: "you are right", asked or only if, someone's quoted words, code.
    '\u4f60\u8bf4\u7684\u5bf9\u3002', 'If you said so, I will leave it.', 'Did you set a rule for this?', '\u4ed6\u95ee\u300c\u6309\u4f60\u7684\u89c4\u77e9\u8be5\u600e\u4e48\u529e\u300d\u3002', 'Run `grep "your rule" notes.md` to see.',
    // A word of his, not a rule of his; someone else's words ("he said this file is too big").
    'Once you set the flag, the job runs.', 'The parser you wrote is fine.', 'It is under your home folder.', 'By your last commit it was green.', '\u4ed6\u8bf4\u8fc7\u8fd9\u4e2a\u6587\u4ef6\u592a\u5927\u3002',
  ].map((t) => [t]))('%s', (text) => {
    expect(holds(turn(), text).filter((r) => HELD.test(r)), text).toEqual([])
  })
})

describe('his name is the installer\'s, never one written in the code', () => {
  it.each([
    ['English, his first name', `Alice\u2019s rule: ${EN_RULE}`],
    ['English, his last name', `Smith said ${EN_RULE}`],
  ])('a citation by %s is held, and goes when his memory holds it', (_n, text) => {
    expect(held(turn(), text), text).toBe(true)
    expect(holds(turn(`- ${EN_RULE}`), text), text).toEqual([])
  })
  it('a name in Chinese', () => {
    // "zhang san's rule: ..." for a user named zhang san
    const s = session(undefined, { name: '\u5f20\u4e09' })
    s.ask('why not you do it?')
    expect(held(s, `\u5f20\u4e09\u5b9a\u7684\u89c4\u77e9\uff1a${RULE}\u3002`)).toBe(true)
  })
  it('another person\'s name is none of his, and with no name set "you" still cites him', () => {
    expect(holds(turn(), `Bob\u2019s rule: ${EN_RULE}`).filter((r) => HELD.test(r))).toEqual([])
    const s = session()
    s.ask('why not you do it?')
    expect(holds(s, `Alice\u2019s rule: ${EN_RULE}`).filter((r) => HELD.test(r))).toEqual([])
    const t = session()
    t.ask('why not you do it?')
    expect(held(t, `You said ${EN_RULE}`)).toBe(true)
  })
  it('the hook sets the words of his name first, and only letters and digits of it', () => {
    const cmds = (name: string | null) => Object.values(readbackGuardHooks({}, name) as Record<string, Array<{ hooks: Array<{ command: string }> }>>).map((g) => g[0]!.hooks[0]!.command)
    for (const c of cmds('Alice Smith')) expect(c.startsWith("WRB_NAME='alice|smith'\n"), c.slice(0, 40)).toBe(true)
    for (const c of cmds('Ann-Marie (O\'Neil) *')) expect(c.split('\n')[0]).toBe("WRB_NAME='ann|marie|neil'")
    for (const c of cmds(null)) expect(c).not.toContain('WRB_NAME=\'')
    expect(RULE_CITE_EN.join('|')).toContain(RULE_NAME)
  })
})
