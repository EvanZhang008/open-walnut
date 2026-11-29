/**
 * A fork is the session it names for itself (`--session-id`), never the one it resumes, in every
 * check that tells a session's CLI by its command line (2026-11-29). Walnut gives every fork its id
 * (a lane, a side thread, a rewind, a move: `--resume <parent> --fork-session --session-id <own>`),
 * and Claude Code writes the fork's transcript (and its init line) only with its first stdin line.
 * Before, each check below left every fork out, so an idle fork had no owner record, no journal line
 * naming it and no process match: another daemon's start of the same id ran a second CLI, and its
 * own daemon refused an automatic stop of it (`not_journaled`) until a restart backfilled the
 * journal. A move whose fork start lost its answer could then not be stopped through its owner, and
 * the move waited on it (tests/providers/daemon-cli-owner-twins-e2e.test.ts, both on real daemons).
 *
 * The guard at the end fails on a new check of that shape: one that answers "no session" for any
 * command line holding `--fork-session`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createCliOwner } from '../../src/providers/cli-owner-core.js'
import { argvNamesSession } from '../../src/providers/daemon-core.js'
import { createDaemonSpawnJournal } from '../../src/providers/daemon-spawn-journal.js'

const PARENT = 'aaaaaaaa-1111-4111-8111-111111111111'
const OWN = 'bbbbbbbb-2222-4222-8222-222222222222'

const owner = createCliOwner({
  fs, path, dir: '/nonexistent/cli-owners', configDir: '/nonexistent/.claude', platform: 'linux',
  self: { pid: 1, startTime: null, instance: 'x' }, now: () => 0, log: () => {},
  isAlive: () => false, startTimeOf: async () => null, exec: async () => null, nonce: () => 'n',
})
const journal = createDaemonSpawnJournal({
  daemonEnv: { WALNUT_SPAWN_JOURNAL: '/nonexistent/spawn-journal.jsonl' } as never,
  HOME_DIR: '/nonexistent', STREAMS_DIR: '/nonexistent/streams', ISOLATED_FOR: () => '',
  walnutScope: {} as never, hostServers: { walnutOf: () => undefined, dataDirs: () => [] },
})

/** Each command line, and the session id every check must give it (null: none). */
const CASES: Array<[string, string[], string | null]> = [
  ['a resume', ['claude', '-p', '--resume', PARENT], PARENT],
  ['a named new session', ['claude', '-p', '--session-id', OWN], OWN],
  ['a fork that names its id', ['claude', '-p', '--resume', PARENT, '--fork-session', '--session-id', OWN], OWN],
  ['a fork naming its id first', ['claude', '-p', '--session-id', OWN, '--fork-session', '--resume', PARENT], OWN],
  ['a fork with a rewind cut', ['claude', '-p', '--resume', PARENT, '--fork-session', '--session-id', OWN, '--resume-session-at', 'u-1'], OWN],
  ['a fork that names no id', ['claude', '-p', '--resume', PARENT, '--fork-session'], null],
  ['an unnamed new session', ['claude', '-p'], null],
]

describe('a fork is the session it names for itself', () => {
  for (const [what, args, want] of CASES) {
    it(`${what}: the owner record, the spawn journal and the process check agree`, () => {
      expect(owner.transcriptIdOf(args)).toBe(want)
      expect(journal.namedSessionId(args) ?? null).toBe(want)
      const argv = args.join(' ')
      for (const sid of [PARENT, OWN]) expect(argvNamesSession(argv, sid), sid).toBe(sid === want)
    })
  }

  it('the journal line of a fork is a fork of its parent', () => {
    expect(journal.spawnInfoFor(['claude', '-p', '--resume', PARENT, '--fork-session', '--session-id', OWN], '/w', false, null)).toMatchObject({ kind: 'fork', parent: PARENT })
  })
})

describe('no check treats every fork as no session (guard)', () => {
  it('no source answers null, false or undefined for any command line holding --fork-session', () => {
    const root = path.resolve(__dirname, '../../src')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(e.name)) files.push(p)
      }
    }
    walk(root)
    // `if (... includes('--fork-session')) return null|false|undefined` and `includes('--fork-session') ? null|false|undefined`.
    const shape = /fork-session['"`]\)\)?\s*(?:\)\s*)?(?:return\s+|\?\s*)(?:null|false|undefined)\b/
    const hits = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (shape.test(line) ? [`${path.relative(root, f)}:${i + 1}: ${line.trim()}`] : [])))
    expect(hits, 'a fork names its own id with --session-id: read it (cli-owner-core.ts transcriptIdOf)').toEqual([])
  })
})
