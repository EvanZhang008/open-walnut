/**
 * Test stand-ins for "this machine is the leader whose own host row a switch left in its config" (leader/switch/own-host-row.ts):
 * a leader_switch section naming two machines (machine-b with host_key `cloud-box`), and this process's machine id from a file
 * (WALNUT_MACHINE_ID_FILE, as a rehearsal gives it). Machine and host names are neutral stand-ins.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const OWN_ROW_LEADER_SWITCH = {
  witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w2', dir: '/w/2' }, { id: 'w3', dir: '/w/3' }],
  machines: [
    { id: 'machine-a', home: '/a/home', standby_dir: '/a/standby', port: 4950, host_key: 'home-pc' },
    { id: 'machine-b', home: '/b/home', standby_dir: '/b/standby', port: 4951, host_key: 'cloud-box' },
  ],
}

/** Config keys that make `cloud-box` machine-b's own row (with the experiment on) when this machine's id is machine-b. */
export const OWN_ROW_ON = { experimental: { switchable_leader: true }, leader_switch: OWN_ROW_LEADER_SWITCH }

/** This process reads its machine id as `id` from now on; the returned function puts the earlier one back and removes the file. */
export function useMachineId(id: string): { set(next: string): void; restore(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-row-id-'))
  const file = path.join(dir, 'machine-id')
  fs.writeFileSync(file, `${id}\n`)
  const before = process.env.WALNUT_MACHINE_ID_FILE
  process.env.WALNUT_MACHINE_ID_FILE = file
  return {
    set: (next) => fs.writeFileSync(file, `${next}\n`),
    restore: () => {
      if (before === undefined) delete process.env.WALNUT_MACHINE_ID_FILE
      else process.env.WALNUT_MACHINE_ID_FILE = before
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Runs `run` as machine `id`. */
export async function asMachine<T>(id: string, run: () => Promise<T> | T): Promise<T> {
  const m = useMachineId(id)
  try { return await run() } finally { m.restore() }
}
