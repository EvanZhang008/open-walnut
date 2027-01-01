/**
 * One machine is one choice wherever hosts are listed for a person to pick from.
 * 2026-11-03: a Mac found in ~/.ssh/config (`studio-mac`, ssh) and the same Mac joined over
 * the host network (`Studio-MacBook`) were two rows in the session host picker, the
 * phone's launcher, transfers, the import projects and Settings. pickableHosts() is the
 * list; the last block keeps a new place that lists config.hosts from skipping the choice.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { joinedAliasOf, pickableHosts } from '../../../src/core/hosts/joined-twins.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

const ROOT = path.resolve(__dirname, '../../..')
const MAC = 'a'.repeat(64)
const hosts = {
  'studio-mac': { hostname: '10.20.30.40', discovered: true },
  'Studio-MacBook': { hostname: 'Studio-MacBook.walnut-net.invalid', label: 'Studio-MacBook', transport: 'net', endpoint: MAC },
  devbox: { hostname: 'dev.example.com' },
  old: { hostname: 'old.example.com', enabled: false },
}
const net = { enabled: true, where: { [MAC]: { self: ['10.20.30.40:62955'] } } }
/** A walk over config.hosts (entries, keys or values; `config.`, `cfg.`, `c.` or `this.config.`, optional chaining too). */
const WALKS = /Object\.(?:entries|keys|values)\((?:\(?(?:config|cfg|c|this\.config)\??\.|\(await getConfig\(\)\)\??\.)?hosts(?:Cfg)?\b/

describe('pickableHosts', () => {
  it('lists each machine once and leaves out a host that is off', () => {
    expect(pickableHosts(hosts, net, {}).map(([a]) => a)).toEqual(['Studio-MacBook', 'devbox'])
  })

  it('leaves out a task\'s own pod and a pod backend\'s controller, awake or asleep: no list of machines shows one', async () => {
    const rows = {
      devbox: { hostname: 'dev.example.com' },
      'pod-t1': { hostname: 'pod-t1.walnut-net.invalid', transport: 'net', endpoint: 'b'.repeat(64), pod: { backend: 'east', task: 't1' } },
      'pod-t2': { hostname: 'pod-t2.walnut-net.invalid', transport: 'net', endpoint: 'c'.repeat(64), enabled: false, pod: { backend: 'east', task: 't2' } },
      'k8s-pods': { hostname: 'k8s-pods.walnut-net.invalid', transport: 'net', endpoint: 'd'.repeat(64), pod: { backend: 'east', controller: true } },
    }
    expect(pickableHosts(rows, net, {}).map(([a]) => a)).toEqual(['devbox'])
    const { listStatusHosts, podStatusHosts, buildHostStatus } = await import('../../../src/core/hosts/host-status.js')
    expect(listStatusHosts({ hosts: rows } as never).map((h) => h.key)).toEqual(['devbox'])
    // Its session still reads its status, marked, while it is awake.
    expect(podStatusHosts({ hosts: rows } as never).map((h) => h.key)).toEqual(['pod-t1', 'k8s-pods'])
    const state = { host: 'pod-t1', connected: true, phase: 'connected', phaseElapsedMs: 0, connectElapsedMs: 0 } as never
    expect(buildHostStatus('pod-t1', rows['pod-t1'], state).pod).toBe(true)
    expect(buildHostStatus('devbox', rows.devbox, state).pod).toBeUndefined()
  })

  it('with no joined machine, every enabled row', () => {
    expect(pickableHosts(hosts, undefined, {}).map(([a]) => a)).toEqual(['studio-mac', 'Studio-MacBook', 'devbox'])
  })

  it('leaves out the leading machine\'s own row when the config it came from is given, and only with the experiment on', async () => {
    const rows = { devbox: { hostname: 'dev.example.com' }, 'cloud-box': { hostname: 'cloud.example.com' } }
    const ask = (config: Record<string, unknown>) => pickableHosts(rows, undefined, { hosts: rows, ...config }).map(([a]) => a)
    await asMachine('machine-b', () => {
      expect(ask(OWN_ROW_ON)).toEqual(['devbox'])
      expect(ask({ ...OWN_ROW_ON, experimental: { switchable_leader: false } })).toEqual(['devbox', 'cloud-box'])
      expect(pickableHosts(rows, undefined, {}).map(([a]) => a)).toEqual(['devbox', 'cloud-box'])
    })
    await asMachine('machine-a', () => { expect(ask(OWN_ROW_ON)).toEqual(['devbox', 'cloud-box']) })
  })

  it('a folder used on the found row is read as the joined machine\'s', () => {
    const asJoined = joinedAliasOf(hosts, net)
    expect([asJoined('studio-mac'), asJoined('devbox'), asJoined(null), asJoined('gone')]).toEqual(['Studio-MacBook', 'devbox', null, 'gone'])
  })
})

/** Source files under `dir` (no tests, no generated output). */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : sources(p)
    return /\.tsx?$/.test(e.name) ? [p] : []
  })
}

describe('the class: every list of hosts to pick from goes through pickableHosts', () => {
  // Files that walk config.hosts for something other than a person's choice, with why.
  const NOT_A_CHOICE: Record<string, string> = {
    'src/core/hosts/joined-twins.ts': 'the one place',
    'src/core/leader/switch/switch-link.ts': 'a switch\'s begin refusal checks the standby host is a configured row, not a host picker',
    'src/core/leader/switch/witness-transport.ts': 'matches the host a witness names (an alias, or a machine id) against the rows, not a host picker',
    'src/core/hosts/ssh-cert-expiry-alert.ts': 'reads the SSH certificate of every SSH row',
    'src/core/human-inbox/credential-ask.ts': 'matches every existing alias or label in a renewal sentence, not a host picker',
    'src/core/human-inbox/sign-in-refresh.ts': 'every machine name a sentence may hold, so no machine gets another one\'s login step, not a host picker',
    'src/core/diagnostics/local-probes.ts': 'a count for diagnostics',
    'src/core/hosts/cloud-box-host.ts': 'finds the cloud box row',
    'src/core/hosts/shared-marks.ts': 'the row names a hand-written shared_hosts may mean, a hidden twin too, not a host picker',
    'src/core/hosts/shared-host.ts': 'every name of a machine other people use, a hidden twin too, not a host picker',
    'src/core/hosts/host-status.ts': 'connection state of every row (Settings hides the twin itself)',
    'src/core/net/net-rows.ts': 'the joined rows themselves',
    'src/core/observability/bug-report.ts': 'a bug report lists every row as it is',
    'src/core/plugins/plugin-hosts.ts': 'a plugin reads the configured rows',
    'src/core/replication/search-replica.ts': 'a change key of the keep settings',
    'src/core/routines/clock-placement.ts': 'which hosts may run a clock',
    'src/core/self-repair/host-fix-record.ts': 'disabled rows',
    'src/core/sessions/external-session-import.ts': 'the import scan (drops twins itself)',
    'src/core/transfer/in-task.ts': 'checks a named target exists',
    'src/core/usage/session-budget.ts': 'budgets of every host',
    'src/web/routes/browser-pair.ts': 'browser pairing per host',
    'src/web/routes/console-v1.ts': "the phone's copy of the settings (drops twins itself)",
    'src/web/routes/files-locate.ts': 'searches the other hosts for a file',
    'src/web/routes/hosts-net.ts': 'the joined rows themselves',
    'src/web/system-health-daemons.ts': 'daemon status of every row, for system:health',
    'src/web/server.ts': 'warms and checks every row',
    'src/web/terminal/dtach-lifecycle.ts': 'terminal upkeep on every row',
    'src/web/routes/host-servers.ts': 'every row a server may run on: a server on the found row must stay visible to stop it',
    'src/core/host-server/index.ts': 'reconciles every row a server may run on',
    'src/core/session-service-preview.ts': 'matches a preview URL against every row and the names their machines give, not a host picker',
    'src/core/routines/executors/claude-code.ts': 'names the configured hosts in an error',
    'src/core/expose/placement.ts': 'only always-on hosts matched by hostname, which a joined row (*.walnut-net.invalid) never is',
    'src/core/hosts/host-connect-action.ts': 'reconnects the rows that failed',
    'src/core/net/net-mac.ts': 'the joined rows themselves',
    'src/core/net/net-hosts.ts': 'which rows and fields a config write keeps, not a host picker',
    'src/core/session-projection.ts': 'labels by alias',
    'src/core/companion-sessions.ts': 'labels by alias',
    'src/core/sessions/host-lost.ts': 'counts whether any other row answers (this machine may be the one offline)',
    'src/core/config-manager.ts': 'the rows themselves',
    'src/commands/ephemeral-snapshot.ts': "turns off every row's tunnel in a test copy",
    'src/core/sessions/mobile-launch.ts': 'the reserved-alias check (its list is pickableHosts)',
    'src/core/hosts/known-host.ts': 'a cache key of the rows\' names, not a list to pick from',
    'src/core/hosts/found-host-alert.ts': 'the rows a connect failure may name (a found host the person said Connect to), without this machine\'s own row: no list to pick from',
    'src/core/hosts/this-machine-row.ts': 'leaves the leading machine\'s own row out of a walk over config.hosts: the rows themselves, not a list to pick from',
    'src/core/hosts/found-hosts.ts': 'merges the ~/.ssh/config rows into config.hosts: the rows themselves',
    'src/core/hosts/new-host-keep.ts': 'which copies a config write gives a new row: the rows themselves',
    'src/core/hosts/found-host-offer.ts': 'which found hosts may be asked about at all; the twin match needs the network, and Home reads it live (GET /api/hosts/net twins)',
    'src/core/artifacts/unify/refs.ts': "re-points every row's notes_exclude when the notes move: the rows themselves",
    'src/core/replication/config-allowlist.ts': 'each row\'s own engine settings (hosts.<name>.engines) into the copy\'s host_engines row, by key: the rows themselves, not a list to pick from',
    'src/providers/service-launcher-flag.ts': 'the rows with a one-service offer choice of their own (hosts.<name>.service_offer), by key, matched by machine id: the rows themselves, not a list to pick from',
    'src/core/session-channel/switch.ts': 'the rows the leader turned on to run their own sessions (hosts.<name>.runs_sessions), by key: the rows themselves, not a list to pick from',
    'src/core/session-channel/leader-issue.ts': 'the configured rows a door credential may be issued to or revoked from: every enabled row, a joined twin included, not a list to pick from',
    'src/commands/demo-ssh-masters.ts': "the Demo's stop ends the SSH masters of every SSH row its data dir holds: a teardown, not a choice",
    'src/core/pods/config-change.ts': 'which rows changed between two readings of the config: a comparison, not a list to pick from',
    'src/core/pods/manager.ts': 'the rows left by deleted pods, by their pod mark, to remove them: a cleanup, not a list to pick from',
    'src/web/routes/leader-hosts.ts': "each configured row's role for the main Walnut (main, standby copy), by key: the rows themselves, not a list to pick from",
  }

  it('a file that walks config.hosts either uses pickableHosts or says why it is no choice', () => {
    const offenders: string[] = []
    for (const file of sources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      // A file that also uses pickableHosts still walks the rows somewhere else: it says why too.
      if (!WALKS.test(fs.readFileSync(file, 'utf8')) || NOT_A_CHOICE[rel]) continue
      offenders.push(rel)
    }
    // A new one: list hosts for a choice with pickableHosts(hosts, config.net, config), or add it above with why.
    expect(offenders).toEqual([])
  })
})
