/**
 * The turn-end reply-language rewrite (src/core/sessions/reply-language-stop.ts): the Stop hook
 * counts the reply's Chinese characters and Latin words on the session's host and sends only the two
 * numbers; a reply with none in the user's language and words enough in another goes back, with a
 * note no chat draws (lib/hidden-from-chat.ts).
 *
 * The real hook command runs in /bin/sh against a stub `walnut` that answers with the arguments it
 * got. MACHINE SAFETY: the only files made are this test's own folder in the temp directory (the
 * stub), removed at the end; the hook only reads its stdin.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../../setup/exec-guard.js'
import { AGAIN_MIN_WORDS, STOP_UNANSWERED_HOOK_COMMAND } from '../../../src/providers/stop-unanswered-hook.js'
import { STOP_MIN_WORDS, replyCountsOf, replyLanguageStopReason, replyMissesScript } from '../../../src/core/sessions/reply-language-stop.js'
import { HIDDEN_FROM_CHAT_MARK, hiddenFromChat } from '../../../src/lib/hidden-from-chat.js'
import { countReplyWords, turnFinalReply } from '../../../src/core/sessions/reply-language-count.js'
import { getOp } from '../../../src/ops/registry.js'

// Test data in another script, as escapes: "This was fixed and is live, please take a look."
const ZH = '\u8fd9\u4e2a\u95ee\u9898\u5df2\u7ecf\u4fee\u597d\u5e76\u4e0a\u7ebf\uff0c\u8bf7\u770b\u4e00\u4e0b\u3002'
const ENGLISH = 'The gate is live on production and I checked it there. '.repeat(4).trim()

let root = ''
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-reply-lang-'))
  fs.mkdirSync(path.join(root, 'bin'))
  fs.writeFileSync(path.join(root, 'bin', 'walnut'), '#!/bin/sh\nprintf \'{"decision":"block","args":%s}\\n\' "$4"\n', { mode: 0o755 })
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** The `reply_lang` the real hook sends for this final text, or undefined when it sends none. */
function counted(message: string | undefined, raw?: string): string | undefined {
  const input = raw ?? JSON.stringify({ session_id: 's', transcript_path: '/nonexistent.jsonl', cwd: '/home/u', hook_event_name: 'Stop', stop_hook_active: false, ...(message === undefined ? {} : { last_assistant_message: message }) })
  const r = spawnSync('/bin/sh', ['-c', STOP_UNANSWERED_HOOK_COMMAND], {
    input, encoding: 'utf8', env: { PATH: guardedPath([], `${path.join(root, 'bin')}:/usr/bin:/bin`), HOME: '/home/u' },
  })
  expect(r.status, r.stderr).toBe(0)
  const out = r.stdout.trim()
  return out ? (JSON.parse(out) as { args: { reply_lang?: string } }).args.reply_lang : undefined
}

describe('the Stop hook counts the reply, never sends it', () => {
  it('an English reply: no Chinese, its words', () => {
    expect(counted(ENGLISH)).toBe('0:40')
  })

  it('a Chinese reply with code, paths and identifiers: its Chinese counts, code blocks and inline code do not', () => {
    const msg = `${ZH}\n\n\`walnut-dev land\` ran on clouddev.\n\n\`\`\`bash\ngit rebase refs/trunk/main\ngit log --oneline -3\n\`\`\`\n`
    expect(counted(msg)).toBe('15:3')
  })

  it('paths, links, file names and Walnut\'s card lines are no words', () => {
    const msg = 'see /home/u/a.md https://x.io/a/b src/core/x.ts README.md\n<walnut-card thread="th-0a1b2c3d" state="answered" summary="Done and live on production now"/>\nok then'
    expect(counted(msg)).toBe('0:3')
  })

  // 2026-12-01: an English reply passed with 13 Chinese characters, a task title in a tag's label.
  it('tags, quotes and acronyms are no words', () => {
    const tag = '<task-ref id="5f136256" label="\u5ba1\u6279\uff1a\u811a\u672c\u91cc\u4e00\u884c"/>'
    expect(counted(`${tag} The gate check is fixed and your approval still counts.`)).toBe('0:10')
    expect(counted('He wrote \u201c\u5df2\u7ecf\u4fee\u597d\u201d and \u300c\u5ba1\u6279\u300d and "done here" today.')).toBe('0:5')
    expect(counted('The PR and CR and API are ready for QA review.')).toBe('0:7')
  })

  // 2026-12-01: a tag over lines with an English draft in its summary counted the draft as the reply's words.
  it('every line of a card tag over lines is no words; words outside it still count, and an unclosed start skips only its own line', () => {
    const tag = '<walnut-card thread="th-0a1b2c3d" state="needs" ask="Send the note?" summary="Booked for Monday.\nSuggested note:\nHello neighbour,\nThe loaves are ready at nine.\nThe bakery" options="Send; Not yet"\n  kind="outward" why="it goes to a neighbour"/>'
    expect(counted(tag)).toBe('0:0')
    expect(counted(`${ZH}\n\n${tag}`)).toBe('15:0')
    expect(counted(`ok then\n${tag}\nsee you`)).toBe('0:4')
    expect(counted('<walnut-card thread="th-0a1b2c3d" state="answered" summary="Rye is\nbaked today')).toBe('0:2')
  })

  it('a reply in a code block only has no words to judge', () => {
  expect(counted('```\nnpm run build && npm test -- --watch false\n```')).toBe('0:0')
})

  it('Chinese the CLI wrote as JSON escapes counts too', () => {
    const raw = JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: `${ZH} ok` }).replace(/[\u4e00-\u9fff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`)
    expect(counted(undefined, raw)).toBe('15:1')
  })

  it('no final text, no count', () => {
    expect(counted(undefined)).toBeUndefined()
  })

  // 2026-12-01: two held sessions wrote the same English reply again, and a held turn asked nothing more.
  it('a stop that follows a hold asks the language check alone, again; with no final text, nothing', () => {
    const run = (input: Record<string, unknown>) => spawnSync('/bin/sh', ['-c', STOP_UNANSWERED_HOOK_COMMAND], {
      input: JSON.stringify(input), encoding: 'utf8', env: { PATH: guardedPath([], `${path.join(root, 'bin')}:/usr/bin:/bin`), HOME: '/home/u' },
    })
    const held = run({ hook_event_name: 'Stop', stop_hook_active: true, transcript_path: '/nonexistent.jsonl', last_assistant_message: ENGLISH })
    expect(held.status, held.stderr).toBe(0)
    expect((JSON.parse(held.stdout.trim()) as { args: unknown }).args).toEqual({ hook: 'stop', again: true, reply_lang: '0:40' })
    expect(run({ hook_event_name: 'Stop', stop_hook_active: true }).stdout).toBe('')
    // A short reply asks nothing: the server's floor, in the hook.
    expect(run({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'The fence is up.' }).stdout).toBe('')
    expect(AGAIN_MIN_WORDS).toBe(STOP_MIN_WORDS)
  })
})

// The server counts a reply an older hook brought no counts for (reply-language-count.ts): the same
// rules as the hook's awk, on one table, so the two never drift apart.
describe('the server\'s count is the hook\'s', () => {
  const TAG_OVER_LINES = '<walnut-card thread="th-0a1b2c3d" state="needs" ask="Send the note?" summary="Booked for Monday.\nSuggested note:\nHello neighbour,\nThe loaves are ready at nine.\nThe bakery" options="Send; Not yet"\n  kind="outward" why="it goes to a neighbour"/>'
  const TABLE = [
    ENGLISH,
    `${ZH}\n\n\`walnut-dev land\` ran on clouddev.\n\n\`\`\`bash\ngit rebase refs/trunk/main\n\`\`\`\n`,
    'see /home/u/a.md https://x.io/a/b src/core/x.ts README.md\n<walnut-card thread="th-0a1b2c3d" state="answered" summary="Done"/>\nok then',
    '<task-ref id="5f136256" label="\u5ba1\u6279\uff1a\u811a\u672c\u91cc\u4e00\u884c"/> The gate check is fixed and your approval still counts.',
    'He wrote \u201c\u5df2\u7ecf\u4fee\u597d\u201d and \u300c\u5ba1\u6279\u300d and "done here" today.',
    'The PR and CR and API are ready for QA review.',
    `${ZH} ok and some English words here`,
    // A card tag over several lines: no line of it is the reply's words (2026-12-01: this count read only one line at a time).
    `${ZH}\n\n${TAG_OVER_LINES}`,
    `ok then\n${TAG_OVER_LINES}\nsee you`,
    '<walnut-card thread="th-0a1b2c3d" state="answered" summary="Rye is\nbaked today',
    // A code block ends at its own fence only: another fence mark inside it is code.
    '~~~\n```\nwords inside the block\n~~~\nwords after it',
    '````\n```\nstill code here\n```\n````\nthree words outside',
  ]
  it('counts each case of the table as the awk does', () => {
    for (const text of TABLE) {
      const c = countReplyWords(text)
      expect(`${c.han}:${c.latin}`, text).toBe(counted(text))
    }
    expect(countReplyWords(`ok then\n${TAG_OVER_LINES}\nsee you`)).toEqual({ han: 0, latin: 4 })
    expect(countReplyWords('~~~\n```\nwords inside the block\n~~~\nwords after it')).toEqual({ han: 0, latin: 3 })
  })

  it('reads only the reply a turn ended on, never an earlier turn\'s or a tool step', () => {
    expect(turnFinalReply([{ role: 'user', text: 'Go.' }, { role: 'assistant', text: 'Done here.' }])).toBe('Done here.')
    expect(turnFinalReply([{ role: 'assistant', text: 'Earlier words.' }, { role: 'user', text: 'Go.' }])).toBeNull()
    expect(turnFinalReply([{ role: 'assistant', text: 'Checking.' }, { role: 'assistant', text: 'Bash', kind: 'tool' }])).toBeNull()
    expect(turnFinalReply([{ role: 'assistant', text: 'Hmm.', kind: 'thinking' }])).toBeNull()
    expect(turnFinalReply(undefined)).toBeNull()
  })
})

describe('a walnut that does not know the counts', () => {
  it('is asked again without them, with the last lines, once', () => {
    // Refuses a call that carries reply_lang, naming it, as zod's strict input does.
    fs.writeFileSync(path.join(root, 'bin', 'walnut'), '#!/bin/sh\necho call >> "$(dirname "$0")/calls"\ncase "$4" in *reply_lang*) echo "Unrecognized key(s) in object: \'reply_lang\'"; exit 1;; esac\nprintf \'{"decision":"block","args":%s}\\n\' "$4"\n', { mode: 0o755 })
    fs.writeFileSync(path.join(root, 'bin', 'calls'), '')
    try {
      const input = JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, transcript_path: '/nonexistent.jsonl', last_assistant_message: ENGLISH })
      const r = spawnSync('/bin/sh', ['-c', STOP_UNANSWERED_HOOK_COMMAND], { input, encoding: 'utf8', env: { PATH: guardedPath([], `${path.join(root, 'bin')}:/usr/bin:/bin`), HOME: '/home/u' } })
      const args = (JSON.parse(r.stdout.trim()) as { args: { reply_lang?: string; last_lines?: string } }).args
      expect(args.reply_lang).toBeUndefined()
      expect(args.last_lines).toBe('x')
      expect(fs.readFileSync(path.join(root, 'bin', 'calls'), 'utf8').trim().split('\n')).toHaveLength(2)
    } finally {
      fs.writeFileSync(path.join(root, 'bin', 'walnut'), '#!/bin/sh\nprintf \'{"decision":"block","args":%s}\\n\' "$4"\n', { mode: 0o755 })
    }
  })
})

describe('the judge', () => {
  it('reads only a count it can trust', () => {
    expect(replyCountsOf('3:120')).toEqual({ han: 3, latin: 120 })
    for (const bad of ['', '3', 'a:b', '1:2:3', 12, null]) expect(replyCountsOf(bad)).toBeNull()
  })

  it('sends back a reply mostly in another language, words enough, and nothing else', () => {
    expect(replyMissesScript({ han: 0, latin: STOP_MIN_WORDS }, 'han')).toBe(true)
    expect(replyMissesScript({ han: 0, latin: STOP_MIN_WORDS - 1 }, 'han')).toBe(false)
    // 2026-12-02: one English sentence of 8 words reached the user (the floor was 15).
    const short = replyCountsOf(counted("I've sent the CEO the results for both gaps."))!
    expect(replyMissesScript(short, 'han')).toBe(true)
    // The reply of 2026-12-01: 13 Chinese characters beside 276 English words is held.
    expect(replyMissesScript({ han: 13, latin: 276 }, 'han')).toBe(true)
    // A Chinese reply full of English terms stays: the send gate's share (0.2).
    expect(replyMissesScript({ han: 30, latin: 60 }, 'han')).toBe(false)
    expect(replyMissesScript({ han: 15, latin: 0 }, 'han')).toBe(false)
    expect(replyMissesScript({ han: 200, latin: 0 }, 'latin')).toBe(true)
    expect(replyMissesScript({ han: 200, latin: 100 }, 'latin')).toBe(false)
    for (const s of ['kana', 'hangul', 'cyrillic', null] as const) expect(replyMissesScript({ han: 0, latin: 900 }, s)).toBe(false)
  })

  it('its note carries the mark every chat drops, and names his setting', () => {
    const reason = replyLanguageStopReason('Talk to the user in Chinese.')
    expect(reason.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(hiddenFromChat(`Stop hook feedback:\n${reason}`)).toBe(true)
    expect(hiddenFromChat(`A summary that quotes it: ${reason}`)).toBe(false)
    expect(reason).toContain('"Talk to the user in Chinese."')
    // A translation, never "the same reply": held sessions wrote the same words again.
    expect(reason).toContain('Translate it into that language')
    const again = replyLanguageStopReason('Talk to the user in Chinese.', true)
    expect(again.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(again).toContain('still not in the language')
  })
})

describe('open_items at the turn end', () => {
  it('holds a stop that follows a hold only on a server that answered `again`', async () => {
    await import('../../../src/ops/index.js')
    const map = getOp('open_items')!.mapResult!
    const reason = replyLanguageStopReason('Talk to the user in Chinese.', true)
    expect(map({ body: { stop: { reason, again: true } }, args: { hook: 'stop', again: true } })).toMatchObject({ decision: 'block' })
    // An older server ignores the field and runs every check: its hold is never printed.
    expect(map({ body: { stop: { reason: 'Walnut: a request waits for your reply.' } }, args: { hook: 'stop', again: true } })).toEqual({})
  })

  it('keeps the hidden note first, before a temp-path note, so the line still opens with the mark', async () => {
    await import('../../../src/ops/index.js')
    const map = getOp('open_items')!.mapResult!
    const saved = process.env.WALNUT_TASK_DIR
    process.env.WALNUT_TASK_DIR = '/home/u/.local/state/open-walnut/tasks/t1'
    try {
      const reason = replyLanguageStopReason('Talk to the user in Chinese.')
      const held = map({ body: { stop: { reason } }, args: { hook: 'stop', tmp_paths: '/tmp/x/plan.md' } }) as { decision?: string; reason?: string }
      expect(held.decision).toBe('block')
      expect(held.reason!.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
      expect(held.reason).toContain('/tmp/x/plan.md')
      expect(hiddenFromChat(`Stop hook feedback:\n${held.reason}`)).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.WALNUT_TASK_DIR; else process.env.WALNUT_TASK_DIR = saved
    }
  })
})
