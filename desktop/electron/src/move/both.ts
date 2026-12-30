/**
 * What two apps know of each other (pure; tests/desktop/electron-both-ways.test.ts). Words go from the
 * Swift app to this one and back, any number of times, and each app has a record of what it took in
 * (record.ts). Read together the two records say what no time does:
 *
 *   it had this from us, or we from it, and holds it no more   it was sent, cleared or typed over there
 *   it holds this, and got it from us, and we hold it no more  the same happened here
 *
 * An entry with a time of its own (a draft) goes by the times, and the records only say whether the words that
 * go are an earlier state of what stays, or words the other app never saw, which become a file.
 */
import { decode, type Encoded } from './codec'
import type { Line } from './entries'
import { versionOf } from './entries'
import { asideOf, contentOf, draftOfBase, FILE_DRAFTS, isDraft, isList, isTimes, isWords, laterRecord, parse, recordId, stampKey, STASH, timesIn, type Aside, type Both } from './plan'
import type { MoveRecord } from './record'

export interface Sides {
  mine: MoveRecord
  /** The other app's record as it was when its export was written; null: it keeps none. */
  theirs: MoveRecord | null
  /** The mark of the last batch in the other app's store (page.ts). Null: that store never took anything in, or is another one than it was. */
  mark: string | null
}

/** The version of an entry's end, so that it ends once: the same words typed again after it stay. */
export const endOf = (version: string): string => versionOf(`ended ${version}`)

/**
 * What this app's own last file has and its store does not, with no later time there to say why: a power cut took
 * it, or it was sent in the last moments before that. Taken for sent, the first is gone from both apps, so it
 * counts as lost: it comes in again if the other app has it, and is a file if not (steps.ts).
 */
export function takenBack(file: Line[], here: Line[]): { versions: string[]; asides: Aside[] } {
  const out = { versions: [] as string[], asides: [] as Aside[] }
  // Always so in the Swift app, where a kept picture could not even be read: there is no File there.
  if (file.length === 0) return out
  const locals = (lines: Line[]): Line[] => lines.filter((l) => l.kind === 'local')
  const times = (lines: Line[]): Record<string, number> => timesIn(locals(lines).filter((l) => isTimes(String(l.key))).map((l) => String(l.value)))
  const [was, is] = [times(file), times(here)]
  const boxes = new Map(locals(here).map((l) => [String(l.key), l]))
  const held = new Set(here.flatMap((l) => [l.version, ...l.items]))
  const placeOf = (l: Line): string => (l.kind === 'record' ? recordId(l.name!, l.store!, l.key as Encoded) : String(l.key).startsWith(STASH) ? recordId(FILE_DRAFTS.name, FILE_DRAFTS.store, String(l.key).slice(STASH.length)) : String(l.key))
  const saved = (l: Line): unknown => (l.kind === 'record' ? decode(l.value as Encoded) : parse(String(l.value)))
  const files = new Map<string, unknown>()
  for (const l of here) if (l.kind === 'record' || String(l.key).startsWith(STASH)) files.set(placeOf(l), files.has(placeOf(l)) && laterRecord(files.get(placeOf(l)), saved(l)) === 'mine' ? files.get(placeOf(l)) : saved(l))
  for (const l of file) {
    const key = String(l.key)
    const text = l.kind === 'record' || (l.kind === 'local' && key.startsWith(STASH))
    if (held.has(l.version) || (!text && (l.kind !== 'local' || !isWords(key) || draftOfBase(key) !== undefined))) continue
    if (text) {
      const mine = files.get(placeOf(l))
      if (mine !== undefined && laterRecord(saved(l), mine) === 'old') continue
      out.versions.push(l.version)
      if (l.kind === 'local' || l.name === FILE_DRAFTS.name) out.asides.push(asideOf(key, saved(l), String(l.value)))
      continue
    }
    const box = stampKey(key)
    if ((is[box] ?? 0) > (was[box] ?? 0)) continue
    if (l.items.length === 0) { out.versions.push(l.version, ...l.bare); out.asides.push({ label: key, text: String(l.value) }); continue }
    const things = parse(String(l.value)) as unknown[]
    const now = parse(String(boxes.get(key)?.value ?? '[]'))
    const have = new Set((isList(now) ? now : []).map(contentOf))
    const gone = things.map((v, i) => i).filter((i) => !have.has(contentOf(things[i])))
    if (gone.length === 0) continue
    out.versions.push(l.version, ...gone.flatMap((i) => [l.items[i]!, ...(l.bare[i] ? [l.bare[i]!] : [])]))
    out.asides.push({ label: key, text: JSON.stringify(gone.map((i) => things[i])) })
  }
  return { ...out, asides: out.asides.filter((a) => a.text.trim() !== '') }
}

export function compare(all: Line[], here: Line[], { mine, theirs, mark }: Sides): { both: Both; versions: string[]; ends: string[] } {
  const both: Both = { had: [], hadRecords: [], seen: [], gone: [], goneRecords: [] }
  const versions: string[] = []
  const ends: string[] = []
  // A batch whose mark is not in that store may never have reached its disk.
  const unsure = new Set([...(theirs?.pending ?? [])].filter(([id]) => id !== mark).flatMap(([, p]) => p.versions))
  const theyHad = (v: string | undefined): boolean => v !== undefined && !theirs?.lost.has(v) && (mine.moved.has(v) || mine.tried.has(v) || (theirs !== null && theirs.moved.has(v) && !unsure.has(v)))
  // What a power cut took from here is not here, whatever the other app got from us before it; and a write nobody saw the end of may be gone the same way.
  // All they ever tried to write was in an export of this app, also when they did not live to record that it is there.
  const iHad = (v: string, bare?: string): boolean => theirs !== null && !mine.lost.has(v) && !(bare !== undefined && mine.lost.has(bare)) && (!mine.tried.has(v) || mine.moved.has(v)) && (theirs.moved.has(v) || theirs.tried.has(v) || theirs.lost.has(v))

  const local = (lines: Line[]): Map<string, Line> => new Map(lines.filter((l) => l.kind === 'local').map((l) => [String(l.key), l]))
  const timesOf = (m: Map<string, Line>): Record<string, number> => timesIn([...m.values()].filter((l) => isTimes(String(l.key))).map((l) => String(l.value)))
  const there = local(all)
  const theirTimes = timesOf(there)
  const myTimes = timesOf(local(here))
  const idOf = (l: Line): string => recordId(l.name!, l.store!, l.key as Encoded)
  const records = new Set(all.filter((l) => l.kind === 'record').map(idOf))
  const databases = new Set(all.filter((l) => l.kind === 'database').map((l) => l.name))
  const allRead = !all.some((l) => l.kind === 'unreadable')
  const listOf = (l: Line | undefined): Array<Record<string, unknown>> => { const v = parse(String(l?.value ?? '[]')); return isList(v) ? v : [] }

  /** Had there, gone there, and not ended here for it before. */
  const ended = (version: string): boolean => {
    if (mark === null || !theyHad(version) || mine.moved.has(endOf(version))) return false
    ends.push(endOf(version))
    return true
  }
  for (const m of here) {
    if (m.kind === 'record') {
      if (records.has(idOf(m)) || (m.name === FILE_DRAFTS.name && there.has(STASH + String(m.key)))) { if (theyHad(m.version)) both.hadRecords.push(idOf(m)) }
      else if (allRead && databases.has(m.name) && ended(m.version)) both.goneRecords.push(idOf(m))
      continue
    }
    const key = String(m.key)
    if (m.kind !== 'local' || !isWords(key) || draftOfBase(key) !== undefined) continue
    const its = there.get(key)
    if (!isDraft(key) && m.items.length > 0) {
      // Files beside words that are later than anything there are part of a new message.
      if (m.wordsAt > (theirTimes[stampKey(key)] ?? 0)) continue
      const held = new Set(listOf(its).map(contentOf))
      const things = listOf(m).map(contentOf).filter((c, i) => !held.has(c) && ended(theyHad(m.items[i]) ? m.items[i]! : m.bare[i] ?? m.items[i]!))
      if (things.length > 0) both.gone.push({ key, things })
    } else if (its !== undefined) {
      if (its.value !== m.value && theyHad(m.version)) both.had.push(key)
    } else if (isDraft(key)) {
      const at = theirTimes[key]
      const mineAt = myTimes[key]
      // Words with no time that were never there are what the person sees: no removal takes them.
      if (at !== undefined && at > (mineAt ?? 0) && (mineAt !== undefined || theyHad(m.version))) both.gone.push({ key, file: !theyHad(m.version) })
    } else if (key.startsWith(STASH) && records.has(recordId(FILE_DRAFTS.name, FILE_DRAFTS.store, key.slice(STASH.length)))) {
      if (theyHad(m.version)) both.had.push(key)
    } else if (ended(m.version)) both.gone.push({ key })
  }

  // The same in both is here: nothing has to be written for it, so no write that ends half way can leave that open.
  const held = new Set(theirs === null ? [] : here.flatMap((l) => [l.version, ...l.items]))
  for (const l of all) {
    const key = String(l.key)
    if (l.kind === 'local' && isTimes(key)) continue
    versions.push(...[l.version, ...l.items].filter((v) => held.has(v) && !mine.moved.has(v)))
    if (held.has(l.version)) continue
    // They had what is here, and hold this now: it came after, also when it was here once and a power cut took it.
    if (l.kind === 'local' ? both.had.includes(key) : l.kind === 'record' && both.hadRecords.includes(idOf(l))) continue
    if (l.kind === 'local' && isDraft(key) && theirTimes[stampKey(key)] !== undefined) { if (iHad(l.version)) both.seen.push(key) }
    // Of a list each thing for itself: the list as a whole says nothing of one that was lost.
    else if (l.items.length > 0) versions.push(...l.items.filter((v, i) => !mine.moved.has(v) && !held.has(v) && iHad(v, l.bare[i])))
    else if (!mine.moved.has(l.version) && iHad(l.version)) versions.push(l.version)
  }
  return { both, versions, ends }
}
