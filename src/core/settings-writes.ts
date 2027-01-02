/**
 * Whose a setting is where the cloud companion is asked to change it: one rule for every route that does.
 *
 * It is decided by who reads the setting there. What the companion reads back from its own config.yaml (the
 * page it serves, its own sessions, its own hooks) it keeps, the primary there or not. What it takes from
 * its copy of the primary's settings only looked saved in its own file: it read back as changed while the
 * primary, and the companion itself, went on with the old value. That one is the primary's, and refused with
 * that reason, as every setting is on a host's own server (it writes no config.yaml of its own at all:
 * config-store.ts). A session on the companion's machine means the primary's settings whatever it names, and is
 * refused before any route (replica/companion-own-reads.ts).
 */
import { NeedsLeaderError } from './replication/needs-leader.js'
import { isFollower, isHostReplicaProgram } from './server-role.js'

/**
 * Every route file that writes the config, and for each of its routes who reads that setting on a companion:
 * `here`, its own file, or `primary`, the primary's copy or nobody there. `refuses: 'itself'`: the route
 * refuses on a follower by its own, older answer. A new one gets its row here (tests/web/settings-writes-guard.test.ts).
 */
export const SETTINGS_ROUTES = {
  'PUT /api/config': { file: 'config.ts', reads: 'here', why: 'the page this server serves reads GET /api/config, its own file; the settings in READ_FROM_PRIMARY are the exception' },
  'PUT /api/ordering': { file: 'ordering.ts', reads: 'here', why: 'the same page reads the order of its projects and its divider lines back from GET /api/ordering, its own file' },
  'PUT /api/v1/ordering/projects': { file: 'projects-v1.ts', reads: 'primary', why: 'the phone is given the order the primary pushed (GET /api/v1/ordering); no record of the companion\'s journal carries one' },
  'PUT /api/v1/config/ui': { file: 'console-v1.ts', reads: 'primary', why: 'the phone is given the primary\'s copy (GET /api/v1/config)' },
  'PATCH /api/hooks': { file: 'hooks.ts', reads: 'here', why: 'the sessions on this server\'s own machine run the hooks of its own file' },
  'PUT /api/v1/health-monitor/settings': { file: 'health-monitor-v1.ts', reads: 'primary', why: 'the health monitor runs on the primary alone' },
  '/api/favorites': { file: 'favorites.ts', reads: 'primary', refuses: 'itself', why: 'the lists are the primary\'s; the companion keeps a change of one in its own journal' },
  'PUT /api/v1/voice/settings': { file: 'voice-v1.ts', reads: 'primary', refuses: 'itself', why: 'how answers are read is kept on the primary' },
  '/api/time': { file: 'time.ts', reads: 'primary', refuses: 'itself', why: 'the time records are the primary\'s' },
  '/api/time/report': { file: 'time-report.ts', reads: 'primary', refuses: 'itself', why: 'the time records are the primary\'s' },
  '/api/time/timeline': { file: 'time-timeline.ts', reads: 'primary', refuses: 'itself', why: 'the time records are the primary\'s' },
  '/api/v1/vault': { file: 'vault-v1.ts', reads: 'primary', refuses: 'itself', why: 'the vault is the primary\'s' },
  '/api/auth': { file: 'auth.ts', reads: 'here', why: 'the sign-in keys of this server' },
  '/api/jev': { file: 'jev.ts', reads: 'here', why: 'the key of this server\'s own search provider' },
  '/api/stt': { file: 'stt.ts', reads: 'here', why: 'the speech engine installed on this machine' },
  '/api/expose': { file: 'expose.ts', reads: 'here', why: 'the public address of this machine' },
  'PUT /api/companion-build': { file: 'companion-build.ts', reads: 'here', why: 'the companion\'s updates, set from the primary' },
  '/api/test-host': { file: 'test-host-fixture.ts', reads: 'here', why: 'made-up machines for the tests alone' },
} as const satisfies Record<string, { file: string; reads: 'here' | 'primary'; why: string; refuses?: 'itself' }>

/** The routes that ask the rule below. */
type AskingRoute = { [K in keyof typeof SETTINGS_ROUTES]: (typeof SETTINGS_ROUTES)[K] extends { refuses: 'itself' } ? never : K }[keyof typeof SETTINGS_ROUTES]

/**
 * The settings of config.yaml that a companion reads from the primary's copy alone, so its own file's are read
 * by nobody: what the user lets it do in the primary's place, and how many sessions its machine may hold for it.
 */
export const READ_FROM_PRIMARY: readonly string[] = [
  'experimental.companion_own_machine', 'experimental.companion_starts_sessions', 'experimental.hosts_start_while_away', 'experimental.engine_direct', 'experimental.replica_takeover',
  'session_limits.__cloudbox__',
]

const at = (settings: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), settings)

/**
 * Throws where the setting `route` changes is not this server's to keep. `asked`: what the call writes, by
 * section, beside what is stored here; a page that saves a whole section back changes only what differs.
 */
export function refuseSettingsWriteHere(route: AskingRoute, asked?: { written: unknown; stored: unknown }): void {
  if (!isFollower()) return
  const primarys = isHostReplicaProgram() || SETTINGS_ROUTES[route].reads === 'primary'
    || (!!asked && READ_FROM_PRIMARY.some((p) => at(asked.written, p) !== undefined && at(asked.written, p) !== at(asked.stored, p)))
  if (primarys) throw new NeedsLeaderError('config_writes_need_mac', 'Changing this setting needs your Mac. Nothing was changed.')
}
