/**
 * What a box of a boxed card draws (threads_card_boxes; 2026-12-05, the user: "every follow-up has a
 * question I asked and its answer, that is all"; one reply is one thing, point 7): his messages, one
 * answer, its keys (its Acknowledge, its "...", the tasks it handed on to) and its time line, with a
 * quiet label on a box of the node's own words. Nothing else: the summary a newer one replaced was
 * drawn inside a box as "Earlier summary" beside the answer, a second copy of a reply on the card;
 * it is now the node's earlier update, a box of its own: open with its own Acknowledge while unread,
 * behind Earlier once read (thread-card-boxes-model.ts historyOf; review round 1 of 2026-12-06, M2).
 * Found from the source: every part CardBoxRow renders, and every field of a box. A new part fails
 * here until it is one of these.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** Every source file of the web app, relative to the repo. */
const walkWeb = (dir = 'web/src'): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkWeb(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
const VIEW = read('web/src/components/org/thread-card-boxes.tsx')
const MODEL = read('web/src/components/org/thread-card-boxes-model.ts')
const row = VIEW.slice(VIEW.indexOf('function CardBoxRow'), VIEW.indexOf('\nconst NO_BOXES'))
const all = (re: RegExp, s: string) => [...new Set([...s.matchAll(re)].map((m) => m[1]!))].sort()

/** Each part a box renders, and which of the four it is. */
const PARTS: Record<string, 'his messages' | 'one answer' | 'its keys' | 'its time line' | 'its label'> = {
  Bubble: 'his messages',
  ThreadReplyDescription: 'one answer',
  BoxLiveWords: 'one answer',
  'org-thread-box-live': 'one answer',
  'org-thread-live': 'one answer',
  HandedTo: 'its keys',
  'org-thread-box-handed': 'its keys',
  CardBoxMenu: 'its keys',
  'org-thread-box-end': 'its keys',
  'org-thread-entry-ack': 'its keys',
  'btn btn-sm org-thread-entry-ack': 'its keys',
  'org-thread-entry-meta': 'its time line',
  'org-thread-entry-by': 'its time line',
  'org-thread-live-writing': 'its time line',
  'session-working-label': 'its time line',
  'org-thread-box-label': 'its label',
  'org-thread-entry-head': 'its label',
  // The box itself (data-entry, data-ack-id: what the close motion reads).
  'org-thread-entry': 'its keys',
}

/** Every field of a box, and what it draws or carries. */
const FIELDS = ['key', 'ackId', 'kind', 'messages', 'text', 'at', 'asked', 'ack', 'seen', 'handedTo', 'history',
  // The carried note's box: its time line ("before <the summary's time>") and its key (the close motion's data-ack-id).
  'before', 'leavesWith', 'shared', 'entry', 'exchange']

describe('a box draws his messages, one answer, its keys and its time line', () => {
  it('every part CardBoxRow renders is one of them', () => {
    const parts = [
      ...all(/<([A-Z][A-Za-z]+)[\s>/]/g, row).filter((c) => c !== 'HTMLLIElement'),
      ...all(/data-testid="([^"]+)"/g, row),
      ...all(/className="([^"]+)"/g, row),
    ]
    expect(parts.filter((p) => !PARTS[p]), 'a new part in a box: a box draws only his messages, one answer, its keys and its time line').toEqual([])
    expect(row).not.toMatch(/Earlier summary|org-thread-previous|earlierSummary/)
  })

  it('every field of a box is listed', () => {
    const body = MODEL.slice(MODEL.indexOf('export interface CardBox<'), MODEL.indexOf('\n}\n', MODEL.indexOf('export interface CardBox<')))
    expect([...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1])).toEqual(FIELDS)
  })

  it('the summary a newer one replaced is a box of its own (open while unread, behind Earlier once read), never a part of a box', () => {
    // Open only beside its summary's box (the carried note, leaving with it) or with its own Acknowledge; else history.
    expect(MODEL).toMatch(/if \(!h\.ack && !h\.open\) \{ folded\.push\(h\); continue; \}/)
    expect(MODEL).toMatch(/if \(!under\?\.ack\) \{ folded\.push\(h\); continue; \}/)
    expect(MODEL).toMatch(/earlier: \[\.\.\.byTime\(earlier\), \.\.\.folded\.map\(\(h\) => box\(h, null\)\)\]/)
    // The note's box leaves with its summary's box: the same id for the close motion, no Acknowledge of its own.
    expect(row).toMatch(/data-ack-id=\{ack \? b\.ackId : !earlier \? b\.leavesWith : undefined\}/)
  })

  it('every view that draws only some of the open boxes takes their companions (openShown), so no Acknowledge reads a box he was not shown', () => {
    const files = walkWeb().filter((f) => /thread-card-boxes-model/.test(read(f)) && !f.endsWith('thread-card-boxes-model.ts'))
    const loose: string[] = []
    for (const f of files) for (const [i, line] of read(f).split('\n').entries()) {
      if (/\.open\.(?:slice|filter|splice|find|at)\(|\.open\[/.test(line) && !/openShown\(/.test(line)) loose.push(`${f}:${i + 1}`)
    }
    expect(loose, 'draw a subset of the open boxes through openShown (thread-card-boxes-model.ts)').toEqual([])
    // The compact card names its order: the newest box first, what leaves with it right below (its window opens on the newest update).
    expect(VIEW).toMatch(/openShown\(boxes\.open, boxes\.open\.slice\(-1\), 'picked-first'\)/)
    // Every caller names an order.
    for (const f of files) for (const m of read(f).matchAll(/openShown\(([^()]|\([^()]*\))*\)/g)) expect(m[0], f).toMatch(/, '(card|picked-first)'\)$/)
    expect(VIEW).toMatch(/b\.history\) return `\$\{name\}'s earlier update`/)
  })
})
