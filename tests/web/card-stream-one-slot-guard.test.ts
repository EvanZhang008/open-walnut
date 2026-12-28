/**
 * GUARD: the words a session writes for a thread are drawn by the row that draws the stored answer,
 * in its place, so the hand-over moves nothing (experiment threads_card_stream;
 * web/src/components/org/card-stream.ts, card-live-thread.ts). 2026-12-10, measured with a real
 * session and in tests/e2e/browser/card-stream-onscreen.spec.ts: a live row of its own (an entry list
 * after the card's entries, then a copied row kept beside the stored one) jumped at the turn's end
 * wherever its copy of the stored row's form fell behind (the 2026-12-10 live slot review, M1 to M6,
 * m1, m2).
 *
 * 2026-12-10 review of the whole change, B1: a marker written into the thread's own text reached every
 * other reader of the card (the decision box, the held ask, the open conversation, the task chips).
 * The live answer is now a typed row of the row models only (card-live-thread.ts LiveMark), and the
 * thread every reader is handed is the stored one.
 *
 * Read from the source:
 *  - the stream's words are read in one file only, card-live-words.tsx (StreamWords): every export of
 *    card-stream.ts that hands out a thread's words, and the stream's store itself
 *    (CardStreamContext), is used nowhere else but by the providers, so no wrapper hook can read them;
 *  - the live words are drawn only through RowWords, the one component that draws a row's text, stored
 *    or live, and every row that draws an answer's text (an entry, a holding row, a box, the
 *    description) draws it through RowWords, never ThreadReplyDescription with its text directly;
 *  - no component draws a live row of its own (`data-testid="org-thread-live"` only in StreamWords);
 *  - the card hands every reader the stored thread: the rows thread (card-live-thread.ts
 *    liveRowsThread) is read only by the card, only to build its row models, and each model built
 *    from it goes through the live marking (liveRows, liveRow, liveBoxes in useCardBoxes) before
 *    anything draws it; its build words are no export.
 * A new surface, hook or entry kind that draws the live words anywhere else fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no use. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

/** The body of top-level function `name` in `src`, up to the next top-level declaration. */
function bodyOf(src: string, name: string): string {
  const at = src.search(new RegExp(`^(?:export\\s+)?function ${name}\\b`, 'm'))
  if (at < 0) return ''
  const rest = src.slice(at + 1)
  const next = rest.search(/^(?:export\s+)?(?:function|const|let|interface|type|class)\s/m)
  return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next)
}

const files = walk('web/src')
const sources = new Map(files.map((f) => [f, code(f)]))
const STREAM = `${ORG}/card-stream.ts`
const WORDS = `${ORG}/card-live-words.tsx`
/** The surfaces' one provider of the stream (tests/web/card-stream-surfaces-ratchet.test.ts lists who mounts it). */
const PROVIDERS = [`${ORG}/card-stream-provider.tsx`]

/** The exports of card-stream.ts that hand out a thread's words: their body reads a card's `words` or a reader that does. */
function wordReaders(): string[] {
  const src = sources.get(STREAM)!
  const names = [...src.matchAll(/^export function (\w+)/gm)].map((m) => m[1]!)
  const out = new Set<string>()
  // A reader of words, or of a reader of words, to a fixed point (a wrapper hook is one too).
  let grew = true
  while (grew) {
    grew = false
    for (const n of names) {
      if (out.has(n)) continue
      const body = bodyOf(src, n)
      // Hands out a whole card (`=> cardOf(...)`, `.card(...)` returned) or reads its words, or calls a reader that does.
      if (/=>\s*cardOf\(|return\s+cardOf\(|\.words\b/.test(body) || [...out].some((r) => new RegExp(`\\b${r}\\(`).test(body))) { out.add(n); grew = true }
    }
  }
  return [...out].sort()
}

describe('the live words are drawn by the stored row, in its place', () => {
  it('card-stream.ts hands out the words through useLiveWords alone, and its card slice (useLiveFor) carries no words', () => {
    expect(wordReaders()).toEqual(['useLiveWords'])
    expect(bodyOf(sources.get(STREAM)!, 'useLiveFor'), 'the card\'s slice: its turn, writing, start and end line, never the words').not.toMatch(/\.words\b/)
  })

  it('only card-live-words.tsx reads the words, and no file but the providers reaches the stream\'s store', () => {
    const readers = wordReaders()
    const uses = files.filter((f) => f !== STREAM && readers.some((r) => new RegExp(`\\b${r}\\b`).test(sources.get(f)!)))
    expect(uses, 'read the live words through RowWords (card-live-words.tsx), never a hook or slot of your own').toEqual([WORDS])
    const store = files.filter((f) => f !== STREAM && /\bCardStreamContext\b/.test(sources.get(f)!))
    expect(store, 'the stream\'s store (CardStreamContext) is the providers\' only').toEqual(PROVIDERS)
  })

  it('the live words are mounted only by RowWords, the one component that draws a row\'s text, stored or live', () => {
    const src = sources.get(WORDS)!
    expect(bodyOf(src, 'StreamWords')).toMatch(/\buseLiveWords\(/)
    expect(bodyOf(src, 'RowWords'), 'one component draws both, by the row\'s typed mark').toMatch(/live \? <StreamWords\b[^:]*: <ThreadReplyDescription text=\{text\}/)
    const mounts = files.flatMap((f) => [...sources.get(f)!.matchAll(/<StreamWords\s/g)].map(() => f))
    expect(mounts, 'StreamWords is mounted by RowWords alone').toEqual([WORDS])
    expect(src.replace(bodyOf(src, 'RowWords'), '')).not.toMatch(/<StreamWords\s/)
    expect(files.filter((f) => /\sdata-testid="org-thread-live"/.test(sources.get(f)!)), 'the live words\' mark is StreamWords\' own (a JSX attribute, not a selector that reads it)').toEqual([WORDS])
  })

  // Every row that draws an answer's text: its text goes through RowWords, so a live answer is that row.
  const ROWS: Array<{ file: string; fn: string; texts: string[] }> = [
    { file: `${ORG}/thread-reply-entries.tsx`, fn: 'ThreadReplyEntries', texts: ['e.text', 'h.answer!.text.trim()'] },
    { file: `${ORG}/thread-card-boxes.tsx`, fn: 'CardBoxRow', texts: ["own.text ?? ''"] },
    { file: `${ORG}/thread-card-boxes.tsx`, fn: 'DecisionRow', texts: ["words ?? ''"] },
    { file: `${ORG}/thread-reply-body.tsx`, fn: 'ThreadReplyBody', texts: ['head'] },
  ]
  for (const r of ROWS) {
    it(`${r.file} ${r.fn}: an answer's text is drawn through RowWords`, () => {
      const body = bodyOf(sources.get(r.file)!, r.fn)
      for (const x of r.texts) {
        const esc = x.replace(/[.*+?^${}()|[\]\\!]/g, '\\$&')
        expect(body, `${x} through RowWords`).toMatch(new RegExp(`<RowWords t=\\{t\\} text=\\{${esc}\\}`))
        expect(body, `${x} never drawn by ThreadReplyDescription itself`).not.toMatch(new RegExp(`<ThreadReplyDescription text=\\{${esc}\\}`))
      }
    })
  }

  it('the card never draws the live words or a live row: it hands its rows the thread as the store will hold it', () => {
    const card = sources.get(`${ORG}/OrgThreads.tsx`)!
    expect(card).not.toMatch(/<StreamWords\b|<RowWords\b|\buseLiveWords\b/)
    // A card held by his reply is drawn as at his press, without that reply: the words, filed as the store files them, took the decision's own place (2026-12-24).
    // Around it, useLiveLater hands on the same words or none: an answer that comes to a lighter card in his sight waits behind "1 new" (useNewsLater.ts).
    expect(card, 'no live words on a card his reply holds as at his press').toMatch(/\blive = useLiveLater\(t\.id, useStayLive\(t\.id, useLiveShown\(/)
    expect(card, 'its rows thread (card-live-thread.ts)').toMatch(/const rows = useLiveRowsThread\(t, live, liveSid\)/)
  })

  it('the card hands every reader the stored thread; the rows thread only builds row models, each marked live before it is drawn (B1)', () => {
    const lt = sources.get(`${ORG}/card-live-thread.ts`)!
    expect(lt, 'the build words are no export').not.toMatch(/export const FILL\b/)
    const users = files.filter((f) => f !== `${ORG}/card-live-thread.ts` && /\b(?:useLiveRowsThread|liveRowsThread)\b/.test(sources.get(f)!))
    expect(users, 'only the card reads the rows thread').toEqual([`${ORG}/OrgThreads.tsx`])
    const card = bodyOf(sources.get(`${ORG}/OrgThreads.tsx`)!, 'ThreadCard')
    expect(card, 'the card is handed `t` and keeps it: no second thread under that name').toMatch(/^function ThreadCard\(\{ t, /)
    expect(card).not.toMatch(/\b(?:const|let)\s+\{?\s*t\b\s*[,}=]/)
    // Each use of the rows thread and of what is built from it, line by line.
    const lines = card.split('\n')
    const uses = (re: RegExp) => lines.filter((l) => re.test(l) && !/^\s*\/\//.test(l))
    for (const l of uses(/\brows\??\.t\b/)) expect(l, 'the rows thread goes only into a row model').toMatch(/cardView\(rows\.t\b|storedOfHeld\(rows\?\.t\b/)
    for (const l of uses(/\browCard\b/).filter((l) => !/const rowCard =/.test(l))) expect(l, 'what is built from it is marked live (liveRows, liveRow) or goes to the boxes').toMatch(/liveRows\(d\.entries\)|liveRow\(rowCard\.summary\)|const boxView = /)
    for (const l of uses(/\bboxThread\b/).filter((l) => !/const boxThread =/.test(l))) expect(l, 'the boxes thread builds the boxes only (useCardBoxes marks them: liveBoxes)').toMatch(/const boxView = |useCardBoxes\(boxThread\b/)
    expect(bodyOf(sources.get(`${ORG}/thread-card-boxes.tsx`)!, 'useCardBoxes'), 'every box is marked before it is drawn').toMatch(/return liveBoxes\(/)
  })
})
