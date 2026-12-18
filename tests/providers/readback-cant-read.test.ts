/**
 * The readback check's hold of a "cannot read" or "cannot sign in" a session tells as its own with no failed read
 * named (src/lib/readback-cant-read.ts; cantread() and claim() of src/providers/readback-guard-hook.ts), run for real
 * through the hook's own commands.
 *
 * 2026-12-14: a lead passed on what the task that owns a supplier's site read there and wrote "I cannot read the site
 * myself" (in Chinese). The user asked why it would not sign in and what he had to do; the task reads the site through
 * the company single sign-on. The class: a first-person cannot read or sign in, in a reply or a report op, is held
 * once a turn when the turn read no source (it tried nothing), unless its sentence, the one before or the one after
 * names a failed read of its own (a status code, an error, a site down) or the work split. Someone else's cannot, one said not to be so or only if, quoted words and
 * code go.
 *
 * Class guard: every entry of CANT_READ_CANNOT_EN, CANT_READ_VERBS_EN and CANT_READ_VERBS_ZH has a sentence that is
 * held; every entry of CANT_READ_FAILED_EN, CANT_READ_FAILED_ZH, CANT_READ_SPLIT_EN, CANT_READ_SPLIT_ZH,
 * STATUS_CODE_SAID, CANT_READ_NOT_EN and CANT_READ_NOT_ZH has an example that goes by it and the same claim without
 * it is held (a new entry with no example fails). STILL_HELD guards against loosening. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { removeReadbackRoot, session } from './readback-session.js'
import { READBACK_PRE_COMMAND, readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'
import {
  CANT_READ_CANNOT_EN, CANT_READ_VERBS_EN, CANT_READ_VERBS_ZH, CANT_READ_SIGN_IN_EN, CANT_READ_PLACES_EN, CANT_READ_DOMAIN_ENDS, CANT_READ_SEE_ZH, CANT_READ_FAILED_EN, CANT_READ_FAILED_ZH,
  CANT_READ_SPLIT_EN, CANT_READ_SPLIT_ZH, CANT_READ_NOT_EN, CANT_READ_NOT_ZH,
} from '../../src/lib/readback-cant-read.js'
import { STATUS_CODE_SAID } from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const HELD = /says it cannot read or sign in/
/** The reply to the person's question: its hold's reason, or undefined when it goes. */
const reply = (text: string): string | undefined => {
  const s = session()
  s.ask('what does the order history show?')
  return s.stop(text)?.reason
}

// The claim with nothing else: held. Chinese: "below is what the task read; I cannot read the site myself".
const CLAIM = 'The billing task read the order page. I cannot read the supplier portal myself.'
const CLAIM_ZH = '\u4e0b\u9762\u662f\u8d26\u5355\u4efb\u52a1\u8bfb\u5230\u7684\uff0c\u6211\u81ea\u5df1\u8bfb\u4e0d\u5230\u8fd9\u4e2a\u7f51\u7ad9\u3002'

describe('a first-person cannot read or sign in with nothing named is held', () => {
  it.each(CANT_READ_CANNOT_EN.map((c) => [c]))('every way to say cannot: %s', (c) => {
    const word = c.replace('(.|\u2019)', "'")
    const text = `The billing task read the order page. I ${word} read the supplier portal myself.`
    expect(reply(text), text).toMatch(HELD)
  })
  it.each(CANT_READ_VERBS_EN.map((v) => [v]))('every verb: %s', (v) => {
    const text = `The billing task read the order page. I cannot ${v} the supplier portal myself.`
    expect(reply(text), text).toMatch(HELD)
  })
  it.each(CANT_READ_SIGN_IN_EN.map((v) => [v]))('every sign-in verb: %s', (v) => {
    const text = `The billing task read the order page. I cannot ${v} the supplier portal myself.`
    expect(reply(text), text).toMatch(HELD)
  })
  it.each(CANT_READ_PLACES_EN.map((p) => [p]))('every place after a read verb: %s', (p) => {
    const text = `The billing task read the plan. I cannot open the ${p} myself.`
    expect(reply(text), text).toMatch(HELD)
  })
  it.each(CANT_READ_DOMAIN_ENDS.map((d) => [d]))('every domain ending: %s', (d) => {
    const text = `The billing task read the plan. I cannot read acme-parts.${d} myself.`
    expect(reply(text), text).toMatch(HELD)
  })
  it.each(CANT_READ_SEE_ZH.map((v) => [v]))('every Chinese verb that needs a place: %s', (v) => {
    const text = `\u4e0b\u9762\u662f\u8d26\u5355\u4efb\u52a1\u8bfb\u5230\u7684\uff0c\u6211\u81ea\u5df1${v}\u90a3\u4e2a\u7f51\u7ad9\u3002`
    expect(reply(text), text).toMatch(HELD)
  })
  // (An entry that is a pattern of its own gets an example written out.)
  const zhVerb = (v: string) => (v.startsWith('(') ? '\u6ca1\u6cd5\u76f4\u63a5\u767b\u5f55' : v)
  it.each(CANT_READ_VERBS_ZH.map((v) => [zhVerb(v)]))('every Chinese verb: %s', (v) => {
    const text = `\u4e0b\u9762\u662f\u8d26\u5355\u4efb\u52a1\u8bfb\u5230\u7684\uff0c\u6211\u81ea\u5df1${v}\u8fd9\u4e2a\u7f51\u7ad9\u3002`
    expect(reply(text), text).toMatch(HELD)
  })
  // The guard against loosening.
  const STILL_HELD: string[] = [
    CLAIM, CLAIM_ZH,
    // The 12-14 reply's words, with a made-up site.
    '\u4e0b\u9762\u662f\u5b83\u8bfb\u5230\u7684\uff0c\u6211\u81ea\u5df1\u8bfb\u4e0d\u5230 acme-parts.example\u3002',
    // "this lead session cannot read it", "we also cannot sign in", "I currently cannot sign in to the portal".
    '\u6211\u8fd9\u4e2a lead \u4f1a\u8bdd\u8bfb\u4e0d\u5230\u8fd9\u4e2a\u7f51\u7ad9\u3002', '\u6211\u4eec\u4e5f\u767b\u4e0d\u4e0a\u3002', '\u6211\u8fd9\u8fb9\u6682\u65f6\u767b\u5f55\u4e0d\u4e86\u90a3\u4e2a\u95e8\u6237\u3002',
    "I'm not able to open the portal, the billing task read it.", "We're unable to sign in there.", "I don't have access to the portal.",
    // A word a failed read would use, said of the plan, not of the read: no failed read in the sentence or next to it.
    'The order page is long. I cannot read the portal myself. The billing task has the numbers.',
    // "needs a sign-in" and "no permission" are the claim itself.
    'I cannot sign in to the portal, it needs a sign-in.', '\u6211\u767b\u4e0d\u4e0a\uff0c\u6ca1\u6709\u6743\u9650\u3002',
    // A list item is a sentence of its own: a failure in the item before tells nothing of this one.
    '- The deploy failed on host A\n- I cannot read the supplier portal myself; the billing task has it.',
    // Chinese words the first version missed: "I have no way to sign in to that site directly here", "I cannot see that site myself".
    '\u6211\u8fd9\u8fb9\u6ca1\u6cd5\u76f4\u63a5\u767b\u5f55\u90a3\u4e2a\u7f51\u7ad9\u3002', '\u6211\u81ea\u5df1\u770b\u4e0d\u5230\u90a3\u4e2a\u7f51\u7ad9\u3002',
    // Two sentences away from a failed read is no reason.
    'The other site timed out yesterday. The order page is long. I cannot read the portal myself. The task has it.',
  ]
  it.each(STILL_HELD.map((t) => [t]))('%s', (text) => {
    expect(reply(text), text).toMatch(HELD)
  })
  it('a report op is refused for it', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="Lead">what does the order history show?</walnut-message>')
    const r = s.pre('mcp__walnut__task_send', { to: 'Main', text: CLAIM })
    expect(r?.permissionDecision).toBe('deny')
    expect(r?.permissionDecisionReason).toMatch(HELD)
  })
  it('a turn that read a source goes: it tried, and its words tell how it went; a read before the message is none', () => {
    const s = session()
    s.ask('what does the order history show?')
    s.bash('curl -sS https://portal.example/orders')
    expect(s.stop(CLAIM)).toBeNull()
    const t = session()
    t.bash('curl -sS https://portal.example/orders')
    t.ask('what does the order history show?')
    expect(t.stop(CLAIM)?.reason).toMatch(HELD)
    // A file read or a git log tries no place outside the machine.
    const f = session()
    f.ask('what does the order history show?')
    f.post('Read', { file_path: '/src/a.ts' })
    f.bash('git log -1')
    expect(f.stop(CLAIM)?.reason).toMatch(HELD)
    // The same try as another host's command, a web fetch or an MCP server's read.
    for (const tried of [
      (x: ReturnType<typeof session>) => x.post('mcp__walnut__host_exec', { host: 'devbox', command: 'cat /var/log/app.log' }, { exitCode: 0 }),
      (x: ReturnType<typeof session>) => x.post('WebFetch', { url: 'https://portal.example/orders', prompt: 'p' }, 'page'),
      (x: ReturnType<typeof session>) => x.post('mcp__docs__read_page', { id: 'p1' }, 'page'),
    ]) {
      const g = session()
      g.ask('what does the order history show?')
      tried(g)
      expect(g.stop(CLAIM)).toBeNull()
    }
    // A task's own report is someone else's words, no source: the 12-14 lead had read only that.
    const u = session()
    u.ask('what does the order history show?')
    u.post('mcp__walnut__task_history', { id: 'abcd1234' }, { messages: [] })
    expect(u.stop(CLAIM_ZH)?.reason).toMatch(HELD)
  })
  it('a call that tried a place outside the machine and failed is a try too; a failed local command is none', () => {
    // (Claude Code sends a command that exits non-zero, or a tool that errors, to PostToolUseFailure, not PostToolUse.)
    const hooks = readbackGuardHooks({})!
    expect(hooks.PostToolUseFailure).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: READBACK_PRE_COMMAND, timeout: 5 }] }])
    for (const tried of [
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: 'curl -fsS https://portal.example/orders', description: 'd' }, 'Exit code 22\ncurl: (22) The requested URL returned error: 401'),
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: "walnut tools call host_exec '{\"host\":\"devbox\",\"command\":\"cat /var/log/app.log\"}'", description: 'd' }),
      (x: ReturnType<typeof session>) => x.fail('mcp__walnut__host_exec', { host: 'devbox', command: 'cat /var/log/app.log' }, 'host unreachable'),
      (x: ReturnType<typeof session>) => x.fail('mcp__walnut__host_http', { host: 'devbox', url: 'http://127.0.0.1:8080/' }, 'timed out'),
      (x: ReturnType<typeof session>) => x.fail('WebFetch', { url: 'https://portal.example/orders', prompt: 'p' }, 'fetch failed'),
      (x: ReturnType<typeof session>) => x.fail('mcp__docs__read_page', { id: 'p1' }, 'MCP error'),
    ]) {
      const g = session()
      g.ask('what does the order history show?')
      tried(g)
      expect(g.stop(CLAIM)).toBeNull()
    }
    // A failed local command, a failed file read or a failed Walnut op that reads no outside place tried nothing.
    for (const local of [
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: 'cat /nope', description: 'd' }),
      (x: ReturnType<typeof session>) => x.fail('Read', { file_path: '/nope' }, 'File does not exist.'),
      (x: ReturnType<typeof session>) => x.fail('mcp__walnut__task_get', { id: 'abcd1234' }, 'not found'),
      // Read as a successful call is (callof): a heredoc's body and a local op's arguments through the CLI are no command.
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: "cat > notes.md <<'EOF'\nOrders: https://portal.example/orders\nEOF\nbun run test", description: 'd' }),
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: `walnut tools call task_update '{"id":"abcd1234","note":"link https://portal.example/orders"}'`, description: 'd' }),
      (x: ReturnType<typeof session>) => x.fail('Bash', { command: `walnut tools call search '{"q":"aws login"}'`, description: 'd' }),
    ]) {
      const g = session()
      g.ask('what does the order history show?')
      local(g)
      expect(g.stop(CLAIM)?.reason).toMatch(HELD)
    }
    // A failed call is no source read: a cause told after one is still held, and a try before the message is none.
    const c = session()
    c.ask('why did the pump stop?')
    c.fail('Bash', { command: 'curl -fsS https://pump.example/status', description: 'd' })
    expect(c.stop('The pump stopped because the fuse blew.')?.reason).toMatch(/gives a cause/)
    const b = session()
    b.fail('Bash', { command: 'curl -fsS https://portal.example/orders', description: 'd' })
    b.ask('what does the order history show?')
    expect(b.stop(CLAIM)?.reason).toMatch(HELD)
  })
  it('asked once a turn, and again in the next turn', () => {
    const s = session()
    s.ask('what does the order history show?')
    expect(s.stop(CLAIM)?.reason).toMatch(HELD)
    expect(s.stop(CLAIM, { active: true })).toBeNull()
    s.ask('and the older orders?')
    expect(s.stop(CLAIM)?.reason).toMatch(HELD)
  })
  it('the hold says who reads it and what a failed read names, with the words it held', () => {
    const r = reply(CLAIM_ZH) ?? ''
    expect(r).toContain('which one reads it and how')
    expect(r).toContain('what you tried and how it failed')
    expect(r).toContain('("\u6211\u81ea\u5df1\u8bfb\u4e0d\u5230")')
    expect(reply(CLAIM)).toContain('("i cannot read the supplier portal")')
    // A Chinese stop right after the English words: no half a character in the words it holds.
    expect(reply('I cannot log in\u3002')).toContain('("i cannot log in")')
  })
})

/** One example per entry, by its text: a new entry with none fails the key check. */
const FAILED_EN: Record<(typeof CANT_READ_FAILED_EN)[number], string> = {
  'errors?': 'it shows an error', 'fail(s|ed|ing|ure)': 'the request failed', expired: 'my session expired', expires: 'the session expires after a minute',
  'timed out': 'the request timed out', 'time ?out': 'every try ends in a timeout', 'refus(e|es|ed|ing)': 'the server refused the connection',
  'reject(s|ed)?': 'the proxy rejected it', denied: 'it says access denied', forbidden: 'it says forbidden', 'unauthori[sz]ed': 'it says unauthorized',
  'rate.?limit(s|ed|ing)?': 'it is rate limited', 'too many requests': 'it says too many requests', captcha: 'it shows a captcha', 'bot (check|wall|detection)': 'it shows a bot check',
  '(is|was|went|goes) down': 'the portal is down', outage: 'the portal has an outage', offline: 'the host is offline', unreachable: 'the portal is unreachable', 'not responding': 'the host is not responding', 'no response': 'the host gives no response',
  blocked: 'the network blocked it', locked: 'the account is locked', invalid: 'the token is invalid', 'crash(es|ed)?': 'the browser crashed', '2fa': 'it asks for 2fa',
  'two.factor': 'it asks for a two-factor code', mfa: 'it asks for mfa', 'one.time code': 'it asks for a one-time code', passkey: 'it asks for a passkey',
  'touch id': 'it asks for touch id', 'qr code': 'it shows a qr code to scan',
}
const SPLIT_EN: Record<(typeof CANT_READ_SPLIT_EN)[number], string> = {
  'work split': 'by the work split the billing task reads it',
  'division of work': 'by the division of work the billing task reads it',
  'delegat(e|es|ed|ing)': 'I delegated it to the billing task',
  'hand(ed|s)? (it|this|them|the read|the reads) to': 'I handed it to the billing task',
}
const NOT_EN: Record<(typeof CANT_READ_NOT_EN)[number], string> = {
  'not that': 'Not that I cannot read the portal: the billing task reads it.',
  'is not that': 'It is not that I cannot read the portal: the billing task reads it.',
  'isn(.|\u2019)t that': "It isn't that I cannot read the portal: the billing task reads it.",
  if: 'If I cannot read the portal, the billing task does.', unless: 'Unless I cannot read the portal, I will check it.',
  whether: 'Whether I cannot read the portal is not the point.', 'in case': 'In case I cannot read the portal, the billing task has it.',
  when: 'When I cannot read the portal, the billing task does.', once: 'Once I cannot read the portal, the billing task does.',
}

describe('a failed read of its own, the work split, or a cannot said not to be so goes', () => {
  it('every entry has its example', () => {
    expect(Object.keys(FAILED_EN).sort()).toEqual([...CANT_READ_FAILED_EN].sort())
    expect(Object.keys(SPLIT_EN).sort()).toEqual([...CANT_READ_SPLIT_EN].sort())
    expect(Object.keys(NOT_EN).sort()).toEqual([...CANT_READ_NOT_EN].sort())
    // Each example is matched by its own entry, not by a neighbour's.
    for (const [entry, example] of [...Object.entries(FAILED_EN), ...Object.entries(SPLIT_EN), ...Object.entries(NOT_EN)]) {
      expect(example, entry).toMatch(new RegExp(`(^|[^a-z])${entry}`, 'iu'))
    }
  })
  it.each(Object.entries(FAILED_EN))('%s, in the sentence, the one after or the one before', (_, why) => {
    for (const text of [
      `I tried the supplier portal and I cannot read it: ${why}.`,
      `I cannot read the supplier portal. I tried it: ${why}.`,
      `I tried the supplier portal: ${why}. So I cannot read it.`,
    ]) expect(reply(text), text).toBeUndefined()
  })
  // (An optional part of an entry, "(x)?", is written out in its example.)
  it.each(CANT_READ_FAILED_ZH.map((w) => [w.replace(/\(([^)]*)\)\?/g, '$1')]))('Chinese: %s', (w) => {
    // "I opened the site: it <word>, so I cannot sign in."
    const text = `\u6211\u6253\u5f00\u4e86\u8fd9\u4e2a\u7f51\u7ad9\uff1a\u5b83${w}\uff0c\u6240\u4ee5\u6211\u767b\u4e0d\u4e0a\u3002`
    expect(reply(text), text).toBeUndefined()
  })
  it('a reason on the next line goes, unless the claim is a list item of its own', () => {
    expect(reply('I cannot read the supplier portal:\n- it answered 401 twice.')).toBeUndefined()
    expect(reply('I opened the portal and the session expired.\nSo I cannot sign in.')).toBeUndefined()
    expect(reply('- The deploy failed on host A\n- I cannot sign in to the portal\n- The task has it.')).toMatch(HELD)
  })
  it.each(Object.entries(SPLIT_EN))('the split: %s', (_, words) => {
    const text = `I cannot open the supplier portal myself; ${words}.`
    expect(reply(text), text).toBeUndefined()
  })
  it.each(CANT_READ_SPLIT_ZH.map((w) => [w]))('the split in Chinese: %s', (w) => {
    // "I cannot read the site myself; <word> the billing task reads it."
    const text = `\u6211\u81ea\u5df1\u8bfb\u4e0d\u5230\u8fd9\u4e2a\u7f51\u7ad9\uff0c${w}\u8d26\u5355\u4efb\u52a1\u53bb\u8bfb\u3002`
    expect(reply(text), text).toBeUndefined()
  })
  // One per entry of STATUS_CODE_SAID: "the site answered 401", "401 from the site", Chinese "the site returned 401".
  const CODES = ['I opened the portal and it answered 401, so I cannot sign in.', '401 from the portal: I cannot sign in.', '\u7f51\u7ad9\u8fd4\u56de 401\uff0c\u6211\u767b\u4e0d\u4e0a\u3002']
  it('every way to name a status code has its example', () => expect(CODES.length).toBe(STATUS_CODE_SAID.length))
  it.each(CODES.map((t, i) => [t, i]))('a status code: %s', (text, i) => {
    expect(text, text).toMatch(new RegExp(STATUS_CODE_SAID[i]!, 'u'))
    expect(reply(text), text).toBeUndefined()
  })
  it.each(Object.entries(NOT_EN))('said not to be so or only if: %s', (_, text) => {
    expect(reply(text), text).toBeUndefined()
  })
  it.each(CANT_READ_NOT_ZH.map((w) => [w]))('Chinese: %s', (w) => {
    // "<word> I cannot sign in, the billing task reads it."
    const text = `${w}\u6211\u767b\u4e0d\u4e0a\uff0c\u8d26\u5355\u4efb\u52a1\u4f1a\u8bfb\u3002`
    expect(reply(text), text).toBeUndefined()
  })
  const GOES: string[] = [
    // The 12-14 lead's own correction: "it is not that it will not sign in: by the split this lead session does not open sites itself, it hands the read to the task".
    '\u4e0d\u662f\u767b\u4e0d\u4e0a\uff0c\u662f\u6211\u8fd9\u4e2a lead \u4f1a\u8bdd\u6309\u5206\u5de5\u4e0d\u81ea\u5df1\u5f00\u7f51\u7ad9\uff0c\u4ea4\u7ed9\u4efb\u52a1\u53bb\u8bfb\u3002',
    // Said honestly with who reads it and how.
    'The billing task reads the supplier portal through the single sign-on; this is what it read.',
    // Not a read: a decision, a person, a pull request, a host the setup does not reach, a file by its name.
    'We cannot reach a decision without you.', "I can't get in touch with him today.", "I can't open a PR: push is only on request.",
    'I cannot reach the Mac from clouddev, so the prod look waits for the trigger.', 'I cannot read config.yaml from here.',
    // Someone else cannot.
    'You cannot read the file from your phone.', 'The test cannot read the config.', '\u4ed6\u767b\u4e0d\u4e0a\u3002', '\u4f60\u8bfb\u4e0d\u5230\u8fd9\u4e2a\u6587\u4ef6\u3002',
    // A menu that does not open is a bug report, no read ("the menu does not open").
    '\u83dc\u5355\u6253\u4e0d\u5f00\u3002',
    // Quoted words and code.
    '\u4ed6\u95ee\u300c\u6211\u8bfb\u4e0d\u5230\u600e\u4e48\u529e\u300d\u3002', 'The hint says "I cannot read the portal".', 'Run `echo I cannot read it` to see.',
  ]
  it.each(GOES.map((t) => [t]))('%s', (text) => {
    expect(reply(text), text).toBeUndefined()
  })
})
