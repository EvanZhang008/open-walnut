/**
 * The record of a setup made from Settings (setup-run.ts): which host keeps the standby copy, when the settings were
 * saved, and how the witnesses' setup went after the restart. Beside the switch's other records of this machine
 * (`local/leader-switch/`, never in a standby batch); one file, written whole.
 */
import fs from 'node:fs'
import path from 'node:path'
import { switchDir, writeDurableJson } from './records.js'

export interface SetupInitResult { witness: string; ok: boolean; made?: boolean; joined?: boolean; error?: string }

export interface SetupRecord {
  v: 1
  /** The hosts alias of the standby host. */
  host: string
  /** Its machine id. */
  machine: string
  /** When the settings were written (this server's clock). */
  savedAt: number
  /** The witnesses as picked: id and where (a host's alias, or `companion`). */
  witnesses: Array<{ id: string; at: string }>
  /** When a setup of the witnesses last began (written before it sends anything): from then on one may have been made. */
  initStartedAt?: number
  /** The last setup of the witnesses after the restart. */
  init?: { at: number; ok: boolean; results: SetupInitResult[]; why?: string }
}

export function setupRecordFile(home: string): string {
  return path.join(switchDir(home), 'setup.json')
}

export function readSetupRecord(home: string): SetupRecord | null {
  let text: string
  try { text = fs.readFileSync(setupRecordFile(home), 'utf8') } catch { return null }
  try {
    const r = JSON.parse(text) as SetupRecord
    return r && r.v === 1 && typeof r.host === 'string' && typeof r.savedAt === 'number' && Array.isArray(r.witnesses) ? r : null
  } catch { return null }
}

/** The record gone (an undo, or a save whose sections were not written). */
export function removeSetupRecord(home: string): void {
  fs.rmSync(setupRecordFile(home), { force: true })
}

export function writeSetupRecord(home: string, r: SetupRecord): void {
  fs.mkdirSync(switchDir(home), { recursive: true, mode: 0o700 })
  writeDurableJson(setupRecordFile(home), r)
}
