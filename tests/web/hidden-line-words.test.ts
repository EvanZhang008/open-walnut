/**
 * Every hidden line a chat shows names who wrote it and says what it is
 * (web/src/components/sessions/hidden-line-words.ts, experiment chat_hidden_parts).
 *
 * 2026-12-09, the user, on a fold that read "Engine: 59 state lines · queue-operation:remove ×55,
 * last-prompt, mode, atis-latch": "is this the walnut one or the claude code one, can we make it
 * clear there, also what is this?". The label said "Engine", which is no one's name, and a line
 * such as atis-latch had no words at all.
 *
 * The class: a hidden line whose writer or meaning is left to be guessed. These fail when a new
 * member appears, read from the parser's own source (src/core/history-parse.ts): a transcript line
 * type it learns (KNOWN_TRANSCRIPT_LINE_TYPES), a kind of aside it makes (noteAside, noteDropped),
 * a tag of the engine's it hides, each with no sentence of its own; and from the web's source: a
 * label that does not start with a writer's name, a fold of hidden parts whose label names none.
 * Attachment types and system subtypes have no list in the source: those seen in real transcripts
 * are listed here, and one met later still names its writer (the last tests).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { KNOWN_TRANSCRIPT_LINE_TYPES } from '../../src/core/transcript-line-types.js'
import { asideLine } from '../../web/src/components/sessions/hidden-asides-model'
import { asideAbout, cliLineWords, sentBackAbout, stateLineWords } from '../../web/src/components/sessions/hidden-line-words'
import type { HistoryAside } from '../../web/src/types/session'

const ROOT = path.resolve(__dirname, '../..')
const E = 'Claude Code'
const NO_WORDS_YET = /no description of this kind yet/
const PARSER = fs.readFileSync(path.join(ROOT, 'src/core/history-parse.ts'), 'utf8')
/** What a kind with no sentence of its own falls back to. */
const GENERIC_ABOUT = new Set([asideAbout('engine', 'kind-of-a-later-version', E), asideAbout('walnut', 'kind-of-a-later-version', E), asideAbout('engine', 'system:subtype_of_a_later_version', E)])

/** Every kind of aside the parse makes (src/core/history-parse.ts), and one it does not make yet, for each writer. */
const ASIDES: HistoryAside[] = [
  { who: 'engine', kind: 'lines', text: 'mode', lines: [{ name: 'mode', text: '{"mode":"normal"}' }] },
  { who: 'engine', kind: 'lines', text: 'mode ×2', count: 2 },
  { who: 'engine', kind: 'more', text: '', count: 3 },
  { who: 'engine', kind: 'rewound', text: 'the first message of the branch', count: 4 },
  { who: 'engine', kind: 'cli-line', text: '<task-notification>\n<task-id>b1</task-id>\n</task-notification>' },
  { who: 'engine', kind: 'cli-line', text: '<tag-of-a-later-version>x' },
  { who: 'engine', kind: 'system:stop_hook_summary', text: '{"subtype":"stop_hook_summary","hookCount":2}' },
  { who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":1000}' },
  { who: 'engine', kind: 'system:subtype_of_a_later_version', text: '{}' },
  { who: 'engine', kind: 'kind-of-a-later-version', text: 'words' },
  { who: 'walnut', kind: 'note', text: 'a note for the model alone' },
  { who: 'walnut', kind: 'digest-request', text: 'a digest request' },
  { who: 'walnut', kind: 'cache-warm-up', text: 'a warm-up' },
  { who: 'walnut', kind: 'cache-warm-up-reply', text: 'Ready.' },
  { who: 'walnut', kind: 'kind-of-a-later-version', text: 'words' },
]

describe('every hidden line names its writer', () => {
  it('the label starts with the session\'s engine by its own name, or with Walnut: never with a word that is no one\'s name', () => {
    for (const engine of [E, 'Codex']) {
      for (const aside of ASIDES) {
        const { label } = asideLine(aside, engine)
        expect(label.startsWith(aside.who === 'walnut' ? 'Walnut: ' : `${engine}: `), `${aside.who} ${aside.kind}: "${label}"`).toBe(true)
        expect(label, label).not.toMatch(/\bEngine\b/i)
      }
    }
  })

  it('a line that opens says first what it is, in a sentence that names who wrote it', () => {
    for (const aside of ASIDES) {
      const line = asideLine(aside, E)
      // A line with nothing to open (a count alone) is a plain line: its label is all it says.
      if (!line.items) { expect(line.about, line.label).toBeUndefined(); continue }
      expect(line.about, line.label).toMatch(aside.who === 'walnut' ? /Walnut/ : /Claude Code/)
      expect(line.about!.length, line.label).toBeGreaterThan(30)
    }
    expect(sentBackAbout(E, 'language')).toMatch(/Claude Code wrote this reply\. Walnut sent it back/)
  })

  it('no source of a session chat writes "Engine:" as a line\'s writer', () => {
    const dir = path.join(ROOT, 'web/src/components/sessions')
    const hits = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      return /['"`]Engine: /.test(src) ? [f] : []
    })
    expect(hits).toEqual([])
  })

  it('every fold of hidden parts has a label that names its writer', () => {
    // A fold is drawn by HiddenPartFold; its label is a line's own (which the tests above hold) or starts with Walnut.
    const NAMED = [/^\{line\.label\}$/, /^\{`\$\{WALNUT_NAME\}: /, /^\{`Walnut /]
    const found: string[] = []
    let folds = 0
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!/\.tsx$/.test(entry.name)) continue
        const src = fs.readFileSync(full, 'utf8')
        folds += src.match(/<HiddenPartFold\b/g)?.length ?? 0
        // The label wherever it stands among the fold's props.
        for (const m of src.matchAll(/<HiddenPartFold\b[^<]{0,400}?\blabel=(\{`[^`]*`\}|\{[^}]*\}|"[^"]*")/g)) {
          found.push(m[1]!)
          expect(NAMED.some((re) => re.test(m[1]!)), `${path.relative(ROOT, full)}: label=${m[1]}`).toBe(true)
        }
      }
    }
    walk(path.join(ROOT, 'web/src'))
    // The three there are today: a row's lines, the reply sent back, the hints sent with a message. Each one's label was read.
    expect(folds).toBeGreaterThanOrEqual(3)
    expect(found.length).toBe(folds)
  })
})

describe('every kind of bookkeeping line has a sentence', () => {
  it('each transcript line type the parser knows has words of its own', () => {
    // user and assistant lines are the conversation's rows, never a bookkeeping line.
    for (const type of KNOWN_TRANSCRIPT_LINE_TYPES) {
      if (type === 'user' || type === 'assistant') continue
      const words = stateLineWords(type, E)
      expect(words, type).not.toMatch(NO_WORDS_YET)
      expect(words, type).not.toMatch(/\{engine\}|\bthe engine\b/i)
      expect(words.length, type).toBeGreaterThan(20)
    }
  })

  it('each kind of aside the parser makes has a sentence of its own', () => {
    // noteAside('engine', 'rewound', ...), noteDropped('walnut', 'digest-request', ...), historyAside('engine', 'lines', ''),
    // and the counted one written as an object ({ who: 'engine', kind: 'more', ... }).
    const made = [
      ...[...PARSER.matchAll(/\b(?:noteAside|noteDropped|historyAside)\('(engine|walnut)', '([\w:-]+)'/g)].map((m) => ({ who: m[1] as 'engine' | 'walnut', kind: m[2]! })),
      ...[...PARSER.matchAll(/who: '(engine|walnut)', kind: '([\w:-]+)'/g)].map((m) => ({ who: m[1] as 'engine' | 'walnut', kind: m[2]! })),
    ]
    const kinds = [...new Set(made.map((k) => `${k.who} ${k.kind}`))].sort()
    expect(kinds).toEqual(['engine cli-line', 'engine lines', 'engine more', 'engine rewound', 'walnut cache-warm-up', 'walnut cache-warm-up-reply', 'walnut digest-request', 'walnut note'])
    for (const { who, kind } of made) {
      // A count alone opens to nothing: its label is all it says. A line of the engine's in the conversation is worded by its tag (below).
      if (kind === 'more' || kind === 'cli-line') continue
      expect(GENERIC_ABOUT.has(asideAbout(who, kind, E)), `${who} ${kind}`).toBe(false)
    }
  })

  it('each tag of the engine\'s that the parser hides from the chat has a sentence of its own', () => {
    // transformInjectedUserText: a user line that opens with one of these is the engine's own, not a message.
    const body = PARSER.slice(PARSER.indexOf('export function transformInjectedUserText'))
    const tags = [...new Set([...body.slice(0, body.indexOf('\n}\n')).matchAll(/startsWith\('<([\w-]+)>'\)/g)].map((m) => m[1]!))]
    expect(tags).toEqual(expect.arrayContaining(['task-notification', 'local-command-stdout', 'bash-stdout']))
    const generic = cliLineWords('tag-of-a-later-version', E).about
    for (const tag of tags) expect(cliLineWords(tag, E).about, tag).not.toBe(generic)
  })

  it('the system lines and attachments read in real transcripts have sentences of their own', () => {
    // 150 session files, 2026-12-09: the subtypes that reach a chat as a hidden line, and the attachment types.
    for (const sub of ['stop_hook_summary', 'turn_duration', 'local_command', 'away_summary', 'model_refusal_no_fallback']) {
      expect(GENERIC_ABOUT.has(asideAbout('engine', `system:${sub}`, E)), sub).toBe(false)
    }
    for (const type of ['output_style', 'total_tokens_reminder', 'silent_turn_reminder', 'environment', 'queued_command', 'hook_success', 'file', 'deferred_tools_record',
      'skill_listing', 'prompt_snapshot', 'date', 'deferred_tools_delta', 'instructions', 'hook_additional_context', 'mcp_instructions_delta', 'edited_text_file',
      'agent_listing_delta', 'model', 'language', 'session_context', 'hook_blocking_error', 'output_style_instructions', 'compact_file_reference', 'invoked_skills',
      'auto_mode', 'task_status', 'command_permissions', 'batching_reminder_sent', 'nested_memory', 'hook_cancelled', 'plan_file_reference', 'task_reminder',
      'read_truncation_notice', 'date_change', 'hook_non_blocking_error', 'plan_mode_exit', 'auto_mode_exit', 'plan_mode']) {
      expect(stateLineWords(`attachment:${type}`, E), type).not.toMatch(NO_WORDS_YET)
    }
  })

  it('the lines of the user\'s screenshot each say what they are', () => {
    expect(stateLineWords('queue-operation:remove', E)).toBe('Claude Code took a waiting message out of its queue: handed to the model in the middle of a turn, or dropped. The message is in "content" when it has text. This line is only the record of it.')
    expect(stateLineWords('queue-operation:dequeue', E)).toMatch(/^Claude Code took the next waiting message/)
    expect(stateLineWords('last-prompt', E)).toMatch(/^Claude Code's bookmark/)
    expect(stateLineWords('mode', E)).toMatch(/^Which mode Claude Code is working in/)
    // Not documented by its writer: said so, not guessed.
    expect(stateLineWords('atis-latch', E)).toMatch(/internal marker Claude Code writes for itself.*not documented/)
  })

  it('an attachment says what was attached; one of a later version still says whose it is', () => {
    expect(stateLineWords('attachment:output_style', E)).toBe('Something Claude Code attached for the model here: the reply style in effect, repeated to the model each turn.')
    expect(stateLineWords('attachment:kind_of_a_later_version', E)).toBe('Something Claude Code attached here. Walnut has no description of this kind yet.')
    // One the engine keeps for itself never says it was attached for the model (hidden-line-reach.ts).
    expect(stateLineWords('attachment:prompt_snapshot', E)).toBe('Something Claude Code noted here for itself, not for the model: a copy of the system prompt.')
    expect(stateLineWords('attachment:hook_success', E, '{"attachment":{"type":"hook_success","hookEvent":"PostToolUse"}}')).toMatch(/^Something Claude Code noted here for itself, not for the model: a hook that ran and passed/)
    expect(stateLineWords('attachment:hook_success', E, '{"attachment":{"type":"hook_success","hookEvent":"SessionStart","content":"ok"}}')).toMatch(/^Something Claude Code attached for the model here: a hook that ran and passed/)
  })

  it('a line of a later version still names its writer, and a queue change of a later version reads as one', () => {
    expect(stateLineWords('type-of-a-later-version', E)).toBe('A line Claude Code wrote into its own session file. Walnut has no description of this kind yet.')
    expect(stateLineWords('queue-operation:later', E)).toMatch(/^A change to Claude Code's queue/)
  })

  it('a line Walnut\'s session runner wrote among them says so, and the fold above it does not say otherwise', () => {
    // Its own notes in its copy of the session's output (src/providers: walnut_process, walnut_fold_carry), read where the engine's file is missing.
    expect(stateLineWords('system', E, '{"subtype":"walnut_process","walnutPid":4242}')).toMatch(/^Written by Walnut's session runner, not by Claude Code/)
    expect(stateLineWords('system', E, '{"subtype":"walnut_fold_carry","cron_ids":[]}')).toMatch(/^Written by Walnut's session runner/)
    expect(stateLineWords('system', E, '{"subtype":"init"}')).toBe('A system line Claude Code wrote for itself.')
    const fold = asideLine({ who: 'engine', kind: 'lines', text: 'system, mode', count: 2, lines: [{ name: 'system', text: '{"subtype":"walnut_process","walnutPid":4242}' }, { name: 'mode', text: '{"mode":"normal"}' }] }, E)
    expect(fold.about).toMatch(/except the ones that say Walnut's session runner wrote them/)
    expect(fold.about).not.toMatch(/not by Walnut/)
    // The runner's retry note is a system line with an id: it reaches the chat as a line of its own, named Walnut's.
    const retry = asideLine({ who: 'engine', kind: 'system:turn_retry', text: '{"subtype":"turn_retry","content":""}' }, E)
    expect(retry.label).toBe('Walnut: turn retry')
    expect(retry.about).toMatch(/^Written by Walnut's session runner, not by Claude Code/)
  })

  it('an engine\'s name goes into a sentence as text', () => {
    expect(stateLineWords('mode', 'Pay$&Go')).toBe('Which mode Pay$&Go is working in, noted again each turn (for example normal).')
  })

  it('a line named as a built-in of the language is a line like any other', () => {
    expect(stateLineWords('constructor', E)).toMatch(NO_WORDS_YET)
    expect(cliLineWords('toString', E).name).toBe('<toString> line')
    expect(asideAbout('walnut', 'constructor', E)).toMatch(/^Walnut wrote this line/)
  })

  it('a line the engine wrote into the conversation says no one typed it', () => {
    expect(cliLineWords('task-notification', E)).toEqual({ name: 'background task notice', about: 'Claude Code wrote this to the model about one of its background tasks (it ended, or printed something). No one typed it.' })
    expect(cliLineWords('tag-of-a-later-version', E).about).toBe('Claude Code wrote this line into the conversation for the model. No one typed it.')
    expect(asideAbout('engine', 'system:stop_hook_summary', E)).toMatch(/^The Stop hooks Claude Code ran/)
  })
})
