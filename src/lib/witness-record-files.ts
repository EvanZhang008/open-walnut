/**
 * Where a machine keeps the witness records of a Walnut (src/core/leader/switch/local-witnesses.ts): one directory per
 * witness under `<witness root>/<walnut id>/`, its record in WITNESS_RECORD_FILE. No imports beyond node: a host's
 * service looks with the experiment `switchable_leader` off (replica/leader-door.ts, replica/front.ts), and a machine
 * that keeps no record of this Walnut loads nothing of the permit to learn that.
 */
import fs from 'node:fs'
import path from 'node:path'

/** A witness's record file in its directory. */
export const WITNESS_RECORD_FILE = 'permit-record.json'
/** The switch notes kept beside it (core/leader/switch/local-witnesses.ts serveSwitchNote). */
export const WITNESS_NOTES_FILE = 'switch-notes.json'

/** The witnesses of `walnutId` whose record file is under `root` (a file check only: a record never taken counts too). */
export function witnessRecordFilesHere(root: string, walnutId: string): string[] {
  let names: string[] = []
  try { names = fs.readdirSync(path.join(root, walnutId)).filter((n) => !n.startsWith('.')) } catch { return [] }
  return names.filter((n) => fs.existsSync(path.join(root, walnutId, n, WITNESS_RECORD_FILE)))
}
