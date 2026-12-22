/**
 * Saved-shape output of a Mac, for the tests of the Mac rehearsal (nothing here was read from a real Mac: these are the
 * formats macOS prints, written from its manual pages; design/mac-step-commands.md lists what only the first read-only dry run
 * on the Mac shows: the exact lstart text, lsof -F, the CPU line of top, vm_stat's page size).
 */
export const GIB = 1024 ** 3

export interface GateSpec {
  os?: string; arch?: string; ncpu?: number; load?: number; freePages?: number; pressure?: number; idle?: number; diskKb?: number
  hold?: string | null
  /** The hold file's line count (gate.sh `holdlines`): default the hold text's own; null leaves the section out (an older gate). */
  holdLines?: number | null
  night?: boolean; hour?: number; clt?: boolean; tools?: Record<string, boolean>; hostkey?: number; agentKeys?: number
  home?: string; uid?: number; rootExists?: boolean; listeners?: string; ps?: string; comm?: string; launchctl?: string; launchagents?: string
  pwlease?: string; simlock?: string; paths?: string
  /** The reach part: `rc <exit>` then ssh's last line; null leaves the part out (a gate from before it). */
  reach?: string | null
  /** The ephemeral part: the Mac's first and last port, one a line; null leaves the part out (a gate from before it). */
  ephemeral?: string | null
  /** The gate's own shell pid (`$$`); absent leaves the part out (a gate from before it). */
  self?: number
  /** The run root the gate was given (`ROOT`); absent leaves the part out (a gate from before it). */
  root?: string
  /** The last line of the Mac's deploy-queue runner.log; absent leaves the part out (a gate from before it). */
  runner?: string
  /** The gate's own clock (`now_ms`, epoch ms); default is a fixed time in 2026-12. */
  nowMs?: number
  /**
   * The tz part (`date +%z`, then the zone /etc/localtime names); default UTC (a gate of today's gate.sh: a run refuses one without a
   * zone, mac-clock.ts gateClockRefusal); null leaves the part out (a gate from before it).
   */
  tz?: string | null
  /** The end marker, gate.sh's last section; false leaves it out (a cut output). */
  end?: boolean
}

export const PS_PROD = [
  '  101     1 Thu Dec  3 08:00:00 2026   501 ??       /Users/sam/.local/share/open-walnut/daemon/versions/aaa111/daemon --service',
  '  102   101 Thu Dec  3 08:00:05 2026   501 ??       /Users/sam/.local/share/open-walnut/net/bin/walnut-net serve',
  '  110     1 Thu Dec  3 08:01:00 2026   501 ??       /Applications/Walnut.app/Contents/MacOS/walnut-server --port 3456',
  '  200   101 Thu Dec  4 09:00:00 2026   501 ??       /Users/sam/.local/share/open-walnut/daemon/versions/aaa111/claude --resume x',
  '  300     1 Thu Dec  4 10:00:00 2026   501 ttys001  /usr/bin/vim notes.txt',
].join('\n')

export function gateText(g: GateSpec = {}): string {
  const free = g.freePages ?? 400000
  return [
    '@@ uname', `${g.os ?? 'Darwin'} ${g.arch ?? 'arm64'}`,
    '@@ ncpu', String(g.ncpu ?? 14),
    '@@ loadavg', `{ ${(g.load ?? 3.5).toFixed(2)} 3.00 2.80 }`,
    '@@ vm_stat', `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: ${free}.\nPages active: 500000.\nPages inactive: ${g.freePages === undefined ? 300000 : 1000}.\nPages speculative: ${g.freePages === undefined ? 20000 : 100}.`,
    '@@ pressure', String(g.pressure ?? 1),
    '@@ cpu', `CPU usage: 4.10% user, 3.20% sys, ${(g.idle ?? 92.7).toFixed(2)}% idle`,
    '@@ df', `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 971350180 400000000 ${g.diskKb ?? 300000000} 58% /System/Volumes/Data`,
    '@@ hold', g.hold === undefined || g.hold === null ? 'no' : `yes\n${g.hold.split('\n')[0]}`,
    ...(g.hold === undefined || g.hold === null || g.holdLines === null ? [] : ['@@ holdlines', String(g.holdLines ?? g.hold.split('\n').length)]),
    '@@ night', g.night ? 'yes' : 'no',
    '@@ hour', String(g.hour ?? 14),
    '@@ clt', g.clt === false ? 'none' : '/Library/Developer/CommandLineTools',
    '@@ tools', ['codesign', 'sandbox-exec', 'ssh', 'tar', 'lsof', 'shasum', 'caffeinate', 'perl'].map((t) => `${t}=${g.tools?.[t] === false ? 'no' : 'yes'}`).join('\n'),
    '@@ ssh', 'hostname clouddev.example.test\nuser sam\nport 22',
    '@@ hostkey', String(g.hostkey ?? 1),
    ...(g.reach === null ? [] : ['@@ reach', g.reach ?? 'rc 0']),
    '@@ sshagent', String(g.agentKeys ?? 1),
    '@@ home', g.home ?? '/Users/sam',
    '@@ user', 'sam',
    '@@ uid', String(g.uid ?? 501),
    '@@ root_exists', g.rootExists ? 'yes' : 'no',
    ...(g.root === undefined ? [] : ['@@ root', g.root]),
    ...(g.runner === undefined ? [] : ['@@ runner', g.runner]),
    ...(g.tz === null ? [] : ['@@ tz', g.tz ?? '+0000\n/var/db/timezone/zoneinfo/UTC']),
    '@@ now_ms', String(g.nowMs ?? 1796391230591),
    ...(g.self === undefined ? [] : ['@@ self', String(g.self)]),
    ...(g.ephemeral === null ? [] : ['@@ ephemeral', g.ephemeral ?? '49152\n65535']),
    '@@ listeners', g.listeners ?? 'p110\nn127.0.0.1:3456\nn*:3457\np101\nn127.0.0.1:50123',
    '@@ ps', g.ps ?? PS_PROD,
    '@@ comm', g.comm ?? '101 /Users/sam/.local/share/open-walnut/daemon/versions/aaa111/daemon\n110 /Applications/Walnut.app/Contents/MacOS/walnut-server\n300 /usr/bin/vim',
    '@@ launchctl', g.launchctl ?? '501\t0\tcom.openwalnut.daemon\n-\t0\tcom.apple.example',
    '@@ launchagents', g.launchagents ?? 'total 8\n-rw-r--r--  1 sam  staff  500 Dec  1 09:00 com.openwalnut.daemon.plist',
    '@@ paths', g.paths ?? '',
    '@@ pwlease', g.pwlease ?? '',
    '@@ simlock', g.simlock ?? '',
    '@@ fw', 'Firewall is disabled. (State = 0)',
    ...(g.end === false ? [] : ['@@ end', 'complete']),
  ].join('\n') + '\n'
}
