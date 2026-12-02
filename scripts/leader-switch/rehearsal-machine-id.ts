/**
 * One machine id per rehearsal machine, as a real machine has: the worlds name their machines `machine-a` (through
 * WALNUT_MACHINE_ID_FILE, which the servers read) while each daemon reports the 32-hex id it keeps under its HOME
 * (src/providers/machine-id-core.ts machineIdOf). A world that needs the two to agree (the setup from nothing, where this
 * computer finds its own host row by its machine id) writes one hex id to both before anything starts.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Machine } from './world.js'

/** The hex id of machine `m` in a world whose ids are lined up (the same for the same name). */
export function hexMachineId(m: Pick<Machine, 'id'>): string {
  return crypto.createHash('sha256').update(`rehearsal:${m.id}`).digest('hex').slice(0, 32)
}

/** Write it where the daemon reads its id and where the servers do (the machine's id file). Returns it. */
export function lineUpMachineId(m: Machine): string {
  const id = hexMachineId(m)
  const dir = path.join(m.dir, '.local', 'state', 'open-walnut')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir, 'machine-id'), `${id}\n`, { mode: 0o600 })
  fs.writeFileSync(m.idFile, `${id}\n`)
  return id
}
