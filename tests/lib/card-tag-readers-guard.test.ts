/**
 * The class guard of the thread card line (src/lib/card-tag.ts; experiment threads_reply_tag): he
 * never sees `<walnut-card .../>` on any surface, with the switch on or off.
 *
 * The class: every reader of a reply's text that handles the tasks line (`<walnut-about>`) or the
 * agent-ack line (`<walnut-turn>`). Each of them must drop the card line too, or a reply that ends
 * with the three lines shows one of them. The members are read from the source, so a NEW reader
 * fails here until it drops the line:
 *   1. every exported reader of the shared text modules is classified: it drops the line itself
 *      (proved by running it), or it is a raw tasks-line reader;
 *   2. every call of a raw tasks-line reader, on the server and in the web client, passes text that
 *      a dropping reader took first, or reads only the ids;
 *   3. every place that takes the tasks line or the agent-ack line out of text with a pattern of
 *      its own (a notice's quote, the Brief) takes the card line out too;
 *   4. the phone's twins (Swift cannot run here): every call of its raw tasks-line reader does the
 *      same as part 2, its own strip runs the card strip before and after the report, and the
 *      shared cases file both sides run holds card cases;
 *   5. every subscriber that reads the turn's last words straight off the turn-end event
 *      (`session:result`) takes the line off before a model, a card, a push or he gets them, or is
 *      listed with why its text needs none;
 *   6. a tag may run over several lines (2026-12-01: one that did was read as no card line and
 *      dropped unsaid): every reader goes through the one span rule (card-tag.ts cardSpans). No file
 *      outside card-tag.ts tests text against a card pattern of its own unless it is listed with its
 *      proof on tags over lines, and every call of the reader is listed with what it is given, never
 *      one line of a split text;
 *   7. the opening line (`<walnut-card open="th-..."/>`, threads_card_stream) is one more card tag:
 *      every reply above holds opening lines too, so every reader of parts 1 to 5 is proved to drop
 *      it, and which words belong to which thread is decided by one function (card-pairs.ts cardPairs),
 *      called by the reader and the live card only; a new caller fails here;
 *   8. an opening written inline (2026-12-05 14:37Z, the first real turn: the tag, then its first
 *      sentence on the same line; or mid-sentence) is an opening too: the replies above hold those
 *      shapes, so every reader of parts 1 to 5 is proved to drop them, and every file that reads card
 *      lines line by line moves them to lines of their own first (card-open-inline.ts), or is listed
 *      with why it needs not.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CARD_SHOW_READ, cardOpenLine, cardTagLine, hasCardLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { CARD_STREAM_READ, cardStreamParts } from '../../src/lib/card-stream.js'
import { readCardTurn, textOutside } from '../../src/lib/card-turn.js'
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import { hiddenLinesOf } from '../../src/lib/reply-parts.js'
import { NO_ACTION_TAG, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { hasWordsBeyondControl, withoutWalnutControl } from '../../src/lib/walnut-control-text.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { shownAcpMessages } from '../../src/providers/acp-journal-projector.js'
import { sitesIn } from '../helpers/source-sites.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const walk = (dir: string, ext: RegExp): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const p = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : walk(p, ext)
  return ext.test(e.name) && !/\.test\.|\.spec\./.test(e.name) ? [p] : []
})
/** Code lines only: a comment explains, it reads nothing. */
const codeLines = (file: string) => read(file).split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => !/^\s*(?:\/\/|\*|\/\*)/.test(l))

const FENCE = 'th-0a1b2c3d4e5f'
const WORDS = 'Done: the fence is up.'
const ABOUT = '<walnut-about tasks="abc-123"/>'
const j = (...l: string[]) => l.join('\n')
/** A reply as a lead ends it: its words, then the three lines, in the orders a session writes them. */
const REPLIES = [
  [WORDS, '', cardTagLine(FENCE)],
  [WORDS, '', cardTagLine(FENCE), ABOUT],
  [WORDS, '', ABOUT, cardTagLine(FENCE)],
  [WORDS, '', cardTagLine(FENCE), cardTagLine('th-1b2c3d4e5f60', 'working'), ABOUT, NO_ACTION_TAG],
  [WORDS, '', NO_ACTION_TAG, cardTagLine(FENCE)],
  [WORDS, '', `<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" options="Larch; Oak" kind="spending" why="twice the budget"/>`],
  // One that cannot be read is still no words of the session's.
  [WORDS, '', `<walnut-card thread="${FENCE}" state="finished">`],
  // Over several lines: a summary holding a draft, attributes on lines of their own (part 6).
  [WORDS, '', `<walnut-card thread="${FENCE}" state="needs" ask="Send the note?" summary="Posts are in.\nSuggested note:\nHello neighbour,\nThe gate is done." options="Send; Not yet" kind="outward" why="it goes to a neighbour"/>`, ABOUT],
  [WORDS, '', `<walnut-card\n  thread="${FENCE}"\n  state="answered"\n/>`, NO_ACTION_TAG],
  // Part 7: opening lines, a pair, two pairs, one that never closes, one over lines, one naming no id.
  [cardOpenLine(FENCE), WORDS, cardTagLine(FENCE)],
  ['Quick update.', '', cardOpenLine(FENCE), WORDS, '', cardTagLine(FENCE), cardOpenLine('th-1b2c3d4e5f60'), 'Seeds: Friday.', cardTagLine('th-1b2c3d4e5f60', 'working'), ABOUT],
  [cardOpenLine(FENCE), WORDS],
  ['<walnut-card', `  open="${FENCE}"`, '/>', WORDS, cardTagLine(FENCE), NO_ACTION_TAG],
  // Part 8: openings written inline: the real shape (no space), Latin words after a space, mid-line, two on one line.
  [`${cardOpenLine(FENCE)}${WORDS}`, cardTagLine(FENCE)],
  ['Quick update.', `${cardOpenLine(FENCE)} ${WORDS}`, cardTagLine(FENCE), ABOUT],
  [`Quick update. ${cardOpenLine(FENCE)} ${WORDS}`, cardTagLine(FENCE), NO_ACTION_TAG],
  [`${cardOpenLine(FENCE)} ${WORDS} ${cardOpenLine('th-1b2c3d4e5f60')} Seeds: Friday.`, cardTagLine(FENCE), cardTagLine('th-1b2c3d4e5f60', 'working')],
  ['<walnut-card open="none"/>', WORDS, cardTagLine(FENCE)],
].map((l) => l.join('\n'))

const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }
const viaHistory = (t: string) => {
  const jsonl = [
    { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-11-25T01:00:00.000Z', ...base, message: { role: 'user', content: 'hi' } },
    { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-11-25T01:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: t }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n'
  return parseSessionMessages(jsonl).filter((m) => m.role === 'assistant').map((m) => m.text).join('\n')
}

/** The exported readers that give text back for a screen or a person: each drops the card line. */
const DROPS: Record<string, (t: string) => string> = {
  'card-tag.ts stripCardTags': (t) => stripCardTags(t),
  'card-tag.ts readCardTags': (t) => readCardTags(t).text,
  'internal-lines.ts stripInternalLines': (t) => stripInternalLines(t),
  'internal-lines.ts splitInternalLines': (t) => splitInternalLines(t).text,
  'turn-end-marker.ts stripTurnMarker': (t) => stripTurnMarker(t),
  'turn-end-marker.ts readTurnMarker': (t) => readTurnMarker(t).text,
  'walnut-control-text.ts withoutWalnutControl': (t) => withoutWalnutControl(t),
}
/** The raw tasks-line readers: they take only that line off, so what they are given matters (part 2). */
const RAW = ['message-about.ts readAboutTag', 'message-about.ts stripAboutTag']
/** Exported functions of those modules that read no reply text for a screen, and why. */
const NOT_A_READER: Record<string, string> = {
  'card-tag.ts cardTagLine': 'writes the line',
  'card-tag.ts cardOpenLine': 'writes the opening line',
  'card-merge-line.ts mergeLine': 'reads one merge tag\'s attributes (card-tag.ts parseCardLine): no text for a screen',
  'card-merge-line.ts sameLine': 'compares two lines read',
  'card-merge-line.ts addTailLines': 'adds a tag\'s lines read to the reader\'s list',
  'card-merge-line.ts setParts': 'gives the lines read the parts readCardTags cut',
  'card-merge-line.ts sharedRuns': 'says by the lines read whose words above two cards\' lines are: no text for a screen',
  'card-merge-line.ts onePerThread': 'says which lines read are kept',
  'card-merge-line.ts slotsAmong': 'says which slots a line read takes among its lines (the one slot rule): no text for a screen',
  'card-merge-line.ts namedTwice': 'says why a thread two lines name was not read',
  'card-merge-line.ts plainLineRead': 'says which of a thread\'s plain lines read is kept, by whether its part (already cut, no tag in it) has words: no text for a screen',
  'card-said-places.ts saidPlaces': 'reads one tag\'s continues and replaces',
  'card-said-places.ts requestPlaces': 'reads one tag\'s same, follows and asks',
  'card-said-places.ts asksLine': 'makes one tag\'s title or asks one line',
  'card-said-places.ts aboutText': 'makes one tag\'s about one line',
  'card-said-places.ts startsRequest': 'reads the request of a thread_create call, title and about: no tag, no text for a screen',
  'card-said-places.ts requestTitled': 'reads one tag\'s request, title and about',
  'card-said-places.ts requestNumbers': 'reads his request numbers ("#22") of one attribute or call field: numbers, no text for a screen',
  'card-tag.ts partRanges': 'says which line numbers each tag\'s own words hold (the rule partsOf reads): no text for a screen',
  'card-stream.ts cardStreamParts': 'gives each thread\'s words for the live card, through readCardTurn (part 7): no tag in them',
  'card-stream.ts endLines': 'says which threads the turn\'s first line answers or ends, through the same read as cardStreamParts: no text for a screen',
  'card-pairs.ts openingOf': 'judges one whole tag',
  'card-pairs.ts withoutEmptyOpenings': 'says which spans the readers of whose words are whose go by: no text for a screen',
  'card-pairs.ts withHad': 'remembers thread ids for the turn\'s next message: no text for a screen',
  'card-pairs.ts cardPairs': 'says which words each thread holds, across a turn\'s messages (part 7)',
  'card-turn.ts readCardTurn': 'reads each message of a turn through readCardTags: cards and parts, no text for a screen',
  'card-turn.ts turnOpensCards': 'answers yes or no',
  'card-turn.ts turnReplyTexts': 'picks which whole messages are read',
  'card-turn.ts turnPairsRow': 'counts the turn\'s openings for the log row, ids and counts only',
  'card-turn-join.ts joinTurnWords': 'joins one thread\'s parts of a turn (lines already read, no tag in a part)',
  'card-turn-join.ts joinLeftOpen': 'joins words already read (no tag in them) with the ones left open before them',
  'card-turn-join.ts startsWithWords': 'gives a yes or no',
  'card-turn-join.ts rewrites': 'gives a yes or no',
  'card-turn-join.ts unitKey': 'normalises one sentence of words already read (a part, no tag in it)',
  'card-turn-join.ts unitsOf': 'cuts words already read (a part, no tag in it) into sentences',
  'card-turn-join.ts unitsRepeated': 'gives counts',
  'card-turn.ts turnJoinsRow': 'gives counts of lines already read',
  'card-turn.ts turnPiecesOf': 'picks the parts of lines already read',
  'card-turn.ts turnWordsOf': 'joins the parts of lines already read (joinTurnWords)',
  'card-turn.ts textAfterLastLine': 'gives the words after a message\'s last card line (cardSpans), never a screen: no line in it',
  'card-turn.ts readNamesThread': 'answers yes or no',
  'card-tag.ts hasCardLine': 'answers yes or no',
  'card-tag.ts cardLinesOf': 'says which lines are card lines, shows none',
  'card-tag.ts reactsIn': 'answers the emoji its lines put on his messages, no text for a screen',
  'card-tag.ts cardSpans': 'says which lines each card tag holds, shows none',
  'card-tag.ts cardsLeftOpen': 'says which cards a turn left open, by id, shows none',
  'card-tag.ts startsAsCardLine': 'answers yes or no',
  'card-open-inline.ts openingsAlone': 'puts each opening written inline on a line of its own, for the readers that read it (part 8)',
  'card-open-inline.ts openingsIn': 'says where one line\'s openings stand, for a reader that keeps each line\'s place (the Brief)',
  'card-open-inline.ts openingStartsAt': 'says where an opening still being written starts, for the streaming strip',
  'card-open-inline.ts withoutOpeningTags': 'takes opening tags off text a thread stored (core/org/thread-open-tags.ts), never a reply',
  'internal-lines.ts codeLinesOf': 'says which lines are code, shows none',
  'internal-lines.ts hasAnswerMark': 'says whether a reply is marked as an answer, shows none',
  'reply-parts.ts hiddenLinesOf': 'gives the lines a strip took out, for the developer\'s fold: the card line belongs there',
  'reply-parts.ts replyPartsOf': 'cuts a reply where a strip took lines out, for a chat that draws them in place (experiment chat_hidden_parts): the card line is one of those runs',
  'turn-end-marker.ts turnStartsOf': 'reads rows through readTurnMarker',
  'turn-end-marker.ts shownTurnStartsOf': 'reads rows through readTurnMarker (turnStartsOf)',
  'turn-end-marker.ts endsInWords': 'answers yes or no, through readTurnMarker',
  'turn-end-marker.ts noActionRows': 'reads rows through readTurnMarker',
  'turn-end-marker.ts lastWordRow': 'reads row roles and kinds, never their words',
  'turn-end-marker.ts spanEndsInAnswer': 'reads row roles and tool calls, never their words',
  'walnut-control-text.ts hasWordsBeyondControl': 'answers yes or no, through withoutWalnutControl',
  'message-about.ts aboutIds': 'reads a list of ids',
  'message-about.ts outsideFence': 'marks code fences',
  'message-about.ts aboutHeldAt': 'says where a tasks line still being written starts, shows none (stripAboutTag is the reader)',
  'message-about.ts aboutStart': 'says which line a tasks line ending on a line starts at, shows none',
  'message-about.ts envelopeFromTask': 'reads an envelope of a user row',
  'message-about.ts sentToTasks': 'reads a tool call',
  'message-about.ts messageAbout': 'reads rows the history parse already stripped (part 2 covers its caller)',
}
const MODULES = ['src/lib/card-tag.ts', 'src/lib/card-merge-line.ts', 'src/lib/card-said-places.ts', 'src/lib/card-pairs.ts', 'src/lib/card-open-inline.ts', 'src/lib/card-stream.ts', 'src/lib/card-turn.ts', 'src/lib/card-turn-join.ts', 'src/lib/internal-lines.ts', 'src/lib/reply-parts.ts', 'src/lib/turn-end-marker.ts', 'src/lib/walnut-control-text.ts', 'src/core/org/message-about.ts']

describe('1. every reader of the shared text modules drops the card line, or is a raw tasks-line reader', () => {
  it('every exported function of those modules is classified', () => {
    const exported = MODULES.flatMap((f) => [...read(f).matchAll(/^export (?:async )?function ([A-Za-z0-9_]+)/gm)].map((m) => `${path.basename(f)} ${m[1]}`))
    expect(exported.length).toBeGreaterThan(15)
    expect(exported.sort()).toEqual([...Object.keys(DROPS), ...RAW, ...Object.keys(NOT_A_READER)].sort())
  })

  for (const [name, show] of Object.entries(DROPS)) {
    it.each(REPLIES.map((r, i) => [i, r] as const))(`${name} drops it: reply %i`, (_i, reply) => {
      const out = show(reply)
      expect(out).not.toContain('walnut-card')
      expect(out).toContain(WORDS)
    })
  }

  it('the stored history and an ACP engine\'s rows drop it, and a message that is only card lines is no row', () => {
    for (const reply of REPLIES) {
      expect(viaHistory(reply)).not.toContain('walnut-card')
      expect(shownAcpMessages([{ role: 'assistant', text: reply, timestamp: '2026-11-25T01:00:01.000Z' }])[0].text).not.toContain('walnut-card')
    }
    expect(viaHistory(cardTagLine(FENCE))).toBe('')
    expect(hasCardLine(cardTagLine(FENCE))).toBe(true)
  })

  it('while a reply streams, no step of a card line shows', () => {
    const reply = REPLIES[3]
    for (let n = 1; n <= reply.length; n++) {
      const shown = stripTurnMarker(reply.slice(0, n), true)
      expect(shown, `after ${n} characters`).not.toMatch(/<walnut-c/)
    }
  })

  it('the developer\'s fold still holds the line, and words read for a person never do', () => {
    const reply = REPLIES[0]
    expect(splitInternalLines(reply).hidden).toContain(cardTagLine(FENCE))
    expect(hiddenLinesOf(reply, stripTurnMarker(reply))).toContain(cardTagLine(FENCE))
    expect(hasWordsBeyondControl(cardTagLine(FENCE))).toBe(false)
    expect(hasWordsBeyondControl(reply)).toBe(true)
  })
})

/** What a call of a raw tasks-line reader may pass: text a dropping reader took first. */
const TAKES_IT_FIRST = /\b(?:stripCardTags|stripInternalLines|splitInternalLines|withoutWalnutControl|hasWordsBeyondControl)\(/

describe('2. every call of a raw tasks-line reader is given text with the card line already off', () => {
  /** Calls that read rows the server's history parse already took the line off: file, the call as written, why. */
  const ALREADY_OFF: Array<[string, string, string]> = [
    ['src/core/history-parse.ts', 'const tag = readAboutTag(row.text);', 'row.text is splitInternalLines\' text (the same pass, above)'],
    // The two parsers that give a row the history parse's text from another file (2026-12-12).
    ['src/core/sessions/reply-as-read.ts', 'const tag = readAboutTag(reply.text)', 'reply is splitInternalLines\' answer (the line above): the tail of a stream file'],
    ['src/lib/card-merge-line.ts', 'const hasWords = (part: string | undefined): boolean => !!part && !!stripAboutTag(part).trim();', 'a part readCardTags cut, no tag in it: only whether words are left'],
    ['src/providers/acp-journal-projector.ts', 'const tag = readAboutTag(reply.text)', 'reply is splitInternalLines\' answer (the line above): an ACP engine\'s rows'],
    ['src/core/org/thread-chat-answers.ts', 'return { message, at: then[0]!.timestamp, text: stripAboutTag(then[0]!.text).trim(), ...(await transcriptSource(m!.sid)) };', 'a chat row the transcript read has the card lines out of already'],
    ['src/lib/card-lines-out.ts', 'return withoutHeldLines(hiddenLinesOf(stripAboutTag(raw, true), shown), raw);', 'the developer\'s fold of hidden lines, where the card lines belong (hidden-card-lines.tsx draws them): only the tasks line leaves it'],
  ]
  const calls = [...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)]
    .filter((f) => f !== 'src/core/org/message-about.ts')
    .flatMap((f) => codeLines(f).filter(([, l]) => /\b(?:readAboutTag|stripAboutTag)\(/.test(l)).map(([n, l]) => ({ file: f, n, line: l.trim() })))

  it('finds the calls', () => {
    expect(calls.length).toBeGreaterThanOrEqual(5)
    expect(new Set(calls.map((c) => c.file))).toContain('src/lib/turn-end-marker.ts')
  })

  it('each one takes the card line off first, reads only the ids, or is listed with why', () => {
    const offenders = calls.filter((c) => {
      if (TAKES_IT_FIRST.test(c.line)) return false
      // The ids alone: no text of the reply leaves the call.
      if (/\breadAboutTag\([^()]*\)\.ids\b/.test(c.line)) return false
      return !ALREADY_OFF.some(([file, line]) => file === c.file && line === c.line)
    })
    expect(offenders.map((c) => `${c.file}:${c.n}: ${c.line}`)).toEqual([])
  })

  it('every listed exception is still in the source, and its text does come stripped', () => {
    for (const [file, line] of ALREADY_OFF) expect(calls.some((c) => c.file === file && c.line === line), `${file}: ${line}`).toBe(true)
    // The history parse: the row's text is the split's, before any tasks line is read.
    const parse = read('src/core/history-parse.ts')
    const split = parse.indexOf('const reply = msg.role === \'assistant\' ? splitInternalLines(text) : null;')
    expect(split).toBeGreaterThan(0)
    expect(parse.indexOf('text: reply ? reply.text : text,')).toBeGreaterThan(split)
    expect(parse.indexOf('const tag = readAboutTag(row.text);')).toBeGreaterThan(split)
    // The tail of a stream file and an ACP engine's rows: `reply` is the split's answer, read before the tasks line.
    for (const [file, splitLine] of [
      ['src/core/sessions/reply-as-read.ts', 'const reply = splitInternalLines(written.trim())'],
      ['src/providers/acp-journal-projector.ts', 'const reply = splitInternalLines(m.text)'],
    ]) {
      const source = read(file)
      expect(source.indexOf(splitLine), file).toBeGreaterThan(0)
      expect(source.indexOf('const tag = readAboutTag(reply.text)'), file).toBeGreaterThan(source.indexOf(splitLine))
    }
  })
})

describe('3. a place with its own pattern for the tasks line or the agent-ack line drops the card line too', () => {
  /** A code line that looks for either line by a pattern: a regex, or a string test, naming it. */
  const BY_PATTERN = /(?:new RegExp\(|\.replace\(|\.includes\(|\.startsWith\(|\.match\(|\.test\(|=\s*\/|\(\s*\/)[^\n]*(?:walnut-about|walnut-turn|ABOUT_TAG_NAME|NO_ACTION_TAG)/
  /** Each such file outside the shared modules: what it does with the line, and its text out when it gives one. */
  const PLACES: Record<string, { how: string; shows?: (t: string) => Promise<string> }> = {
    'src/core/peers/envelope-kit.ts': {
      how: 'a notice quotes a session\'s last message, with patterns inlined (the kit references nothing outside)',
      shows: async (t) => (await import('../../src/core/peers/envelope-kit.js')).createEnvelopeKit().clipNoticeMessage(t)?.text ?? '',
    },
    'src/core/sessions/brief-structure.ts': {
      how: 'the Brief: a chat reply\'s line pasted into it is never the letter\'s',
      shows: async (t) => (await import('../../src/core/sessions/brief-structure.js')).structureBrief(t, 'mt-owner', []).text,
    },
    'src/core/history-parse.ts': { how: 'asks only whether to read the tasks line, off rows already split (part 2)' },
    'src/core/sessions/session-request-notify.ts': { how: 'tells an ack-only turn apart; the words it quotes go through the envelope kit\'s clip' },
    'src/lib/card-lines-out.ts': { how: 'asks only whether the reply as written may hold a tasks line to hold back from the developer\'s fold (withoutHeldLines)' },
  }
  const found = [...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)]
    .filter((f) => !MODULES.includes(f))
    .filter((f) => codeLines(f).some(([, l]) => BY_PATTERN.test(l)))

  it('every such place is known', () => {
    expect(found.sort()).toEqual(Object.keys(PLACES).sort())
  })

  for (const [file, place] of Object.entries(PLACES)) {
    if (!place.shows) continue
    it.each(REPLIES.map((r, i) => [i, r] as const))(`${file} drops it: reply %i`, async (_i, reply) => {
      const out = await place.shows!(reply)
      expect(out).not.toContain('walnut-card')
      expect(out).toContain(WORDS)
    })
  }

  it('the Brief keeps a card line shown in a code block (its own text there) and drops one on a line of its own', async () => {
    const { structureBrief } = await import('../../src/core/sessions/brief-structure.js')
    const line = cardTagLine(FENCE)
    const out = structureBrief(['A card line looks like this:', '```', line, '```', 'and a reply ends with it.', line].join('\n'), 'mt-owner', []).text
    expect(out).toContain(`\`\`\`\n${line}\n\`\`\``)
    expect(out.split(line)).toHaveLength(2)
  })

  it('a notice\'s quote keeps a card line that is not among the last lines: it is the session\'s words there', async () => {
    const { createEnvelopeKit } = await import('../../src/core/peers/envelope-kit.js')
    const quoted = `The line looks like this:\n${cardTagLine(FENCE)}\nand it goes last.`
    expect(createEnvelopeKit().clipNoticeMessage(quoted)?.text).toBe(quoted)
  })
})

describe('4. the phone\'s twins drop the card line the same way', () => {
  const swift = walk('ios-native/Walnut', /\.swift$/)
  const TAKES_IT_FIRST_SWIFT = /\b(?:InternalLines\.strip|CardTagLines\.strip|TimelineTurnMarker\.strip|TimelineTurnMarker\.stripLive)\(/
  /** The twins of the server's listed calls (ALREADY_OFF above), each with why it keeps the card lines. */
  const ALREADY_OFF_SWIFT: Array<[string, string, string]> = [
    ['ios-native/Walnut/Timeline/CardLinesOut.swift', 'withoutHeldLines(HiddenLines.of(raw: MessageAboutTag.strip(raw, streaming: true), shown: shown), raw: raw)', 'the twin of card-lines-out.ts liveHiddenLines: the developer\'s fold of hidden lines, where the card lines belong; only the tasks line leaves it'],
  ]

  it('every call of the raw tasks-line reader passes text the card strip took first', () => {
    const calls = swift.filter((f) => !f.endsWith('/MessageAboutTag.swift'))
      .flatMap((f) => read(f).split('\n').map((l, i) => ({ file: f, n: i + 1, line: l.trim() })).filter((c) => !c.line.startsWith('//') && /\bMessageAboutTag\.(?:read|strip)\(/.test(c.line)))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    const listed = (c: { file: string; line: string }) => ALREADY_OFF_SWIFT.some(([file, line]) => file === c.file && line === c.line)
    expect(calls.filter((c) => !TAKES_IT_FIRST_SWIFT.test(c.line) && !listed(c)).map((c) => `${c.file}:${c.n}: ${c.line}`)).toEqual([])
    // Each listed call is still there, word for word (a moved one is checked again).
    for (const [file, line] of ALREADY_OFF_SWIFT) expect(calls.some((c) => c.file === file && c.line === line), `${file}: ${line}`).toBe(true)
  })

  it('the phone\'s strip of Walnut\'s lines runs the card strip before and after the report, as the server\'s does', () => {
    const src = read('ios-native/Walnut/Timeline/InternalLines.swift')
    expect(src).toContain('CardTagLines.strip(stripReport(CardTagLines.strip(text, streaming: streaming), streaming: streaming), streaming: streaming)')
    expect(read('src/lib/internal-lines.ts')).toContain('return stripCardTags(stripReportLines(stripCardTags(text, streaming), streaming), streaming);')
    // The marker's reader takes the card lines off before it looks for the marker, on both sides.
    expect(read('ios-native/Walnut/Timeline/TimelineTurnShape.swift')).toContain('MessageAboutTag.read(CardTagLines.strip(text)).text')
    expect(read('src/lib/turn-end-marker.ts')).toContain('readAboutTag(stripCardTags(text ?? \'\')).text')
  })

  it('every way the phone shows a reply\'s text goes through that strip', () => {
    const marker = read('ios-native/Walnut/Timeline/TimelineTurnShape.swift')
    // With the switch of a retired experiment its caller still passes (listHidden, which changes nothing).
    expect(marker).toContain('let text = MessageAboutTag.strip(InternalLines.strip(text, listHidden: listHidden))')
    expect(marker).toContain('let text = MessageAboutTag.strip(InternalLines.strip(text, streaming: true, listHidden: listHidden), streaming: true)')
  })

  it('the phone\'s card pattern is the server\'s', () => {
    const phone = read('ios-native/Walnut/Timeline/CardTagLines.swift')
    const server = read('src/lib/card-tag.ts')
    // The server's `$` on one line is the phone's `\z`.
    expect(server).toContain('const CARD_LINE = /^ {0,3}<walnut-card(?![A-Za-z0-9_-])[^\\n\\r]*>\\s*$/u;')
    expect(phone).toContain('#"^ {0,3}<walnut-card(?![A-Za-z0-9_-])[^\\n\\r]*>\\s*\\z"#')
    expect(server).toContain('const CARD_START = /^<walnut-card(?![A-Za-z0-9_-])/u;')
    expect(phone).toContain('#"^<walnut-card(?![A-Za-z0-9_-])"#')
    expect(server).toContain('const OWN_START = \'<walnut-c\';')
    expect(phone).toContain('private static let ownStart = "<walnut-c"')
    // While it streams, a last line is held only where a card line may start (never one indented as code).
    expect(server).toContain('const CARD_LEAD = /^ {0,3}\\S/u;')
    expect(phone).toContain('private static let cardLead = InternalLines.js(#"^ {0,3}\\S"#)')
    expect(server).toContain('if (!CARD_LEAD.test(last)) return out;')
    expect(phone).toContain('guard InternalLines.test(cardLead, last) else { return out }')
  })

  it('one fence rule tells code from text for the tasks line and the card line, on both sides', () => {
    const phone = read('ios-native/Walnut/Timeline/CardTagLines.swift')
    expect(phone).not.toMatch(/func outsideFence\(/)
    expect(phone.match(/MessageAboutTag\.outsideFence\(/g)).toHaveLength(2)
    expect(read('ios-native/Walnut/Timeline/MessageAboutTag.swift')).toMatch(/\n    static func outsideFence\(/)
    expect(walk('ios-native/Walnut', /\.swift$/).filter((f) => /func outsideFence\(/.test(read(f)))).toEqual(['ios-native/Walnut/Timeline/MessageAboutTag.swift'])
    const server = read('src/lib/card-tag.ts')
    expect(server).toContain('import { outsideFence } from \'../core/org/message-about.js\';')
    expect(server).not.toMatch(/function outsideFence\(/)
  })

  it('the shared cases both sides run hold card cases, streaming ones too', () => {
    const cases = JSON.parse(read('tests/fixtures/internal-lines/cases.json')) as Array<{ label: string; text: string; streaming?: boolean; shown: string; mustShow?: boolean }>
    const card = cases.filter((c) => c.text.includes('<walnut-c'))
    expect(card.length).toBeGreaterThanOrEqual(20)
    expect(card.filter((c) => c.streaming).length).toBeGreaterThanOrEqual(5)
    expect(card.filter((c) => c.mustShow).length).toBeGreaterThanOrEqual(4)
    // A case that hides the line shows none of it; one that must show keeps it whole.
    for (const c of card) if (!c.mustShow && !c.label.includes('code block')) expect(c.shown, c.label).not.toContain('<walnut-c')
    expect(read('ios-native/WalnutTests/InternalLinesTests.swift')).toContain('cases.json')
  })
})

/**
 * Part 5. The turn-end event (`session:result`) carries the turn's last words as the engine gave
 * them, card lines included, and a subscriber reads them straight off it, past every reader of
 * parts 1 to 3 (2026-11-25, the review of this experiment: the title model was handed them whole).
 *
 * A reader is a code line, in a file that names the event, that reads `.result` off anything but a
 * tool row or an op's answer (NOT_THE_TURN), or takes `result` out of the event's typed data. The
 * engines' own files (src/providers, src/session-server) build the event from the engine's result
 * line and read hundreds of other results: there only a read through the typed accessor counts.
 * Each file is listed with how many such lines it has and what becomes of the text: it goes through
 * a reader that drops the line (the file must call it), or it is fine, with why. A new file, or a
 * new read in a listed one, fails until someone looks at where its text goes. Not seen: a read
 * handed on as the whole data object to another file.
 */
const TURN_END = /SESSION_RESULT|['"]session:result['"]/
const TYPED = /eventData<'session:result'>/
/** A tool row's result, an op's or a daemon's answer: never the turn's words. */
const NOT_THE_TURN = /\b(?:t|tb|tool|block|twin|hit|b|reply|resp)\??\.result\b/g
const ENGINE_FILE = /^src\/(?:providers|session-server)\//

function resultReads(file: string): number {
  if (!TURN_END.test(read(file))) return 0
  return codeLines(file).filter(([, l]) => {
    const typed = TYPED.test(l) && (/\.result\b/.test(l) || /\{[^}]*\bresult\b[^}]*\}\s*=/.test(l))
    if (ENGINE_FILE.test(file)) return typed
    // turnAnswer reads the event's result with the reply before it (core/sessions/turn-answer.ts).
    return typed || /\bturnAnswer(?:Parts)?\(/.test(l) || /\.result\b/.test(l.replace(NOT_THE_TURN, ''))
  }).length
}

const ERROR_TEXT = 'reads only an error turn\'s text, to tell what kind of error it is (retry, compact, wait for the endpoint) or to keep it as the error shown: never a reply, so it holds no card line'
const TURN_READERS: Record<string, { lines: number; drops?: string; fine?: string }> = {
  'src/core/push-notification.ts': { lines: 1, drops: 'stripInternalLines' },
  'src/core/session-auto-continue.ts': { lines: 3, fine: ERROR_TEXT },
  'src/core/session-channel/host-resend.ts': { lines: 1, fine: 'hands the turn end to the retriers, which read only an error turn\'s text to tell its kind; nothing shows it' },
  // Three reads: the turn's words handed to the card write, at a turn's end and at a follow-up end
  // while work is still held open (org/reply-card.ts turnEndedWith reads the lines and shows
  // nothing), and the last message a notice quotes, through noticeOfSaid. One more asks whether the last
  // message is an emoji alone (org/message-reactions.ts turnLeft: a yes or no, nothing shown).
  'src/core/session-hooks/builtins.ts': { lines: 5, drops: 'noticeOfSaid' },
  'src/core/session-hooks/derive/session.ts': {
    lines: 6,
    fine: 'builds the session hooks\' payloads (a tool result, an error, the turn\'s words, a follow-up settle\'s own result text), gives the turn\'s last message whole from it (withWholeLast: with its lines, as the window has them) and keys the words an end was read with (heardBefore: length and hash, nothing shown): a hook gets the words as the engine gave them, the tasks line and the turn marker too, and drops what it shows; the one in the repo that quotes them is builtins.ts above',
  },
  // Read only to tell whether the turn's words are the agent-ack line alone; nothing shows them.
  'src/core/sessions/ack-on-person.ts': { lines: 1, drops: 'stripInternalLines' },
  // Read only to tell whether a fire's turn ended on the agent-ack line alone (isAckOnly); nothing shows them.
  'src/core/routines/trigger-answers.ts': { lines: 2, fine: 'reads the turn\'s words only through isAckOnly (ack-on-person.ts, which drops Walnut\'s lines first) to tell whether a fire\'s turn ended on the ack line alone; nothing shows them' },
  'src/core/sessions/context-full-recovery.ts': { lines: 3, fine: ERROR_TEXT },
  'src/core/sessions/delivery-ledger.ts': { lines: 1, fine: ERROR_TEXT },
  'src/core/sessions/endpoint-wait.ts': { lines: 2, fine: ERROR_TEXT },
  'src/core/sessions/lane-turn.ts': { lines: 2, fine: 'a Personal AI lane\'s answer: a lane is a conversation, not a task, so it keeps no Threads and is never told the line' },
  'src/core/sessions/thread-takeaway.ts': { lines: 2, drops: 'stripInternalLines' },
  'src/core/sessions/thread-title.ts': { lines: 1, drops: 'stripInternalLines' },
  'src/core/subagents/on-host.ts': { lines: 3, fine: 'a light subagent\'s answer, handed back to the agent that ran it as written: a subagent is no task, keeps no Threads and is never told the line' },
  'src/core/triage/runs.ts': { lines: 2, fine: ERROR_TEXT },
  'src/providers/claude-code-session.ts': { lines: 1, fine: ERROR_TEXT },
  'src/web/routes/quick-main-follow.ts': { lines: 2, drops: 'stripInternalLines' },
  'src/web/server.ts': { lines: 2, drops: 'stripInternalLines' },
  'src/web/session-event-sse.ts': { lines: 1, fine: 'a tool result\'s preview (session:tool-result) in a file that also names the turn end' },
}

describe('5. a subscriber that reads the turn\'s last words off the turn-end event drops the card line', () => {
  const found = Object.fromEntries([...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)].map((f) => [f, resultReads(f)] as const).filter(([, n]) => n > 0))

  it('every file that reads them is listed, with as many reads as it has', () => {
    const listed = Object.fromEntries(Object.entries(TURN_READERS).map(([f, r]) => [f, r.lines]))
    expect(found, 'a read of `.result` in a file that hears the turn end: when it is the turn\'s last words and they reach a model, a card, a push or the user, take Walnut\'s lines off first (stripInternalLines); then list the file in TURN_READERS with how').toEqual(listed)
  })

  it('each one calls a reader that drops the line, or says why its text needs none', () => {
    const readers = /^(?:stripInternalLines|stripCardTags|readCardTags|splitInternalLines|noticeOfSaid)$/
    for (const [file, row] of Object.entries(TURN_READERS)) {
      expect(!!row.drops !== !!row.fine, file).toBe(true)
      if (!row.drops) { expect(row.fine!.length, file).toBeGreaterThan(40); continue }
      expect(row.drops, file).toMatch(readers)
      expect(read(file), `${file} no longer calls ${row.drops}`).toMatch(new RegExp(`\\b${row.drops}\\(`))
    }
    // noticeOfSaid is the notice's quote, cut by clipNoticeMessage, which part 3 holds to the card line.
    const notify = 'src/core/sessions/session-request-notify.ts'
    expect(read(notify)).toContain('export function noticeOfSaid(')
    expect(sitesIn(notify, read(notify), (line) => line.includes('clipNoticeMessage(')).map((x) => x.key)).toContain(`${notify}#noticeOfSaid`)
  })

  it('the text each dropping file hands on has no card line: the title model\'s answer, a push, the quick answer', () => {
    const lines = (file: string) => codeLines(file).map(([, l]) => l)
    // The read and the strip are one expression, or the strip is the next thing done to the value read.
    expect(lines('src/core/sessions/thread-title.ts').some((l) => l.includes('answer: stripInternalLines(turnAnswer(data))'))).toBe(true)
    expect(lines('src/core/sessions/thread-takeaway.ts').filter((l) => /\.result\b/.test(l)).every((l) => l.includes('stripInternalLines(turnAnswer(data))'))).toBe(true)
    expect(lines('src/core/push-notification.ts').filter((l) => /\.result\b/.test(l)).every((l) => l.includes('stripInternalLines(turnAnswer(data))'))).toBe(true)
    expect(lines('src/web/server.ts').some((l) => l.includes('stripInternalLines(rawResult)'))).toBe(true)
    expect(lines('src/web/routes/quick-main-follow.ts').some((l) => l.includes('stripInternalLines(text.trim() ? text : result)'))).toBe(true)
    expect(lines('src/core/session-hooks/builtins.ts').some((l) => l.includes('noticeOfSaid(turnAnswerParts('))).toBe(true)
    // Its other reads are the card write's own: the words go to the reader of the lines and nowhere else.
    const reads = lines('src/core/session-hooks/builtins.ts').filter((l) => /\bp\.result\b/.test(l) && !l.includes('m.turnLeft({ result: p.result, answerBefore: p.answerBefore }).only'))
    // The turn's end, a withheld end and a late end (org/turn-end-late.ts).
    expect(reads).toHaveLength(3)
    for (const r of reads) expect(r).toContain('turnEndedWith({ task: p.task, sessionId: p.sessionId, reply: p.result, ')
  })
})

/**
 * Part 6. A card tag may run over several lines, so a reader that tests one line at a time with a
 * pattern of its own reads such a tag as no card line, and drops it without a word (2026-12-01). The
 * members come from the source: every code line outside card-tag.ts that tests text for the tag by a
 * pattern or a string test, and every call of the card line's reader.
 */
describe('6. every reader of card lines goes through the one span rule: a tag may run over lines', () => {
  const files = [...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)].filter((f) => !['src/lib/card-tag.ts', 'src/lib/card-pairs.ts', 'src/lib/card-open-inline.ts'].includes(f))
  /**
   * A code line that looks for the card tag by a pattern of its own: a regex, an awk match, a string
   * test, naming the tag or any Walnut tag by its prefix alone ("<walnut-": a card tag is one of them).
   */
  const OWN_PATTERN = /(?:~\s*\/|\.test\(|\.replace\(|\.match\(|\.exec\(|\.includes\(|\.startsWith\(|\bindex\(|new RegExp\(|=\s*\/|\(\s*\/)[^\n]*<walnut-(?:card|["'`])/
  /** Each file with one, and why it still reads a tag over lines whole. */
  const PATTERNS: Record<string, { how: string; proof: string }> = {
    'src/lib/card-react.ts': { how: 'asks of one whole tag, handed to it by its span (card-tag.ts readCardTags), whether it holds only an emoji', proof: 'const tag = textOf(s)' },
    'src/lib/walnut-control-text.ts': { how: 'asks only whether the text names the tag; its lines go to cardLinesOf', proof: 'cardLinesOf(lines)' },
    'src/core/peers/envelope-kit.ts': { how: 'a notice\'s quote, inlined (the kit references nothing outside): a tag ends at the first ">" ending a line outside its values', proof: '|\\n)*>' },
    'src/core/sessions/reply-language-count.ts': { how: 'the server\'s twin of the hook\'s reply-language count: every line of a tag is left out by cardLinesOf before its prefix test is reached', proof: 'if (!outside[i] || card[i]) continue' },
    'src/providers/stop-unanswered-hook.ts': { how: 'the Stop hook\'s two awk programs on the session\'s host share one span scan (CARD_SPANS_AWK): the shape keeps a tag over lines whole, reaching back to its start, and the reply-language count skips every line of one', proof: '{ n = split($0, a, /\\\\n/); spans(n); h = 0; w = 0' },
  }
  const found = files.filter((f) => codeLines(f).some(([, l]) => OWN_PATTERN.test(l)))
  const hook = read('src/providers/stop-unanswered-hook.ts')

  it('the prefix alone counts as a card pattern, and both awk programs scan tags by the one span rule', () => {
    expect(codeLines('src/providers/stop-unanswered-hook.ts').some(([, l]) => OWN_PATTERN.test(l) && l.includes('index(l, "<walnut-")') && !l.includes('<walnut-card'))).toBe(true)
    expect(hook.match(/\$\{CARD_SPANS_AWK\}/g)).toHaveLength(2)
    expect(hook.match(/function opens\(/g)).toHaveLength(1)
    expect(hook.match(/function spans\(/g)).toHaveLength(1)
  })

  it('every file with a card pattern of its own is known, and still handles a tag over lines', () => {
    expect(found.sort()).toEqual(Object.keys(PATTERNS).sort())
    for (const [file, p] of Object.entries(PATTERNS)) expect(read(file), `${file}: ${p.how}`).toContain(p.proof)
    // None of them keeps the one-line pattern a tag over lines slips past.
    for (const file of found) expect(read(file), file).not.toContain(String.raw`<walnut-card(?![A-Za-z0-9_-])[^\n\r]*>`)
    // The Stop hook's shape is run on tags over lines by its own test.
    expect(read('tests/providers/stop-hook-last-lines.test.ts')).toContain('a tag over several lines comes whole')
  })

  /** Every call of the card line's reader outside card-tag.ts: file, function, what it is given first, and what that is. */
  const CALLS: Array<[string, string, string, string]> = [
    ['src/lib/internal-lines.ts', 'stripCardTags', 'text', 'the whole reply'],
    ['src/lib/internal-lines.ts', 'stripCardTags', 'stripReportLines', 'the whole reply, its report off'],
    ['src/lib/turn-end-marker.ts', 'stripCardTags', 'text', 'the whole reply'],
    ['src/lib/walnut-control-text.ts', 'cardLinesOf', 'lines', 'every line of the text'],
    ['src/lib/card-stream.ts', 'cardSpans', 'lines', 'every line of the turn\'s last message so far'],
    ['src/lib/card-stream.ts', 'stripCardTags', 'words', 'the open thread\'s words so far, streaming'],
    ['src/lib/card-stream.ts', 'readCardTurn', 'msgs', 'every whole message of the turn so far, the last cut before a tag still being written'],
    ['src/lib/card-stream.ts', 'readCardTurn', 'msgs', 'the same messages, for each thread\'s newest line state (endLines)'],
    ['src/lib/card-turn.ts', 'readCardTags', 'm', 'each whole message of the turn alone (the switch off)'],
    ['src/lib/card-turn.ts', 'readCardTags', 'm', 'each whole message of the turn, oldest first, with what the ones before it left open'],
    ['src/lib/card-turn.ts', 'readCardTurn', 'messages', 'its own definition (the line that names it)'],
    ['src/lib/card-turn.ts', 'cardSpans', 'lines', 'every line of one whole message (textAfterLastLine)'],
    ['src/lib/card-turn-blocks.ts', 'cardSpans', 'lines', 'every line of one whole message, its inline openings moved first (messageBlocks)'],
    ['src/lib/card-turn-blocks.ts', 'readTurnBlocks', 'messages', 'its own definition (the line that names it)'],
    ['src/lib/card-turn-blocks.ts', 'readCardTurn', 'texts', 'the turn\'s whole messages, each cut where it opens a thread again'],
    ['src/lib/card-receipt.ts', 'cardSpans', 'lines', 'every line of one whole message, its inline openings moved first (an opening with an emoji and nothing below it)'],
    ['src/lib/card-receipt.ts', 'cardSpans', 'lines', 'the same lines (which tags are only an emoji, and the words above them)'],
    ['src/core/sessions/brief-structure.ts', 'cardLinesOf', 'rawLines.map', 'every line of the Brief'],
    ['src/core/sessions/reply-language-count.ts', 'cardLinesOf', 'lines', 'every line of the reply'],
    ['src/core/org/reply-card.ts', 'readTurnBlocks', 'turnReplyTexts', 'the turn\'s whole messages as the stream gave them, the reply last (the reply alone with the switch off)'],
    ['src/core/org/reply-card-stop.ts', 'readTurnBlocks', 'tail', 'the Stop hook\'s shape, tags whole'],
    ['src/core/org/reply-card-stop.ts', 'readTurnBlocks', 'texts', 'the turn\'s whole messages so far as the stream gave them (peekTurnReplies), each holding a tag'],
    ['web/src/components/sessions/kept-cards.ts', 'hasCardLine', 'lines', 'the lines Walnut left out of one reply, whole'],
    ['web/src/components/sessions/kept-cards.ts', 'readCardTags', 'lines', 'the same lines, whole'],
    ['web/src/components/sessions/chat-card-reply-model.ts', 'hasCardLine', 'r.hidden', 'one chat row\'s hidden text, whole (did this row write on a card?)'],
    ['web/src/components/sessions/chat-card-reply-model.ts', 'hasCardLine', 'block.content', 'one text block of the running turn, whole (is there a card line at all?)'],
    ['web/src/components/sessions/chat-card-reply-model.ts', 'hasCardLine', 'splitInternalLines', 'the hidden lines of that whole block, as the store would keep them'],
    ['src/core/org/reply-held-decision.ts', 'readTurnBlocks', 'reply', 'the held reply whole, as the Stop check read it'],
    ['src/core/org/reply-card-earlier.ts', 'readTurnBlocks', 'replies', 'each whole message of the turn, as the stream gave it'],
    ['src/core/org/reply-card-earlier.ts', 'readTurnBlocks', 'replies', 'the same messages, for what they say under <walnut-answer> outside every line (markedWords)'],
    ['src/core/org/reply-card-earlier.ts', 'readTurnBlocks', 'replies', 'the same messages, for whether the last words stand below an emoji with no state (wordsBelowReceipt)'],
    ['src/core/org/thread-answer-rows.ts', 'readCardTags', 'row.hidden', 'a transcript row\'s hidden lines, whole (an opening among them?)'],
    ['src/core/org/thread-for-now.ts', 'readTurnBlocks', 'turnReplyTexts', 'each whole message of the turn, the reply last, read as the turn end\'s write reads them (a placing line in any of them, wherever it stands)'],
    ['src/lib/card-only-reply.ts', 'hasCardLine', 'text', 'the whole message (the parser\'s and the stream-convergence sentinel\'s card-only rule)'],
    ['src/core/org/message-reactions.ts', 'hasCardLine', 'p', 'each whole message of a turn (did it give words to a card before the turn ended on an emoji?)'],
    ['src/core/org/reply-card-unread.ts', 'hasCardLine', 'text', 'each whole message of a turn end that reads no lines, the reply too (a line in any of them is told as not read)'],
    ['src/providers/claude-code-session.ts', 'hasCardLine', 'text', 'a withheld result\'s whole text (is its end said?)'],
    ['web/src/components/sessions/hidden-card-lines-model.ts', 'cardSpans', 'lines', 'every line of the hidden text'],
    ['web/src/components/sessions/hidden-card-lines-model.ts', 'cardSpans', 'lines', 'every line of a hidden run drawn in place (hiddenItems): a tag over lines is one item'],
    ['web/src/components/sessions/hidden-card-lines-model.ts', 'readCardTags', 'tag', 'one whole tag, every line cardSpans gave it'],
    ['src/lib/card-chat-pieces.ts', 'cardSpans', 'lines', 'every line of the reply as written, its inline openings moved first'],
    ['src/lib/card-chat-pieces.ts', 'cardSpans', 'lines', 'the same lines cut before a tag still being written'],
    ['src/lib/card-chat-pieces.ts', 'cardSpans', 'lines', 'every line of the reply\'s own message, before the lines later messages wrote'],
    ['src/lib/card-chat-pieces.ts', 'cardSpans', 'later', 'every line the later messages wrote, which stand alone in them'],
    ['src/lib/card-chat-pieces.ts', 'readCardTags', 'tagText', 'one whole tag of those, every line cardSpans gave it'],
    ['src/lib/card-chat-pieces.ts', 'readCardTags', 'tagOf', 'one whole tag, every line cardSpans gave it (each end line alone: the whole reply\'s read decides no card)'],
    ['src/lib/card-chat-pieces.ts', 'readCardTags', 'block', 'each whole block of the reply (messageBlocks), cut before a tag still being written: only for the merges it keeps (replyMerges), which fold its cards'],
    ['src/lib/card-lines-out.ts', 'cardSpans', 'lines', 'every line of a reply\'s hidden text, whole or still streaming (cardLineMarks: which are card lines, which one is still written)'],
    ['src/lib/card-lines-out.ts', 'cardSpans', 'lines', 'every line of the reply as written so far (withoutHeldLines: where its held end starts)'],
    ['src/lib/card-held-line.ts', 'cardSpans', 'lines', 'every line of the reply as written so far, its inline openings moved first (heldEndLine)'],
  ]
  const READER_CALL = /\b(readCardTags|readCardTurn|readTurnBlocks|cardLinesOf|cardSpans|hasCardLine|stripCardTags)\(\s*\[?([A-Za-z_$][\w$]*(?:\.[\w$]+)*)/g
  const calls = files.flatMap((f) => codeLines(f).flatMap(([, l]) => [...l.matchAll(READER_CALL)].map((m) => [f, m[1], m[2]] as const)))

  it('every call of the reader is listed with what it is given, and none is given one line of a split text', () => {
    expect(calls.map((c) => c.join(' ')).sort()).toEqual(CALLS.map(([f, fn, arg]) => `${f} ${fn} ${arg}`).sort())
    for (const [, , arg] of calls) expect(arg, arg).not.toMatch(/^(?:line|l|raw)$/)
  })

  it('the developer\'s fold reads a tag over lines as one item, its id a link', async () => {
    const { hiddenPieces } = await import('../../web/src/components/sessions/hidden-card-lines-model.js')
    const tag = REPLIES[REPLIES.length - 1].split('\n').slice(2, 6).join('\n')
    const pieces = hiddenPieces(tag)
    expect(pieces.map((p) => (p.kind === 'text' ? p.text : p.id)).join('')).toBe(tag)
    expect(pieces.filter((p) => p.kind === 'id')).toEqual([{ kind: 'id', id: FENCE, attr: 'thread' }])
  })
})

/**
 * Part 7. The opening line is a card tag, so parts 1 to 5 hold it through REPLIES above. Which words
 * belong to which thread is one function (card-pairs.ts cardPairs): the reader's parts and the live
 * card's words come from it alone, and a pair's words while it streams are exactly its card's part.
 */
describe('7. the opening line is read by one rule, and every reader drops it', () => {
  const files = [...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)]
  const callsOf = (name: string) => files.flatMap((f) => codeLines(f).filter(([, l]) => new RegExp(`\\b${name}\\(`).test(l) && !new RegExp(`function ${name}\\(`).test(l)).map(() => f))

  it('cardPairs is called by the reader (card-tag.ts) and the chat\'s cards only, and the live reader reads the turn as the server does', () => {
    // The chat's thread cards (card-chat-pieces.ts, threads_chat_cards) place each thread's part by
    // the same pairs (cardPairs `owners`), and keep only the threads the reader reads.
    expect([...new Set(callsOf('cardPairs'))].sort()).toEqual(['src/lib/card-chat-pieces.ts', 'src/lib/card-tag.ts'])
    // Its own module asks it which openings opened nothing, and both readers go by those spans.
    expect([...new Set(callsOf('openingOf'))].sort()).toEqual(['src/lib/card-chat-pieces.ts', 'src/lib/card-pairs.ts', 'src/lib/card-receipt.ts', 'src/lib/card-tag.ts', 'src/lib/card-turn-blocks.ts'])
    expect([...new Set(callsOf('withoutEmptyOpenings'))].sort()).toEqual(['src/lib/card-chat-pieces.ts', 'src/lib/card-tag.ts', 'src/lib/card-turn-blocks.ts'])
    // The server reads a turn by its blocks only: read by its messages, a second block of one thread was on no card (2026-12-26).
    expect([...new Set(callsOf('readCardTurn'))].sort()).toEqual(['src/lib/card-stream.ts', 'src/lib/card-turn-blocks.ts'])
    // By pairs, as the turn's end reads with the reply as the card; since stage 3d with every switched attribute too (card-stream.ts CARD_STREAM_READ).
    expect(read('src/lib/card-stream.ts')).toContain('readCardTurn(msgs, CARD_STREAM_READ)')
    // Less underApart (threads_followup_joins), mergeCloses (a merge line closing its target's pair, card-pairs.ts) and
    // mergeRides (a merge line carrying a state, a decision, latest or title, card-merge-line.ts) until the phone's port of
    // cardStreamParts reads them: cases.json is shared (ios-native CardLineCheck.swift).
    const { underApart: _awaitsPhonePort, mergeCloses: _awaitsPhonePortToo, mergeRides: _awaitsPhonePortToo2, ...shown } = CARD_SHOW_READ
    expect(CARD_SHOW_READ.mergeCloses).toBe(true)
    expect(CARD_STREAM_READ.mergeCloses).toBeUndefined()
    expect(CARD_SHOW_READ.mergeRides).toBe(true)
    expect(CARD_STREAM_READ.mergeRides).toBeUndefined()
    // And wholeLine: a line with a wrong part is refused whole there, as the phone's port refuses it, where every other reader reads it without that part.
    expect([CARD_STREAM_READ.wholeLine, CARD_SHOW_READ.wholeLine]).toEqual([true, undefined])
    // The difference, read: a decision on a merge line is the merge and the target's decision to the server, and refused
    // by the live card as by the phone's port, so the two draw the same words while the turn streams.
    const rides = `${WORDS}\n\n<walnut-card thread="th-0a1b2c3d4e5f" merge="th-1b2c3d4e5f60" state="needs" ask="Wire or wood?" options="Wire; Wood"/>`
    expect(readCardTags(rides, CARD_STREAM_READ).errors[0]).toMatch(/beside a merge: it goes alone/)
    expect(readCardTags(rides, { ...CARD_SHOW_READ, reply: true }).cards.map((c) => [c.thread, c.state])).toEqual([['th-0a1b2c3d4e5f', undefined], ['th-1b2c3d4e5f60', 'needs']])
    expect(CARD_STREAM_READ).toEqual({ ...shown, reply: true, wholeLine: true })
  })

  it('the live card reads a stream through cardStreamParts only, in the one web module that draws it', () => {
    expect([...new Set(callsOf('cardStreamParts'))]).toEqual(['web/src/components/org/card-stream-model.ts'])
  })

  it('every reply with opening lines shows none of them, and a closed pair streams exactly its card\'s words', () => {
    const paired = REPLIES.filter((r) => r.includes('open='))
    expect(paired.length).toBeGreaterThanOrEqual(5)
    for (const r of paired) {
      for (const [name, show] of Object.entries(DROPS)) expect(show(r), name).not.toContain('walnut-card')
      expect(viaHistory(r)).not.toContain('walnut-card')
    }
    const two = paired[1]
    const cards = readCardTags(two, { reply: true }).cards
    expect(cardStreamParts([two]).map((p) => [p.thread, p.words])).toEqual(cards.map((c) => [c.thread, c.part]))
  })

  // 2026-12-05, real use: an interim message and the final reply of one turn each opened the thread.
  it('every reader of a turn reads a later message\'s opening as more of the thread: the interim words stay above the final pair\'s', async () => {
    const turn = [j(cardOpenLine(FENCE), 'Checking the posts.', cardTagLine(FENCE, 'working')), j(cardOpenLine(FENCE), WORDS, cardTagLine(FENCE))]
    // The turn's end (reply-card.ts reads the newest message's line for a thread two name).
    const reads = readCardTurn(turn, { reply: true })
    expect(reads[1].cards.map((c) => [c.thread, c.state, c.part])).toEqual([[FENCE, 'answered', WORDS]])
    expect(reads.flatMap((r) => r.faults ?? [])).toEqual([])
    // A card with no words of its own takes the turn's words for it (reply-card-earlier.ts).
    const { partsFromTurn } = await import('../../src/core/org/reply-card-earlier.js')
    const BOTH = `Checking the posts.\n\n${WORDS}`
    expect(partsFromTurn([{ thread: FENCE, state: 'answered' }], turn)[0].part).toBe(BOTH)
    // The live card, and the answered check's text outside every pair.
    expect(cardStreamParts(turn)).toEqual([{ thread: FENCE, words: BOTH, closed: true }])
    expect(reads.map((r, i) => textOutside(r, turn[i]))).toEqual(reads.map(() => ''))
  })

  it('the developer\'s fold links the thread an opening line names', async () => {
    const { hiddenPieces } = await import('../../web/src/components/sessions/hidden-card-lines-model.js')
    expect(hiddenPieces(cardOpenLine(FENCE)).filter((p) => p.kind === 'id')).toEqual([{ kind: 'id', id: FENCE, attr: 'open' }])
  })
})

/**
 * Part 8. An opening written inline (2026-12-05 14:37Z): the replies above hold its shapes, so parts 1
 * to 5 prove each reader drops it. Here: the core reader and the streaming strip move it first, and
 * every other file that reads card lines line by line (cardSpans, cardLinesOf) moves it first too, or
 * is listed with why it needs not. A new such file fails until someone looks.
 */
describe('8. an opening written inline is read as one by every reader of card lines', () => {
  const files = [...walk('src', /\.ts$/), ...walk('web/src', /\.tsx?$/)].filter((f) => !MODULES.includes(f) || f === 'src/lib/card-stream.ts' || f === 'src/lib/walnut-control-text.ts')
  const MOVES_IT = /\b(?:openingsAlone|openingsIn)\(/
  const NEEDS_NOT: Record<string, string> = {
    'src/lib/walnut-control-text.ts': 'its self-closing pattern takes any one-line Walnut tag out wherever it stands (DROPS above runs it on every inline shape)',
    'src/core/sessions/reply-language-count.ts': 'counts words only, never shows text: a line naming a Walnut tag is skipped, as its awk twin on the host does',
    'web/src/components/sessions/hidden-card-lines-model.ts': 'the developer\'s fold shows the hidden text as written; its tags come from hiddenLinesOf, which a moved opening reaches whole',
    'src/lib/card-lines-out.ts': 'it moves no opening: a line holding one openingsAlone would move is a card line whole (its words are the reply\'s, drawn by it)',
  }
  const lineReaders = files.filter((f) => codeLines(f).some(([, l]) => /\b(?:cardSpans|cardLinesOf)\(/.test(l)))

  it('the core reader and the streaming strip move it first', () => {
    const src = read('src/lib/card-tag.ts')
    const reader = src.slice(src.indexOf('export function readCardTags('))
    expect(reader.indexOf('openingsAlone(text ?? \'\')')).toBeGreaterThan(0)
    expect(reader.indexOf('openingsAlone(text ?? \'\')')).toBeLessThan(reader.indexOf('cardSpans(lines)'))
    const strip = src.slice(src.indexOf('export function stripCardTags('))
    expect(strip.indexOf('text = openingsAlone(text).text;')).toBeGreaterThan(0)
    expect(strip.indexOf('text = openingsAlone(text).text;')).toBeLessThan(strip.indexOf('cardSpans(lines)'))
  })

  it('every other line-by-line reader moves it first, or is listed with why it needs not', () => {
    expect(lineReaders.length).toBeGreaterThanOrEqual(4)
    const missing = lineReaders.filter((f) => !MOVES_IT.test(read(f)) && !NEEDS_NOT[f])
    expect(missing).toEqual([])
    for (const f of Object.keys(NEEDS_NOT)) expect(lineReaders, f).toContain(f)
  })

  it('every inline shape is read as an opening and its words kept on its card', () => {
    const inline = REPLIES.filter((r) => r.split('\n').some((l) => /\S.*<walnut-card open=|<walnut-card open="[^"]*"\/>\S|\/> \S/.test(l) && l.includes('open=')))
    expect(inline.length).toBeGreaterThanOrEqual(4)
    for (const r of inline) {
      const read1 = readCardTags(r, { reply: true })
      expect(read1.inline?.length, r).toBeGreaterThanOrEqual(1)
      expect(read1.cards.find((c) => c.thread === FENCE)?.part, r).toBe(WORDS)
      expect(cardStreamParts([r]).find((p) => p.thread === FENCE)?.words, r).toBe(WORDS)
    }
  })
})
