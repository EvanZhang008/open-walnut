/**
 * The file of the starts this companion owes (starts-owed.ts): `cache/journal/starts-owed.json`. What is in it is
 * somebody's words, so nothing is written over what could not be read:
 *   - a file that cannot be read just now (an I/O error) is asked for again, and nothing is written meanwhile;
 *   - one whose content is bad, or of a newer version, is copied aside, and every whole start in it is still owed.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { companionJournalDir } from '../companion-journal.js'
import { writeJsonFile, writeTextFile } from '../../utils/fs.js'
import { log } from '../../logging/index.js'
import type { OwedStart } from './starts-owed.js'

const owedFile = (): string => path.join(companionJournalDir(), 'starts-owed.json')

const isOwed = (s: unknown): s is OwedStart => {
  const o = s as Partial<OwedStart> | null
  return !!o && typeof o === 'object' && typeof o.taskId === 'string' && typeof o.opId === 'string' && typeof o.at === 'number' && !!o.body && typeof o.body === 'object' && !!o.by && typeof o.by === 'object'
}

/** The whole objects of a list in a text that is no whole JSON: one cut in the middle keeps those before the cut. */
function wholeObjects(text: string): unknown[] {
  const out: unknown[] = []
  let depth = 0, from = -1, quoted = false
  for (let i = text.indexOf('['); i >= 0 && i < text.length; i++) {
    const c = text[i]
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue }
    if (c === '"') quoted = true
    else if (c === '{' && depth++ === 0) from = i
    else if (c === '}' && depth > 0 && --depth === 0) { try { out.push(JSON.parse(text.slice(from, i + 1))) } catch { /* not one of them */ } }
  }
  return out
}

/** The starts on the disk. Throws when they cannot be read, or kept aside, just now. */
export async function readOwed(): Promise<OwedStart[]> {
  const file = owedFile()
  let text: string
  try { text = await fs.readFile(file, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  let why = ''
  let rows: unknown[] = []
  try {
    const all = JSON.parse(text) as { v?: unknown; starts?: unknown } | null
    rows = Array.isArray(all?.starts) ? all.starts : []
    if (all?.v !== 1 || !Array.isArray(all.starts)) why = `its version is ${String(all?.v)}`
    else if (!rows.every(isOwed)) why = 'a start in it is not one this version knows'
  } catch (err) {
    rows = wholeObjects(text)
    why = err instanceof Error ? err.message : String(err)
  }
  const starts = rows.filter(isOwed)
  if (why) {
    const aside = `${file}.unread-${Date.now()}`
    await writeTextFile(aside, text)
    log.leader.error('companion: starts it owes could not all be read; the file is kept aside', { file, aside, read: starts.length, error: why })
    await writeOwed(starts)
  }
  return starts
}

export async function writeOwed(starts: readonly OwedStart[]): Promise<void> {
  await writeJsonFile(owedFile(), { v: 1, starts }, { mode: 0o600, durable: true })
}
