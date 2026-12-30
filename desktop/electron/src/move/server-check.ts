/**
 * Words just moved in can be wiped seconds later: the console reads the server's drafts as it opens
 * and takes every entry that is later than this app's, a removal too. For words only the old app had
 * (typed while the server was away, over 64 KB, with a credential) that is the end of the only copy.
 * So between the server's first answer and the console's page, each address words were moved to is
 * held against the server's drafts by the console's own rule (planDraftMerge), and what would go is a
 * file first. A server that does not say so in time does not hold the window back: then every text it
 * could take is a file.
 *
 * `unasked` in state.json is written before the words are, and cleared after the files are. No console
 * runs in between, so the store is as the move left it, whatever start does this.
 */
import { planDraftMerge, type DraftEntry } from '../../../../web/src/utils/draft-merge'
import type { Line } from './entries'
import { asideName, exportFile, keepAsides, readExport, readMoveState, saveMoveState } from './file'
import { draftOfBase, isDraft, TIMES, timesIn, type Aside } from './plan'
import type { Host } from './steps'

export type ServerDrafts = Record<string, DraftEntry>
/** The words in the boxes of one address that the move wrote to, with their times. */
export interface Held { origin: string; words: Record<string, string>; times: Record<string, number> }

/** From now on the server has to be asked about the drafts among these entries of an address. */
export function oweCheck(dir: string, origin: string, lines: Line[]): void {
  const { unasked = {}, ...state } = readMoveState(dir)
  const boxes = new Set([...(unasked[origin] ?? []), ...lines.filter((l) => l.kind === 'local' && isDraft(String(l.key))).map((l) => String(l.key))])
  if (boxes.size > (unasked[origin] ?? []).length) saveMoveState(dir, { ...state, unasked: { ...unasked, [origin]: [...boxes] } })
}

/** What the export says was moved there, for a page that does not open. */
function fromExport(dir: string, origin: string, boxes: string[]): Omit<Held, 'origin'> {
  try {
    const all = new Map(readExport(exportFile(dir)).lines.map((l) => JSON.parse(l) as { at: string; kind: string; key: string; value: string })
      .filter((l) => l.at === origin && l.kind === 'local').map((l) => [l.key, l.value]))
    return { words: Object.fromEntries([...all].filter(([k]) => boxes.includes(k))), times: timesIn([all.get(TIMES[0])]) }
  } catch { return { words: {}, times: {} } }
}

/** The words the server has still to be asked about. */
export async function heldWords(h: Host): Promise<Held[]> {
  const out: Held[] = []
  for (const [origin, boxes] of Object.entries(readMoveState(h.dir).unasked ?? {})) {
    try {
      const page = await h.openPage(origin)
      try { out.push({ origin, ...await page.call<Omit<Held, 'origin'>>(`walnutMove.words(${JSON.stringify(boxes)})`) }) } finally { page.close() }
    } catch (err) {
      h.log('drafts_read_from_export', { error: (err as Error).message })
      out.push({ origin, ...fromExport(h.dir, origin, boxes) })
    }
  }
  return out
}

/** The words the console will drop for what the server has; with no answer, all it could drop: what has no time it never does. */
export function wouldGo({ words, times }: Held, server: ServerDrafts | null): Aside[] {
  const keys = server === null ? Object.keys(words).filter((k) => times[k] !== undefined)
    : Object.keys(planDraftMerge(server, { get: (k) => words[k] ?? null, ts: (k) => times[k], keys: () => [] }).adopt)
  // A note whose base is replaced is dropped by the console as well.
  const boxes = new Set(keys.map((k) => { const note = draftOfBase(k); return note !== undefined && words[note] !== undefined ? note : k }))
  return [...boxes].flatMap((k) => (words[k]?.trim() ? [{ label: k, text: words[k] }] : []))
}

export const portOf = (origin: string): number => Number(/:(\d+)$/.exec(origin)?.[1] ?? 80)

/** The console of the server at `port` is about to open. Returns what is held for other ports still. Throws when a file cannot be written. */
export async function askServer(h: Host, held: Held[], port: number, read: () => Promise<ServerDrafts | null>): Promise<Held[]> {
  const here = held.filter((o) => portOf(o.origin) === port)
  if (here.length === 0) return held
  const server = await read()
  const going = here.flatMap((o) => wouldGo(o, server))
  // Said before they are there: a stop in between leaves no file that is told as something else.
  if (server === null && going.length > 0) {
    const state = readMoveState(h.dir)
    saveMoveState(h.dir, { ...state, copies: [...new Set([...(state.copies ?? []), ...going.map(asideName)])] })
  }
  keepAsides(h.dir, going)
  const state = readMoveState(h.dir)
  saveMoveState(h.dir, { ...state, unasked: Object.fromEntries(Object.entries(state.unasked ?? {}).filter(([o]) => !here.some((x) => x.origin === o))) })
  h.log('drafts_checked_with_server', { answered: server !== null, boxes: here.reduce((n, o) => n + Object.keys(o.words).length, 0), kept: going.length })
  return held.filter((o) => !here.includes(o))
}
