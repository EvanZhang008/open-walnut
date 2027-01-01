/**
 * Guard, the class (threads_reply_is_card, fix pass 1 F6): a thread's `reply` stays what every
 * reader knows, at most THREAD_REPLY_MAX; a reply's part longer than that is kept whole beside it
 * (`replyWhole`). About 40 files read `reply` (the thread check and audit rules, settle, the decision
 * fold, the one-matter check, related pairs, the answered check, the status question's rows,
 * thread_get and thread_list, the push body, reflection...): each would hand a small model, a
 * session answer or a push eight times what it gets today if `reply` held the whole.
 *
 * Read from the source: every place under src/ and web/src/ that names `replyWhole` is listed here
 * with why; a new one fails until it is, so a new reader gets the bounded `reply` unless it asks for
 * the whole on purpose, through thread-said.ts descriptionOf.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

/** Each code line that names the field, by file, with what it does. */
const NAMED: Record<string, string> = {
  'src/core/org/thread-one-shape-counts.ts': 'the check of the repair steps in counts alone: the lines a card holds are the same after them; only compared, never handed on or logged',
  'src/core/org/thread-copies-joined.ts': 'the check of a repair step: each line the card keeps there stays, there or in a message; only compared, never handed on',
  'src/core/org/thread-merge-keeps.ts': 'the check of a merge: every text a card holds, stored whole, so a copied one is found',
  'src/core/org/thread-one-body.ts': 'writes it, with its digest, for a question opened with one text longer than a reply holds; reads it only through descriptionOf',
  'src/core/org/thread-reply-view.ts': 'asideStale, which says the next write drops it; the split of a note kept in its end',
  'src/core/org/thread-said.ts': 'descriptionOf, the one reader, which reads it only beside its reply (replyKey)',
  'src/core/org/thread-view.ts': 'the view thread type (ViewThread), read only through descriptionOf',
  'src/core/org/thread-reply-fields.ts': 'the stored thread\'s type (OrgThread extends it), no reader',
  'src/core/org/held-thread-model.ts': 'the end of a letter or a Board choice: it drops the old one, as setReply does',
  'src/core/org/threads-model.ts': 'its one writer (updateThread, a reply\'s part, with its digest), setReply, which drops the old one and keeps a summary longer than `reply` holds whole, the drop of one written beside another reply, and a merge\'s carry keeping whole the words it puts on top (applyCarry, thread-merge-carry.ts)',
  'src/core/org/thread-kept-fields.ts': 'a field name in the list of a summary\'s fields (SUMMARY_FIELDS): an Undo gives the kept thread\'s summary back whole, every field as the merge found it, or none; no reader',
  'src/core/org/thread-open-tags.ts': 'takes a raw opening tag off the stored whole on read, its words otherwise as written (read through descriptionOf as before)',
  'src/core/org/thread-reworded-list.ts': 'the step `reword`, on the stored thread: puts a few named words of the whole otherwise, as in its message, and cuts the reply beside it from the new whole; never handed on',
  'src/web/routes/org-threads-v1.ts': 'a read that cuts answers (the phone\'s) leaves it out of every row it lists (withoutWhole): the phone draws the head',
  'web/src/api/org-threads.ts': 'the web\'s copy of the thread type, read only through the shared view (cardView, descriptionOf)',
  'web/src/components/org/thread-row-merge.ts': 'a field the server\'s record owns when it is laid over a listed row (withRecord): one it deleted goes with it',
  'web/src/components/org/news-later.ts': 'a field name in the list of what an agent says of the whole thread (SAID), kept with its reply as he had them while a later answer waits behind "1 new": the row is drawn from the earlier fields, read as before through the shared view; no reader',
  'web/src/components/org/card-live-thread.ts': 'the live thread drops it as setReply does when the answer being written is its new description (liveThreadOf): no reader',
}

const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('a reply whole is read only through descriptionOf', () => {
  it('every file that names replyWhole is listed, and none listed is gone', () => {
    const found = [...walk('src'), ...walk('web/src')].filter((f) => /\breplyWhole\b/.test(code(f))).sort()
    expect(found, 'a new reader of replyWhole: read the bounded reply, or the whole through descriptionOf (thread-said.ts)').toEqual(Object.keys(NAMED).sort())
  })

  it('the readers that need the reply itself ask descriptionOf; the store writes it in one place and drops it in setReply', () => {
    const view = code('src/core/org/thread-reply-view.ts')
    // drawnSummary's whole kept beside the reply a client is sent (2), split from the note written into its end (3), and a description put otherwise in place (redescribed, 2: the old one off, the new one on).
    expect(view.match(/\breplyWhole\b/g)?.length).toBe(8)
    const said = code('src/core/org/thread-said.ts')
    // Its type, descriptionOf, and withSays, which drops it with the words it stood beside.
    expect(said.match(/\breplyWhole\b/g)?.length).toBe(4)
    expect(said).toMatch(/return t\.replyWhole !== undefined && besideReply\(t\) \? t\.replyWhole : t\.reply;/)
    expect(code('src/core/org/thread-view.ts').match(/\breplyWhole\b/g)?.length).toBe(1)
    const model = code('src/core/org/threads-model.ts')
    expect(model.match(/\breplyWhole\b/g)?.length).toBe(5)
    // A merge keeps the part whole the card on top held, beside the reply it writes (thread-merge-carry.ts).
    expect(model).toMatch(/next\.replyWhole = s\.whole;\s*next\.replyKey = replyKeyOf\(s\.reply\);/)
    expect(code('src/core/org/thread-reply-fields.ts').match(/\breplyWhole\b/g)?.length).toBe(1)
    expect(model).toMatch(/delete next\.replyIs;\s*delete next\.replyWhole;/)
    expect(model).toMatch(/if \(full !== text\) \{ next\.replyWhole = full; next\.replyKey = replyKeyOf\(text\); \}/)
    expect(model).toMatch(/if \(asideStale\(next\)\) \{ delete next\.replyWhole; delete next\.replyEarlier; delete next\.replyKey; \}/)
    // One helper leaves it out, and every row a read with answer_max lists goes through it (review round 1, S6).
    const route = code('src/web/routes/org-threads-v1.ts')
    expect(route.match(/\breplyWhole\b/g)?.length).toBe(3)
    expect(route).toMatch(/\.\.\.withoutWhole\(t\),/)
    expect(route.match(/\(answerMax === undefined \? t : withoutWhole\(t\)\)/g)?.length).toBe(2)
    // The readers named in the design: the card view, the line pipeline's compares.
    for (const [f, re] of [
      ['src/core/org/thread-reply-view.ts', /const stored = descriptionOf\(t\)/],
      ['src/core/org/reply-card-op.ts', /words === descriptionOf\(t\)/],
      ['src/core/sessions/status-thread-line.ts', /const stands = \(t \? descriptionOf\(t\) : undefined\) \?\? ''/],
      ['src/core/sessions/status-thread-line.ts', /\(descriptionOf\(t\) \?\? ''\)\.trim\(\) === reply\.trim\(\)/],
      ['src/core/org/threads-model.ts', /const desc = descriptionOf\(cur\);[\s\S]{0,400}if \(!same && \(whole \? full !== desc : text !== cur\.reply\)\) \{/],
    ] as const) expect(code(f), f).toMatch(re)
  })
})

/**
 * Every call of descriptionOf, the description whole (review round 1, S7). A new caller fails until it is listed with why: a reader that hands the whole to a
 * small model, an agent's answer or a push would grow it eight times.
 */
const CALLERS: Record<string, [number, string]> = {
  'src/core/org/report-said.ts descriptionOf': [3, 'the card\'s own words and its task\'s report\'s kept apart: the description the two make, whether it says already what a report before it said, and whether another write says the report\'s words itself; stored, never handed on'],
  'src/core/org/thread-keep-one.ts descriptionOf': [1, 'the summary box of a card matched to the stored reply it is, word for word: the cut text of a long one would match none, and the reply he keeps would be read with the rest; compared only, never handed on'],
  'src/core/org/thread-last-id.ts descriptionOf': [1, 'the step that finds once which message a stored card\'s last word is: compared on the server, and only that message\'s id is stored'],
  'src/core/org/news-ends-snooze.ts descriptionOf': [1, 'whether a reply filed now says words the card showed before the write, so an older summary filed late is no news that ends his snooze: compared on the server and never handed on'],
  'src/core/org/thread-one-body.ts descriptionOf': [3, 'the opening write\'s one message, and whether a later write asks it in other words: compared on the server and never handed on'],
  'src/core/org/thread-answered-readable.ts descriptionOf': [1, 'whether a card holds something to read: never answered with nothing to read (its description whole, or an answer)'],
  'src/core/human-inbox/sign-in-card.ts descriptionOf': [1, 'the sign-in card: whether it says today\'s sign-ins already, so a list longer than `reply` holds is not written again at each look'],
  'src/core/org/thread-requests.ts descriptionOf': [1, 'a decision from before numbers read as its ask reply, the words the card shows for it'],
  'src/core/org/thread-requests-write.ts descriptionOf': [2, 'the summaries of the threads a merge or split moved messages between, so a carried note is no new reply; and whether the summary he read says the answer he replied to (saidIn)'],
  'src/core/org/thread-requests-replies.ts descriptionOf': [6, 'the summary\'s own words and its note (summaryParts), for an older one filed and his own words kept as his; the summary filed as a reply (its words, and whether a write changed them; one no message says, fileSummary), the unread words a write took off the card (replacedWords), the words of the cards a merge made one (fileMergedWords), the card a carried note\'s words are found on, for its time and its session, and a decision\'s words as its ask reply, capped like an answer'],
  'src/core/org/thread-reply-view.ts descriptionOf': [6, 'reportSaidOn: whether the description is still the one made with the report\'s part, by its digest; ownWordsOf: the card\'s own words of it; replyDescription: the card view\'s description (cardView with the reply option); summaryHost: which answer the description is, compared whole; summaryIsMessage: whether it is a message filed again, compared whole, for the head line only; withoutCarriedNote: whether a whole is kept beside the summary, then its note stays'],
  'src/core/org/thread-card-boxes.ts descriptionOf': [2, 'a boxed card\'s read update and its decision\'s question, and whether the summary already says the earlier note (historyOf): the description\'s head (splitEarlier), as the card view reads it'],
  'src/core/org/threads-model.ts descriptionOf': [3, 'the summary his reply on the card marks read (recordReaction); a part compares with the whole it would replace, and any write with the summary\'s own words less its note; and a summary that answers his message fills it whole (updateThread)'],
  'src/core/sessions/status-thread-line.ts descriptionOf': [3, 'newWords, the settled onCard compare and same: the line pipeline\'s compares'],
  'src/core/org/reply-card-op.ts descriptionOf': [1, 'saysWhatStands: a line that says what the op left standing'],
  'src/core/org/reply-card-decision.ts descriptionOf': [2, 'asksStanding and standingNews: the decision that stands, whole, beside what a line asking it again says'],
  'src/core/org/ask-alike.ts descriptionOf': [1, 'cardRead: whether a question said to be new is the same write sent twice, compared on the server and never handed on'],
  'src/core/org/ask-words.ts descriptionOf': [5, 'whether a question put again has words on its card, and whether a write says more than they do: compared on the server and never handed on'],
  'src/core/org/choice-reads.ts descriptionOf': [1, 'the decision\'s own words when no unread entry holds them (decisionWordsOf): the description\'s head, the one pick the card and the server\'s read of his choice share'],
  'src/core/org/thread-box-follow-up.ts descriptionOf': [1, 'the few words of the summary box a box\'s Follow up follows, for the node\'s note (boxQuestionOf, cut)'],
  'src/core/org/thread-done-marks.ts descriptionOf': [1, 'whether the description is the words the node said are not for him (done), so its read mark goes with them'],
  'src/core/org/thread-merged-lost.ts descriptionOf': [1, 'whether the words of a reply a merge took still stand in the kept card\'s summary (a compare, counted, never handed on)'],
  'src/core/org/thread-questions-lost.ts descriptionOf': [1, 'the words a decision was asked with, whole, from an older version of its thread, for the message it gets back'],
  'src/core/org/thread-merge-keeps.ts descriptionOf': [3, 'what a merge must keep: the summary\'s own words as a message, and every text a card holds, whole (a compare, never handed on)'],
  'src/core/org/thread-unmerge.ts descriptionOf': [1, 'whether a message of the kept card says its summary, for an Undo of a merge (a compare on the server, never handed on)'],
  'src/core/org/thread-merge-carry.ts descriptionOf': [1, 'a merge keeps the part whole of the card whose words are on top'],
  'web/src/components/org/thread-tldr.ts descriptionOf': [2, 'threads_conversation_status: a card head\'s line (tldrOf, headTldrOf\'s fallback), a sentence of the summary on one line (credential-free), drawn on the card only, never handed on'],
  'src/core/org/ask-unfiled.ts descriptionOf': [1, 'the words over a decision that no message asks, filed whole as its message on the server and never handed on'],
  'src/core/org/card-line-below.ts descriptionOf': [1, 'belowPatchOn: a line for another task\'s thread that says again what its summary says reopens nothing (a compare, never handed on)'],
  'src/core/org/organize/guards.ts descriptionOf': [1, 'keptAmong: the words a card split back out of a merge holds as its own, compared paragraph for paragraph with a box he has not seen (a compare, never handed on)'],
  'web/src/components/org/request-unread-in-view.ts descriptionOf': [1, 'which box says the summary no reply records, where the server says he has not read it (a compare, never handed on)'],
  'src/core/org/thread-merges-said.ts descriptionOf': [1, 'which older merges the card\'s own words name (a line of them, at their end): the step writes those no second message (a compare, never handed on)'],
  'src/core/org/thread-covered.ts descriptionOf': [3, 'whether a plain reply says the waiting decision\'s own words again, whether the summary is one of the replies an answer covers: its head only (splitEarlier), a compare; and the notes under it, each filed as a message where none says it: never handed on'],
  'src/core/org/thread-status5.ts descriptionOf': [1, 'whether the summary says words none of the replies says (summaryUnsaid) and he has not read them (unreadUnrecorded): a compare, never handed on'],
  'src/core/org/thread-view.ts descriptionOf': [1, 'cardView\'s entries (thread-card-entries.ts, the reply option): the description inside the entry it is, or an entry of its own'],
}

/** Where threads are spread whole into an answer: each row a read with answer_max lists leaves the whole out. */
const ROW_SPREADS: Array<[RegExp, string]> = [
  [/markShared\(answerMax === undefined \? t : clipAnswers\(t, /, 'his own threads: clipAnswers leaves the whole out'],
  [/withResultSince\(\(answerMax === undefined \? t : withoutWhole\(t\)\), t\), \.\.\.replyOfField\(t\), shown: true, counted/, 'the rows that pop up from below (the still-waits mark is judged on the whole thread, the row itself leaves the whole out)'],
  [/\(answerMax === undefined \? t : withoutWhole\(t\)\), shown: true, \.\.\.oneCardField \}/, 'a task\'s own line rows'],
]

describe('the readers of the description are listed, and no answer carries the whole by a spread', () => {
  it('every call of descriptionOf is listed with how many and why', () => {
    const found: Record<string, number> = {}
    for (const f of [...walk('src'), ...walk('web/src')]) {
      const c = code(f)
      // A function of its own of the same name (ops/arg-hints.ts reads a schema's description) is not this one.
      if (!/thread-reply-view|@open-walnut\/thread-view/.test(c) && !f.endsWith('thread-reply-view.ts')) continue
      const n = [...c.matchAll(/(?<!function |const )\bdescriptionOf\(/g)].length
      if (n) found[`${f} descriptionOf`] = n
    }
    expect(found, 'a new reader of the description: list it in CALLERS with why').toEqual(Object.fromEntries(Object.entries(CALLERS).map(([k, [n]]) => [k, n])))
  })

  it('the threads list spreads a thread into an answer row only through what leaves the whole out', () => {
    const route = code('src/web/routes/org-threads-v1.ts')
    const rows = route.split('\n').filter((l) => /\.map\(\(\w+\) => \(\{/.test(l)).map((l) => l.trim())
    const listed = rows.filter((l) => ROW_SPREADS.some(([re]) => re.test(l)))
    const spreadsAThread = (l: string) => /\.\.\.(?:t|thread|one|line)\b/.test(l) || /markShared\(/.test(l)
    expect(rows.filter((l) => !listed.includes(l) && spreadsAThread(l)), 'a new row that spreads a thread: leave the whole out of a read with answer_max (withoutWhole) and list it').toEqual([])
    for (const [re, why] of ROW_SPREADS) expect(route, why).toMatch(re)
    // The agent's reads (thread_get, thread_list) build their rows field by field: no thread is spread into them.
    for (const f of ['src/ops/org-answer-shapes.ts', 'src/ops/org-threads.ts']) {
      const spreads = [...code(f).matchAll(/(\w+\()?\{\s*\.\.\.t\b/g)].map((m) => m[1] ?? '')
      expect(spreads.filter((p) => p !== 'unansweredCount('), f).toEqual([])
    }
  })
})

/**
 * The earlier note beside a part (reply-earlier.ts): since 2026-12-26 only a merge writes one, no write over a
 * result he has not read; dropped by setReply on any other write, drawn by the card view only. A new writer or reader fails here until it is listed.
 */
const EARLIER: Record<string, string> = {
  'src/core/org/thread-one-shape-counts.ts': 'the check of the repair steps in counts alone: the lines a card holds are the same after them; only compared, never handed on or logged',
  'src/core/org/thread-copies-joined.ts': 'the check of a repair step: each line the card keeps there stays, there or in a message; only compared, never handed on',
  'src/core/org/thread-covered.ts': 'a note is filed as a message before a summary takes the place of the card\'s own words, so it is never dropped',
  'src/core/org/thread-merge-keeps.ts': 'the check of a merge: every text a card holds, as stored, so a copied note is found',
  'src/core/org/thread-reply-fields.ts': 'the stored thread\'s type (OrgThread extends it), no reader',
  'src/core/org/held-thread-model.ts': 'the end of a letter or a Board choice: it drops the old one, as setReply does',
  'src/core/org/threads-model.ts': 'setReply, which drops it, the drop of one written beside another reply',
  'src/core/org/thread-kept-fields.ts': 'a field name in the list of a summary\'s fields (SUMMARY_FIELDS): an Undo gives the kept thread\'s summary back whole, the note with it, or none; no reader',
  'src/core/org/thread-open-tags.ts': 'takes a raw opening tag off the stored note on read, its words otherwise as written',
  'src/core/org/thread-view.ts': 'the view thread type (cardView reads it through earlierNoteOf)',
  'src/core/org/thread-said.ts': 'the type of what a card keeps beside its summary, no reader',
  'src/core/org/thread-reply-view.ts': 'earlierNoteOf, the one reader, only beside its reply (replyKey); asideStale',
  'web/src/api/org-threads.ts': 'the web\'s copy of the thread type, read only through the shared view (cardView, earlierNoteOf)',
  'web/src/components/org/thread-row-merge.ts': 'a field the server\'s record owns when it is laid over a listed row (withRecord): one it deleted goes with it',
  'web/src/components/org/news-later.ts': 'a field name in the list of what an agent says of the whole thread (SAID), kept with its reply as he had them while a later answer waits behind "1 new": the row is drawn from the earlier fields, read as before through the shared view; no reader',
  'web/src/components/org/card-live-thread.ts': 'the live thread drops it as setReply does when the answer being written is its new description (liveThreadOf): no reader',
}

describe('the earlier note beside a part has one writer and one reader', () => {
  it('every file that names replyEarlier is listed', () => {
    const found = [...walk('src'), ...walk('web/src')].filter((f) => /\breplyEarlier\b/.test(code(f))).sort()
    expect(found, 'a new writer or reader of replyEarlier: list it here with why').toEqual(Object.keys(EARLIER).sort())
  })

  it('the store writes it only for a merge, and drops it in setReply', () => {
    const model = code('src/core/org/threads-model.ts')
    expect(model.match(/\breplyEarlier\b/g)?.length).toBe(2)
    expect(code('src/core/org/thread-reply-fields.ts').match(/\breplyEarlier\b/g)?.length).toBe(1)
    expect(model, 'a write never copies the result it replaces').not.toMatch(/withEarlier|replyEarlierOf/)
    expect(model).toMatch(/delete next\.replyWhole;\s*delete next\.replyEarlier;/)
    expect(code('src/core/org/thread-view.ts')).toMatch(/const note = earlierNoteOf\(t\);\s*const earlier = note && summaryUnread\(t\) \? note : undefined;/)
    expect(code('src/core/org/thread-reply-view.ts')).toMatch(/return t\.replyEarlier\?\.trim\(\) && besideReply\(t\) \? t\.replyEarlier\.trim\(\) : undefined;/)
  })
})
