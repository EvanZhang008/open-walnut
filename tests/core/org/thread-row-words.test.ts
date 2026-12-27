/**
 * His own words in a chat row: the ONE reading every match of a thread message against a chat row
 * takes (src/core/org/thread-answer-rows.ts hisWordsInRow, through rowMatches). 2026-12-04, a build
 * of the quoted hand-off: his question's row carried a Walnut notice AFTER his words (the queue hands
 * the CLI what waits as one line), the row no longer matched his message, and the answered check
 * dropped the question, so a plain-words answer never marked it answered.
 *
 *  1. every addition Walnut puts around a person's words, enumerated from the source (the hint
 *     registry's kinds, the envelope kinds, the notes that ride in front or after, the context
 *     blocks, the attachment headers, the composer's framing, the reference cards), one fixture row
 *     per kind, before and after his words, then several at once: the row is his message;
 *  2. the person fact wins: a row the record says is not a person's (another session's mail,
 *     Walnut's own line, the CLI's) is never his message, whatever words it holds; a person's row
 *     is read by its `personText`, so words inside an envelope beside his are not his;
 *  3. his own words that hold a paste of any of those additions match their own row (both sides
 *     are read alike), and never the row of a message that differs only in what it pasted;
 *  4. every match of a thread message against a chat row goes through the one function (callers
 *     enumerated from the source).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hisWordsInRow, resendsMessage, rowMatches, type AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { RIDER_NOTICE_OUTCOMES } from '../../../src/lib/history-walnut-riders.js'
import { attachmentHeaderBlock, videoClipBlocks } from '../../../src/lib/attachment-headers.js'
import { BACK_TO_MAIN_LINE, backToQuestionLine, backToThreadLine, fileAboutLine } from '../../../src/lib/composed-framing.js'
import { projectUserText, REFERENCE_CARDS_CLOSE, REFERENCE_CARDS_OPEN } from '../../../src/core/sessions/user-text-projection.js'
import { personTextOf, transcriptSentBy } from '../../../src/core/sessions/transcript-sent-by.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8')

const WORDS = 'Why does the old mill wheel squeak after the rain?'
const MESSAGE = { text: WORDS, via: 'chat' as const }
const AT = '2026-12-04T10:00:00.000Z'

/** The row as the transcript projection serves it: the text, and who put it in (`sentBy`, `personText`). */
function served(text: string): AnswerRow {
  const sentBy = transcriptSentBy({ role: 'user', text })
  const personText = sentBy === 'person' ? personTextOf(text) : undefined
  return { role: 'user', text, timestamp: AT, sentBy, ...(personText !== undefined ? { personText } : {}) }
}
/** The same row from a reader that names no sender (an older server, a row built from text alone). */
const bare = (text: string): AnswerRow => ({ role: 'user', text, timestamp: AT })

/** His row matches his message, read either way. */
function matches(text: string): void {
  expect(rowMatches(served(text), MESSAGE), `served: ${text}`).toBe(true)
  expect(rowMatches(bare(text), MESSAGE), `bare: ${text}`).toBe(true)
}

/** Each kind of addition, from the source: its name, and what it adds before and after his words. */
interface Addition { name: string; before?: string; after?: string }

function hintKinds(): string[] {
  const src = read('src/core/hints/hint-registry.ts')
  const body = src.slice(src.indexOf('const BUILT_IN: readonly HintSpec[] = ['), src.indexOf('const BUILT_IN_BY_KIND'))
  return [...body.matchAll(/^\s{4}kind: '([a-z][a-z0-9-]*)'/gm)].map((m) => m[1]!)
}
function envelopeKinds(): string[] {
  const src = read('src/core/peers/walnut-message-tag.ts')
  const union = /export type WalnutMessageKind = ([^;]+);/.exec(src)![1]!
  return [...union.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!)
}
/** Every context block name Walnut writes (`[Name]` ... `[/Name]`), read from its closing lines in src. */
function bannerNames(): string[] {
  const out = new Set<string>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (e.name.endsWith('.ts')) for (const m of read(rel).matchAll(/\[\/([A-Z][A-Za-z ]{1,40})\]/g)) out.add(m[1]!)
    }
  }
  walk('src')
  // The splitter's own documentation placeholders.
  for (const doc of ['Name', 'Banner']) out.delete(doc)
  return [...out].sort()
}
/** The composer's framing lines (lib/composed-framing.ts): every line maker it exports. */
const FRAMING: Record<string, string> = {
  BACK_TO_MAIN_LINE,
  backToQuestionLine: backToQuestionLine('The mill wheel'),
  backToThreadLine: backToThreadLine('Mill repairs'),
  fileAboutLine: `${fileAboutLine('/notes/mill.md:12')}\n> The wheel turns slowly.`,
}

function additions(): Addition[] {
  const out: Addition[] = []
  for (const kind of hintKinds()) {
    const block = renderHintBlock(kind, `Walnut text of the ${kind} hint.`)
    out.push({ name: `hint ${kind}`, before: `${block}\n\n`, after: `\n\n${block}` })
  }
  for (const kind of envelopeKinds()) {
    const env = buildWalnutMessage({ kind: kind as never, attrs: { from: 'Walnut', outcome: 'settled' }, body: `A ${kind} that rode with his words.` })
    out.push({ name: `envelope ${kind}`, before: `${env}\n\n`, after: `\n\n${env}` })
  }
  for (const outcome of RIDER_NOTICE_OUTCOMES) {
    const env = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome }, body: `The ${outcome} note.` })
    out.push({ name: `rider ${outcome}`, before: `${env}\n\n`, after: `\n\n${env}` })
  }
  out.push({ name: 'rider app-state', before: `${buildWalnutMessage({ kind: 'app-state' as never, attrs: { from: 'Walnut' }, body: 'The garden app is open.' })}\n\n` })
  for (const name of bannerNames()) out.push({ name: `context block ${name}`, before: `[${name}]\nWalnut put this block first.\n[/${name}]\n\n` })
  out.push({ name: 'attachment images', before: attachmentHeaderBlock('images', ['/tmp/mill/wheel.png']) })
  out.push({ name: 'attachment files', before: attachmentHeaderBlock('files', ['/tmp/mill/notes.txt']) })
  out.push({ name: 'attachment video', before: videoClipBlocks({ name: 'wheel.mov', durationMs: 42_000, stills: ['/tmp/mill/wheel-0.jpg'], narration: 'the wheel squeaks' }) })
  for (const [name, line] of Object.entries(FRAMING)) out.push({ name: `framing ${name}`, before: `${line}\n\n` })
  out.push({ name: 'reference cards', after: `\n\n${REFERENCE_CARDS_OPEN}\n<task-ref id="t-1" label="Mill"/>\n${REFERENCE_CARDS_CLOSE}` })
  return out
}

describe('every addition Walnut puts around his words is taken off by the one reading', () => {
  it('the kinds are read from the source', () => {
    expect(hintKinds().length).toBeGreaterThanOrEqual(10)
    expect(hintKinds()).toContain('user-away')
    expect(hintKinds()).toContain('threads')
    expect(envelopeKinds()).toEqual(expect.arrayContaining(['peer-note', 'reply', 'notification', 'trigger']))
    expect(bannerNames()).toEqual(expect.arrayContaining(['Conversation context', 'Task Context']))
    // Every line maker of the composer's framing has a fixture.
    const framing = read('src/lib/composed-framing.ts')
    const makers = [...framing.matchAll(/^export (?:function (\w+Line)\(|const (\w+_LINE) =)/gm)].map((m) => m[1] ?? m[2])
    expect(makers.sort()).toEqual(Object.keys(FRAMING).sort())
    // Every attachment header kind has a fixture.
    const att = read('src/lib/attachment-headers.ts')
    expect(/export type AttachmentKind = ([^\n]+)/.exec(att)![1]).toBe("'images' | 'files'")
    expect([...att.matchAll(/^export const (\w+_(?:LINE|PREFIX)) =/gm)].map((m) => m[1]).sort()).toEqual(['FILES_ATTACHED_LINE', 'IMAGES_ATTACHED_LINE', 'VIDEO_NARRATION_PREFIX', 'VIDEO_STILLS_PREFIX'])
  })

  for (const a of additions()) {
    it(a.name, () => {
      if (a.before) matches(`${a.before}${WORDS}`)
      if (a.after) matches(`${WORDS}${a.after}`)
      if (a.before && a.after) matches(`${a.before}${WORDS}${a.after}`)
    })
  }

  it('several at once, in the order the send and the queue put them', () => {
    const notice = (outcome: string) => buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome }, body: `The ${outcome} note.` })
    const composed = composeHinted(`[Conversation context]\nEarlier turns.\n[/Conversation context]\n\n${BACK_TO_MAIN_LINE}\n\n${WORDS}`, {
      before: [renderHintBlock('user-away', 'He is away.')],
      after: [renderHintBlock('threads', 'Filed in th-000000000001.'), renderHintBlock('team-guidance', 'Be brief.')],
    })
    matches(`${notice('status')}\n\n${notice('moved')}\n\n${composed}\n\n${notice('completed')}\n\n${buildWalnutMessage({ kind: 'reply', attrs: { from: 'Fence task' }, body: 'The posts are in.' })}`)
    // A picture's header under the notes, his words after it.
    matches(`${notice('status')}\n\n${attachmentHeaderBlock('images', ['/tmp/mill/wheel.png'])}${WORDS}\n\n${notice('error')}`)
  })

  it('a resend note hands his words again under its item line: read through the same function', () => {
    const item = composeHinted(WORDS, { before: [], after: [renderHintBlock('threads', 'Filed.')] })
    const note = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'resent' }, body: 'x' })
    expect(resendsMessage(bare(`Walnut resends what got no answer.\n\n--- Message 1 of 1, from the user, at ${AT} ---\n${item}\n\n${note}`), MESSAGE)).toBe(true)
  })
})

describe('his own words that hold a paste of Walnut text match their own row, never another\'s', () => {
  /** The row the transcript serves for `raw`: projected as history-parse projects every user row. */
  const row = (raw: string): AnswerRow => served(projectUserText(raw).text)
  const rowBare = (raw: string): AnswerRow => bare(projectUserText(raw).text)
  const notice = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status' }, body: 'The status note.' })
  const OTHER = 'The gate latch sticks too.'

  for (const a of additions()) {
    const paste = (a.before ?? a.after ?? '').trim()
    it(a.name, () => {
      for (const his of [`${WORDS}\n\n${paste}`, `Look at what came in:\n\n${paste}\n\n${WORDS}`]) {
        const m = { text: his, via: 'chat' as const }
        // His row: his words as he sent them, a Walnut note after them.
        const sent = `${his}\n\n${notice}`
        expect(rowMatches(row(sent), m), `served: ${his}`).toBe(true)
        expect(rowMatches(rowBare(sent), m), `bare: ${his}`).toBe(true)
        // Another message of his with the same paste: never this one's row.
        expect(rowMatches(row(`${his.replace(WORDS, OTHER).replace('Look at what came in:', 'See the gate:')}\n\n${notice}`), m)).toBe(false)
        // The same words with another paste, where the transcript keeps the paste: never this one's row.
        const otherPaste = paste.replace(/Walnut|rode|note|block|garden|wheel|Mill|mill/, 'Fence')
        if (otherPaste !== paste && projectUserText(sent).text.includes(paste)) {
          expect(rowMatches(row(`${his.replace(paste, otherPaste)}\n\n${notice}`), m), `other paste: ${his}`).toBe(false)
        }
      }
    })
  }

  it('his message that is only a paste matches nothing', () => {
    const env = buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Fence task' }, body: WORDS })
    expect(rowMatches(row(`${env}\n\n${notice}`), { text: env, via: 'chat' })).toBe(false)
  })
})

describe('the person fact wins', () => {
  it('another session\'s mail holding his very words is not his message', () => {
    const mail = buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Fence task' }, body: WORDS })
    expect(served(mail).sentBy).toBe('agent')
    expect(rowMatches(served(mail), MESSAGE)).toBe(false)
    expect(rowMatches(bare(mail), MESSAGE)).toBe(false)
    // Words of his beside it: his row, read by its own words only.
    const both = `${mail}\n\nThe gate latch sticks too.`
    expect(rowMatches(served(both), MESSAGE)).toBe(false)
    expect(rowMatches(served(both), { text: 'The gate latch sticks too.', via: 'chat' })).toBe(true)
  })

  it('a row the record says is not a person\'s is never his, whatever its text', () => {
    for (const sentBy of ['agent', 'cli']) expect(rowMatches({ role: 'user', text: WORDS, timestamp: AT, sentBy }, MESSAGE), sentBy).toBe(false)
  })

  it('a person\'s row is read by its personText: the record\'s reading of his own words', () => {
    expect(rowMatches({ role: 'user', text: `${WORDS}\n\nmore`, timestamp: AT, sentBy: 'person', personText: WORDS }, MESSAGE)).toBe(true)
    expect(rowMatches({ role: 'user', text: WORDS, timestamp: AT, sentBy: 'person', personText: 'Something else he typed.' }, MESSAGE)).toBe(false)
  })

  it('a letter answer is read from its letter fence, whoever the record says delivered it', () => {
    const letter = '[Letter reply] Your user answered a letter you sent them.\n---letter-answer-abc123---\nletter: lt-mill1\nsubject: The mill\nnote: Fix the wheel first.\n---letter-answer-abc123--- (end of letter answer)'
    expect(hisWordsInRow(served(letter), false)?.text).toBe('Fix the wheel first.')
  })
})

describe('every match of a thread message against a chat row goes through the one function', () => {
  /** `file fn` for each match of `re` in src (`root`: another tree, the web's), comments blanked. */
  function sites(re: RegExp, root = 'src'): string[] {
    const out = new Set<string>()
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) { walk(rel); continue }
        if (!/\.tsx?$/.test(e.name)) continue
        const src = read(rel).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')
        for (const m of src.matchAll(re)) {
          // The definition itself is no call.
          if (/function\s+$/.test(src.slice(Math.max(0, m.index! - 20), m.index))) continue
          const fns = [...src.slice(0, m.index).matchAll(/\n\s*(?:export )?(?:async )?function (\w+)[(<]/g)]
          out.add(`${rel} ${fns.length ? fns[fns.length - 1]![1] : '<top>'}`)
        }
      }
    }
    walk(root)
    return [...out].sort()
  }

  it('the one function reads the row; rowMatches and the resend read go through it', () => {
    expect(sites(/\bhisWordsInRow\(/g)).toEqual(['src/core/org/thread-elsewhere.ts inHisChat', 'src/core/org/thread-row-words.ts rowMatches'])
    const src = read('src/core/org/thread-answer-rows.ts')
    const resend = src.slice(src.indexOf('export function resendsMessage('), src.indexOf('function resentAfter('))
    expect(resend).toMatch(/rowMatches\(\{ role: 'user', text: [^}]*\}, m, \{ whole: true \}\)/)
    expect(resend).not.toMatch(/parseHinted|walnutAddedOf/)
  })

  /** Who compares a filed message of his with a chat row (rowMatches), and why. */
  const ROW_MATCHERS: Record<string, string> = {
    'src/core/org/thread-answer-rows.ts rowsOfMessages': 'the answers job and its turn-over count (answersFromRows, turnsOver): which row is his message',
    'src/core/org/thread-answer-rows.ts resendsMessage': 'a resend note\'s item, as a row of its own',
    'src/core/org/reply-thread-index.ts holds': 'a served row carries the thread of the message it is',
    'src/core/org/reply-queued.ts readsAs': 'a queued line no id links: the one unanswered message of his with its words (a queue row, never a chat row); the fence and whether the CLI took his message (queueFateOf) both read this placement',
  }
  it('rowMatches is called only by the listed readers', () => {
    expect(sites(/\browMatches\(/g)).toEqual(Object.keys(ROW_MATCHERS).sort())
  })

  // The web takes the same match (thread-row-words.ts is pure, aliased as @open-walnut/thread-row-words): no match of its own.
  it('in the web, only Show in chat matches his message to a chat row, through rowMatches', () => {
    expect(sites(/\browMatches\(/g, 'web/src')).toEqual(['web/src/components/org/thread-chat-jump.ts chatIndexOf'])
  })

  /** Who in the threads code reads a row's person fields or its text without context, and why. */
  const PERSON_READERS: Record<string, string> = {
    'src/core/org/thread-row-words.ts hisWordsInRow': 'the one reading of his words in a row',
    'src/core/org/thread-row-words.ts peeled': 'the peel both sides of the match take',
    'src/core/org/reflection/context.ts toTurns': 'the reflection\'s turns: his words for its judge, never matched to a thread message',
  }
  it('no other code of the threads reads a row\'s person fields or its text without context', () => {
    expect(sites(/\.(?:personText|textWithoutContext)\b/g).filter((s) => s.startsWith('src/core/org/'))).toEqual(Object.keys(PERSON_READERS).sort())
  })

  // A caller that compares a row's text with his message's text itself (a norm of its own, a
  // userWordsOf of the row, a plain ===) would bring back the bug this file guards. No grep for a
  // helper's name finds every way to write one, so the guard goes by what such a caller needs:
  // the rows. Every file of the threads code (src/core/org, the history index reply-thread-index.ts
  // with it) that gets transcript rows is listed, and in each, every function that reads a text
  // (`.text`, `.personText`, `.textWithoutContext`) is listed with how many lines read one and why
  // none of them compares a row with his message. A new file that gets rows, a new function that
  // reads a text, or one more line reading one in a listed function fails until it is read again.
  const ROW_SOURCE_RE = /\b(?:AnswerRow|ReplyRow|ProjectedTranscriptMessage|rowsSince|answersIn|buildSessionTranscript|transcriptSentBy|personTextOf)\b|['"][^'"]*\/(?:session-projection|history-parse|chat-history|user-text-projection|transcript-sent-by)\.js['"]/
  const FN_RE = /\n\s*(?:export )?(?:async )?function (\w+)[(<]|\n\s*(?:export )?const (\w+)\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:\([^)\n]*\)|\w+)\s*(?::[^=\n]+)?=>/g
  const code = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')
  function rowFiles(): string[] {
    const out: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (e.name.endsWith('.ts') && ROW_SOURCE_RE.test(code(rel))) out.push(rel)
      }
    }
    walk('src/core/org')
    return out.sort()
  }
  /** `file fn` -> how many of its lines read a text. */
  function textReads(file: string): Record<string, number> {
    const src = code(file)
    const starts = [...src.matchAll(FN_RE)].map((m) => ({ line: src.slice(0, m.index! + 1).split('\n').length, name: m[1] ?? m[2]! }))
    const out: Record<string, number> = {}
    src.split('\n').forEach((l, i) => {
      if (!/\.(?:text|personText|textWithoutContext)\b/.test(l)) return
      const fn = `${file} ${[...starts].reverse().find((s) => s.line <= i + 1)?.name ?? '<top>'}`
      out[fn] = (out[fn] ?? 0) + 1
    })
    return out
  }

  /** The files of the threads code that get transcript rows: the one matcher's file, and the four that read rows for something else. */
  const ROW_FILES: Record<string, string> = {
    'src/core/org/thread-elsewhere.ts': 'his chat rows, read by hisWordsInRow, for the words an agent quoted: never matched to a thread message',
    'src/core/org/ask-id-words.ts': 'gets no row: its list of readers names the page\'s answersIn (web decision-answer.ts), his answers to a card\'s questions',
    'src/core/org/thread-row-words.ts': 'the one place a row is matched to his message (rowMatches), pure, shared with the web',
    'src/core/org/thread-answer-rows.ts': 'the answers job over the rows, through that match (it re-exports it)',
    'src/core/org/thread-answers.ts': 'reads the rows (rowsSince) and hands them to answersFromRows',
    'src/core/org/thread-chat-answers.ts': 'one row of the agent\'s, by the time a list names, for the step chat_answers: never matched with his message by words',
    'src/core/org/thread-answer-reach.ts': 'how far back a read reached: the oldest row\'s time only, never a row\'s words',
    'src/core/org/thread-answer-row-cache.ts': 'keeps the rows a read paged back through for the next read: their times and places, never a row\'s words',
    'src/core/org/reply-thread-index.ts': 'the history index: a served row\'s thread, his rows through rowMatches',
    'src/core/org/reflection/context.ts': 'the reflection\'s turns, for its judge: never matched to a thread message',
    'src/core/org/turn-lines-durable.ts': 'a late turn\'s own reply rows from the transcript, by the turn rule: never matched to a thread message',
  }
  /** Every function of those files (but the matcher's) that reads a text: its lines that read one, and why none compares his row with his message. */
  const TEXT_READS: Record<string, [number, string]> = {
    'src/core/org/thread-elsewhere.ts hisWordsOn': [2, 'the words an agent quoted against his thread messages, and the one found; no row'],
    'src/core/org/thread-elsewhere.ts inHisChat': [3, 'the words an agent quoted against his words in a row, and the mark of those for when he sent them'],
    'src/core/org/thread-chat-answers.ts chatAnswerFor': [1, 'the agent\'s own words of that row, filed as they are; his message is named by id'],
    'src/core/org/thread-chat-answers.ts isIt': [2, 'the agent\'s words against a reply on the card, so one answer is stored once; never his message'],
    'src/core/org/thread-chat-answers.ts refuse': [1, 'chatAnswers: whether the item has words at all'],
    'src/core/org/thread-chat-answers.ts answeredBy': [2, 'the stored reply\'s length, for the count'],
    'src/core/org/thread-answers.ts letterAnswerOf': [2, 'the reply in a letter\'s own turns, not a chat row'],
    'src/core/org/thread-answers.ts letterAnswers': [2, 'his letter message against the letter\'s own turns (the inbox store), not a chat row'],
    'src/core/org/reply-thread-index.ts readIndex': [1, 'the head of an answer kept on a message'],
    'src/core/org/reply-thread-index.ts resolveReplyThreads': [1, 'the node\'s reply row against the answer kept from it, never his words'],
    'src/core/org/reflection/context.ts toTurns': [2, 'a row\'s words into a turn for the judge'],
    'src/core/org/reflection/context.ts repliesOf': [1, 'a reply kept, or left out when it has no word for him'],
    'src/core/org/reflection/context.ts shape': [2, 'turns clipped and counted'],
    'src/core/org/reflection/context.ts turnsAfter': [2, 'turns clipped, the reflection\'s own mail left out'],
    'src/core/org/reflection/context.ts clipped': [2, 'turns clipped'],
    'src/core/org/reflection/context.ts lastAssistantBefore': [1, 'a turn\'s text returned'],
    'src/core/org/reflection/context.ts renderTurns': [1, 'turns written out'],
    'src/core/org/reflection/context.ts threadTurns': [2, 'thread messages into turns'],
    'src/core/org/reflection/context.ts threadLater': [4, 'answers kept once each, answer against answer'],
    'src/core/org/reflection/context.ts splitCardAnswers': [1, 'a card answer split into its ask and his words'],
    'src/core/org/turn-lines-durable.ts textOf': [1, 'a reply row\'s words as the session wrote them, its lines in place'],
  }

  it('every file of the threads code that gets transcript rows is listed', () => {
    expect(rowFiles()).toEqual(Object.keys(ROW_FILES).sort())
  })

  it('in those files, every function that reads a text is listed, with its count: none but the matcher compares his row with his message', () => {
    const got: Record<string, number> = {}
    for (const f of rowFiles()) if (f !== 'src/core/org/thread-answer-rows.ts' && f !== 'src/core/org/thread-row-words.ts') Object.assign(got, textReads(f))
    expect(got).toEqual(Object.fromEntries(Object.entries(TEXT_READS).map(([k, [n]]) => [k, n])))
  })
})
