/**
 * The disk floor (scripts/lib/disk-floor.sh) for a recorder that runs in a script's own process
 * (a frame loop), which the shell wrapper cannot watch from outside. The floors and the words are
 * the wrapper's: this only asks it.
 *
 *   const why = diskFloorStart({ path: dir, needGb: 2, label: 'the window video' })  // null: room
 *   ...on each frame: const stop = diskFloorStop({ path: dir, label: 'the window video' })
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const FLOOR = fileURLToPath(new URL('./disk-floor.sh', import.meta.url))

function ask(args) {
  const r = spawnSync('bash', [FLOOR, ...args], { encoding: 'utf8' })
  return r.status === 75 ? (r.stderr || '').trim().split('\n').pop().replace(/^disk-floor: /, '') : null
}

/** Why a run may not start (too little room for its floor and its own needGb), or null. */
export function diskFloorStart({ path, needGb = 0, label }) {
  return ask(['--check', '--need-gb', String(needGb), '--label', label, '--path', path])
}

/** Why a running recorder must stop now (the disk under the stop floor), or null. */
export function diskFloorStop({ path, label }) {
  return ask(['--stop-check', '--label', label, '--path', path])
}
