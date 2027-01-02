/**
 * Class guard, the server half: every feature that does work ON a host takes a route
 * there whatever the connection; no feature may depend on the connection type.
 * 2026-11-18: after two hosts moved from SSH to the host network, the terminal, the
 * web preview, the embedded editor and plugin jobs each still assumed SSH somewhere.
 *
 *   1. Every kind of daemon link (daemon-update-paths.ts DAEMON_LINK_KINDS, read at
 *      run time) is classified here; each remote kind runs a port forward (web preview,
 *      embedded editor), a script and a checked upload (host server, plugin jobs) on a
 *      real DaemonConnection: over ssh exactly where the host has an SSH route, else
 *      over the daemon link, and never refused for its kind.
 *   2. Every config kind (each `transport` the source names, with and without
 *      `cloud_box`) gets a terminal route (terminal-every-host-kind.test.ts holds the
 *      spawn half), a preview target for a URL naming it, and a status frame that names
 *      its route, so what only SSH can do (VS Code desktop) says why there.
 *   3. Source ratchet: every file that branches on the connection kind is listed with
 *      why that branch is fine. A new branch fails until someone decides it gives every
 *      kind the feature (or says why it cannot, in the UI).
 * The UI half (nothing hides silently) is tests/web/host-feature-every-connection.test.ts.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const linkRuns = vi.hoisted(() => [] as string[])
vi.mock('../../../src/providers/daemon-net-update-io.js', () => ({
  createNetUpdateIo: () => ({ run: async (script: string) => { linkRuns.push(script); return '' } }),
}))
const partWrites = vi.hoisted(() => [] as string[])
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/transfer/daemon-transfer-client.js')>()),
  writeFileInParts: async (_host: string, p: string, data: Buffer) => {
    partWrites.push(p)
    const { createHash } = await import('node:crypto')
    return { done: true, sha256: createHash('sha256').update(data).digest('hex') }
  },
}))

import { DaemonConnection } from '../../../src/providers/daemon-connection.js'
import { DAEMON_LINK_KINDS, type DaemonLinkKind } from '../../../src/providers/daemon-update-paths.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../../src/core/hosts/cloud-box-host.js'
import { HOST_TRANSPORT_WORDS, doorOnlySentence, reachedOnlyThroughDoor } from '../../../src/core/hosts/host-transports.js'
import { TERMINAL_ROUTE_BY_TRANSPORT, hostHasSshRoute, hostRouteFields, hostTerminalNow, terminalRouteKind } from '../../../src/core/hosts/host-status.js'
import { resolveServiceTarget } from '../../../src/core/session-service-preview.js'
import { createLeaderSide } from '../../../src/core/session-channel/leader-side.js'
import { SESSION_LINK_KINDS, type ChannelSocket, type SessionLinkKind } from '../../../src/core/session-channel/leader-links.js'

const ROOT = path.resolve(__dirname, '../../..')

/** How each link kind runs the host features below; a new kind fails until it is named here. */
const LINK_KIND_FEATURES: Record<DaemonLinkKind, { remote: boolean; why: string }> = {
  local: { remote: false, why: 'this machine: its services, scripts and files are here, no forward or upload needed' },
  ssh: { remote: true, why: 'ssh -L, ssh sh -s and the marked upload over the host\'s ssh' },
  net: { remote: true, why: 'port streams, exec and checked parts over the daemon link' },
  'cloud-tunnel': { remote: true, why: 'the same daemon link, through the companion\'s tunnel (frames pass verbatim)' },
  'direct-url': { remote: false, why: 'a connection dialled straight to a daemon URL (tests, the replica check); its host row decides as for any host' },
  door: { remote: false, why: 'never a connection: the dial refuses a door target first (door-row-never-dialed.test.ts); what a door host lends rides its own door socket' },
}

/** A DaemonConnection of each remote kind, connected to a daemon with every capability. */
function connectionOf(kind: DaemonLinkKind): DaemonConnection {
  const conn = kind === 'cloud-tunnel'
    ? new DaemonConnection(CLOUD_BOX_HOST_ALIAS, { hostname: 'companion.example.test' })
    : kind === 'net'
      ? new DaemonConnection('joined-box', { hostname: 'joined-box.walnut-net.invalid', via: 'net', endpoint: 'ab'.repeat(32) } as never)
      : new DaemonConnection('devbox', { hostname: 'dev.example.test', user: 'alice' })
  expect(conn.linkKind).toBe(kind)
  vi.spyOn(conn, 'hasCapability').mockReturnValue(true)
  return conn
}

describe('every kind of daemon link runs the host features', () => {
  it('every link kind is classified (read from the source)', () => {
    expect([...DAEMON_LINK_KINDS].sort()).toEqual(Object.keys(LINK_KIND_FEATURES).sort())
  })

  for (const kind of DAEMON_LINK_KINDS.filter((k) => LINK_KIND_FEATURES[k].remote)) {
    it(`${kind}: a port forward, a script and a checked upload each take a route, ssh only where there is one`, async () => {
      const conn = connectionOf(kind)
      const inner = conn as unknown as Record<string, (...a: unknown[]) => unknown>
      const ssh = vi.spyOn(inner, 'sshExec' as never).mockResolvedValue('' as never)
      const sshForward = vi.spyOn(inner, 'dialPortForward' as never).mockResolvedValue(40001 as never)
      const linkForward = vi.spyOn(inner, 'dialLinkPortForward' as never).mockResolvedValue(40002 as never)
      linkRuns.length = 0
      partWrites.length = 0
      const overSsh = kind === 'ssh'

      // The web preview's and the embedded editor's forward.
      const port = await conn.ensurePortForward(5173, '127.0.0.1')
      expect(port).toBe(overSsh ? 40001 : 40002)
      expect(sshForward).toHaveBeenCalledTimes(overSsh ? 1 : 0)
      expect(linkForward).toHaveBeenCalledTimes(overSsh ? 0 : 1)

      // The host server's and plugin jobs' scripts.
      await conn.runRemoteScript('echo ok')
      expect(linkRuns.includes('echo ok')).toBe(!overSsh)

      // A checked upload (host server bundle, plugin job files): over the link in parts.
      if (!overSsh) {
        await conn.uploadFile('/tmp/walnut-guard/file.bin', Buffer.from('payload'))
        expect(partWrites).toEqual(['/tmp/walnut-guard/file.bin'])
      }
      if (!overSsh) expect(ssh).not.toHaveBeenCalled()
    })
  }

  it('a link daemon without the capability names the update, never "not SSH"', async () => {
    for (const kind of ['net', 'cloud-tunnel'] as const) {
      const conn = connectionOf(kind)
      ;(conn.hasCapability as unknown as { mockReturnValue(v: boolean): void }).mockReturnValue(false)
      for (const attempt of [conn.ensurePortForward(5173, '127.0.0.1'), conn.runRemoteScript('true'), conn.uploadFile('/tmp/x', Buffer.from('x'))]) {
        const err = await attempt.then(() => null, (e: Error) => e)
        expect(err?.message, kind).toMatch(/update/i)
        expect(err?.message, kind).not.toMatch(/not (available|SSH)|over SSH only/i)
      }
    }
  })
})

/** The string members of `transport?: 'a' | 'b'` after `anchor` in a source file. */
function transportUnion(file: string, anchor: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const at = src.indexOf(anchor)
  expect(at, anchor).toBeGreaterThan(-1)
  const m = /transport\?:\s*((?:'[a-z-]+'\s*\|?\s*)+)/.exec(src.slice(at))
  expect(m, `the transport union after ${anchor}`).toBeTruthy()
  return [...m![1]!.matchAll(/'([a-z-]+)'/g)].map((x) => x[1]!)
}

const TRANSPORTS = [...new Set([
  ...transportUnion('src/core/types.ts', 'hosts?: Record<string, {'),
  ...transportUnion('src/core/hosts/host-status.ts', 'export interface HostDef {'),
])]

describe('every kind of configured host', () => {
  const kinds = [undefined, ...TRANSPORTS].flatMap((transport) => [false, true].map((cloud) => {
    const key = cloud ? CLOUD_BOX_HOST_ALIAS : `box-${transport ?? 'default'}`
    const hostname = transport === 'net' ? `${key}.walnut-net.invalid` : cloud ? 'companion.example.test' : 'dev.example.test'
    return { key, def: { hostname, ...(transport ? { transport } : {}), ...(cloud ? { cloud_box: true } : {}) } as { hostname: string; transport?: 'ssh' | 'net' | 'door'; cloud_box?: boolean } }
  }))

  it('the kinds are read from the source, and each has its name and words', () => {
    expect(TRANSPORTS).toEqual(expect.arrayContaining(['ssh', 'net', 'door']))
    expect(Object.keys(TERMINAL_ROUTE_BY_TRANSPORT).sort()).toEqual([...TRANSPORTS].sort())
    // One name and one line on how this machine reaches it, per connection kind (host-transports.ts).
    expect(Object.keys(HOST_TRANSPORT_WORDS).sort()).toEqual([...TRANSPORTS].sort())
    for (const t of TRANSPORTS) {
      const w = HOST_TRANSPORT_WORDS[t as keyof typeof HOST_TRANSPORT_WORDS]
      expect(w.name.length, t).toBeGreaterThan(0)
      expect(w.how, t).toMatch(/^reached /)
    }
  })

  for (const { key, def } of kinds) {
    it(`${key} (${def.transport ?? 'unset'}${def.cloud_box ? ', cloud box' : ''}): a terminal, a preview target, and a frame naming its route`, () => {
      // A door row: no link of this Walnut's reaches it, so what needs one says the door sentence
      // (door-row-never-dialed.test.ts: the link, the dial, Connect, VS Code, a copy), and its frame names the door.
      if (reachedOnlyThroughDoor(def)) {
        expect(hostTerminalNow(def, {}, key)).toBe(doorOnlySentence(key, 'a terminal cannot open there'))
        expect(hostRouteFields(def)).toEqual({ ssh: false, via: 'door' })
        expect(hostHasSshRoute(def)).toBe(false)
        return
      }
      // Terminal: a route of either kind, available now (the spawn half: terminal-every-host-kind.test.ts).
      expect(['ssh', 'link']).toContain(terminalRouteKind(def))
      expect(hostTerminalNow(def, {}, key)).toBe(true)
      // Web preview: a URL naming the host reaches it, by its alias on every kind; an SSH host by its
      // row's name too, a link host by the name its machine gives (and its own placeholder name from its
      // own session). The cloud box's row name is the companion's public domain: a plain link, never its loopback.
      const link = !hostHasSshRoute(def)
      const names: Array<[string, boolean]> = [[key, true], [def.hostname, !def.cloud_box], ['machine-own-name', link]]
      for (const [name, reaches] of names) {
        const target = resolveServiceTarget(new URL(`http://${name}:5173/`), {
          sessionHost: key, hosts: { [key]: def }, localNames: ['this-mac'], machineNames: { [key]: ['machine-own-name'] },
        })
        expect(target?.host ?? null, `${key} via ${name}`).toBe(reaches ? key : null)
        if (reaches) expect(target!.targets.length).toBeGreaterThan(0)
      }
      // The frame says when there is no SSH route, so the UI can say why for what only SSH does.
      const fields = hostRouteFields(def)
      expect(fields.ssh === false).toBe(!hostHasSshRoute(def))
      if (fields.ssh === false) expect(['host-network', 'cloud']).toContain(fields.via)
    })
  }
})

/**
 * Every file that branches on how a host is connected, and why its branch keeps every
 * feature on every kind (a route per kind, an inherent limit the UI explains, display only,
 * or the connection machinery itself), the cloud box's alias compared included (2026-11-18 review:
 * plugin jobs had dropped the cloud box by `key !== CLOUD_BOX_HOST_ALIAS`). Count = matching lines;
 * a new file or more lines fail.
 */
const BRANCH = String.raw`hostHasSshRoute\(|reachedOnlyThroughDoor\(|\.via (===|!==) 'door'|route (===|!==) 'door'|(===|!==) DOOR_TRANSPORT\b|transport (===|!==) '(ssh|net|door)'|\.cloud_box\b|\bisNetHost\b|\bisCloudTunnel\b|\bnoSsh\b|linkKind (===|!==)|\blink (===|!==) '(ssh|net|cloud-tunnel)'|(===|!==) CLOUD_BOX(_HOST)?_ALIAS\b|\bCLOUD_BOX(_HOST)?_ALIAS (===|!==)|(===|!==) '__cloudbox__'|'__cloudbox__' (===|!==)`
const BRANCHING_FILES: Record<string, { max: number; why: string }> = {
  'src/commands/demo-ssh-masters.ts': { max: 1, why: 'the demo\'s ssh masters: demo only' },
  'src/core/expose/placement.ts': { max: 2, why: 'where a host server\'s page is exposed: the cloud box is itself public, so it is not a candidate' },
  'src/core/host-replica.ts': { max: 1, why: 'which keep settings a host\'s replica takes: the cloud box keeps the companion\'s, every other host its own' },
  'src/core/host-server/follower-default.ts': { max: 1, why: 'the cloud box is a Walnut server itself: it gets no follower by default, as no host server of this Mac runs there (index.ts, the route\'s 409)' },
  'src/core/host-server/index.ts': { max: 1, why: 'the cloud box is a Walnut server itself (CLOUD_BOX_HOST_SERVER_NOTE): no host server of this Mac runs there, and the UI says so' },
  'src/core/hosts/cloud-box-host.ts': { max: 3, why: 'which row is the cloud box: the connection machinery' },
  'src/core/hosts/fleet.ts': { max: 2, why: 'the fleet rows: display, and the cloud box\'s host-server note' },
  'src/core/hosts/found-host-alert.ts': { max: 1, why: 'an alert about a host found in ssh config: SSH only by nature' },
  'src/core/hosts/host-auth-alert.ts': { max: 1, why: 'SSH sign-in alerts: nothing to sign in to on the Mac or the cloud box' },
  'src/core/hosts/host-connect-action.ts': { max: 3, why: 'a person\'s Retry on Cloud may mint a new credential: both kinds connect; a door host is refused with the door sentence, since it connects when it dials in' },
  'src/core/hosts/host-display-name.ts': { max: 1, why: 'the cloud box reads Cloud: display' },
  'src/core/hosts/host-down-gauge.ts': { max: 1, why: 'a door host is never dialled, so the host.down alarm cannot look into its outage: that stays in Walnut Health\'s own count, so every kind\'s outage is told by one of the two' },
  'src/core/hosts/host-link-end.ts': { max: 1, why: 'ends a host\'s ssh masters: the Mac and the cloud box have none' },
  'src/core/hosts/host-readiness.ts': { max: 2, why: 'the sign-in hint names ssh only for an SSH host: wording' },
  'src/core/hosts/host-status.ts': { max: 11, why: 'the route decision itself (terminalRouteKind, hostRouteFields) and the status frame; a door host says the door sentence, and that it is connected through its door while dialed in' },
  'src/core/hosts/joined-twins.ts': { max: 2, why: 'one machine joined twice: connection setup' },
  'src/core/hosts/mac-tools-place.ts': { max: 1, why: 'the cloud box is a Linux instance, never a Mac: it is no candidate for work that needs a Mac\'s tools, over any link kind' },
  'src/core/hosts/daemon-twins.ts': { max: 1, why: 'which alias of one daemon carries the machine: a host-network row only while the host network is on; every alias keeps working' },
  'src/core/hosts/shared-host.ts': { max: 2, why: 'whether other people use a machine: the companion is the user\'s own with no row of its own, every kind is marked by the same switch, and no feature depends on it' },
  'src/core/hosts/link.ts': { max: 4, why: 'which connection a host gets: the connection machinery; a door row gets a door target and link() refuses it with the door sentence, so reachableHosts leaves it out of a background pass' },
  'src/core/hosts/placement.ts': { max: 1, why: 'automatic picks leave the small, paid cloud box out' },
  'src/core/hosts/host-loads.ts': { max: 2, why: 'the Move to host menu lists the cloud box beside every host (hostLoads cloudBox); the automatic picks leave it out' },
  'src/core/hosts/ssh-cert-expiry-alert.ts': { max: 1, why: 'an alert about SSH certificates: SSH only by nature' },
  'src/core/leader/switch/host-follow-steps.ts': { max: 1, why: 'the new leader\'s host network id for the retell after a switch: only a host-network host has one; any other kind is told the new leader by its daemon link, and the switch waits and is taken back with the reason when the id is missing' },
  'src/core/net/net-adopt.ts': { max: 4, why: 'moving a host onto the host network: connection setup' },
  'src/core/net/net-hosts.ts': { max: 3, why: 'host network bookkeeping: connection setup' },
  'src/core/net/net-mac.ts': { max: 2, why: 'host network bookkeeping: connection setup' },
  'src/core/hosts/new-host-keep.ts': { max: 1, why: 'the list of machines there before: the cloud box is left out, it keeps what the companion keeps (host-replica.ts); every other kind is on it alike' },
  'src/core/net/net-rows.ts': { max: 1, why: 'host network rows in Settings: display' },
  'src/core/self-repair/host-fix-record.ts': { max: 1, why: 'a host problem record names the kind: display' },
  'src/core/session-tracker.ts': { max: 2, why: 'the cloud box\'s smaller default session limits (a small shared instance): session_limits wins' },
  'src/core/session-vscode-uri.ts': { max: 2, why: 'VS Code desktop opens remote folders over SSH only; the menu says so and opens the Code view (frame `ssh: false`)' },
  'src/core/sessions/mobile-launch.ts': { max: 1, why: 'the phone\'s host list drops the cloud box only while it refuses this Mac (it says why there)' },
  'src/core/sessions/session-extras.ts': { max: 1, why: 'wording of a host in a session\'s extras: display' },
  'src/core/transfer/transfer-known.ts': { max: 1, why: 'a door host that is not dialed in cannot be dialled from here, and a transfer to it is refused at once: the Transfer window shows its row as not connected now' },
  'src/core/transfer/workspace.ts': { max: 1, why: 'host-to-host copy uses scp where both have ssh, else relays through this Mac: both move the workspace' },
  'src/lib/cloud-session-payload.ts': { max: 1, why: 'the cloud relay fallback for a host whose direct link is down: the cloud box is reached through the companion already' },
  'src/providers/daemon-connection.ts': { max: 52, why: 'the connection: while its host updates its Walnut server, a host network link is dialled again every half second (redialsOften: walnut-net answers such a dial at once), while every other kind keeps its backoff, for an SSH dial starts a control connection each time, and a call waits for either; a silent host network link is held while walnut-net keeps the connection it rides (net-link-hold.ts: a redial would ride that same connection), while every other kind closes as before; after this machine woke, a host network link unanswered for NET_WAKE_SILENT_MAX_MS is closed whatever kept it (walnut-net dialled every member fresh), while every other kind keeps the rules it had; a host network link (walnut-net carries each connection to its port as a stream of its own) rides its byte streams on a lane dialled to that same port (ensureLane, netSessionPort), sends its big host copy unbound on its bulk socket (bulkOnOwnNetStream; an unbound copy with that socket down is refused before it is sent and goes bound), writes its file parts in slices on the uplink\'s shared pace (holdLinkPace: an SSH host\'s bulk channel has a paced connection of its own, and every other kind sends its parts whole as before), lets its paced streams fall back to the session socket while the lane is down, counts a stream open\'s busy bytes without its bulk socket\'s, and takes its lane\'s bytes for its liveness (laneHeardAt), while every other kind keeps all of it on its session socket as before; host_daemon_update asks the SSH path of an ssh link (requestDaemonUpdate), the net updater of a net link, and every other kind answers its own update sentence; one ssh branch and one link branch (noSsh) per feature, both working; the service mode of a host network host goes through its own updater (noSsh), and the cloud box is never offered the one-service switch (isCloudTunnel), neither in the mode decision nor in the offer the host-server manager reads (oneServiceWanted), nor compared by the walnut file a one-service host runs (fileBuildFacts: its daemon comes from the companion); a host network link also counts the other host network links\' bytes as its own path\'s in busySending (two branches: the kind of this link and of each other link; they share this Mac\'s walnut-net), while every kind keeps its own bytes; service sets (setLinkKind) are for an SSH or a host network host, each with its own path, and none for this machine, the cloud box or a direct URL (a set is a later Walnut\'s own service on a machine it shares); a door target is refused before any dial, with the door sentence' },
  'src/providers/demo-remote-host.ts': { max: 1, why: 'the demo\'s own ssh host: demo only' },
  'src/providers/ephemeral-replica-host.ts': { max: 1, why: 'a test server\'s replica check: tests only' },
  'src/providers/remote-isolation.ts': { max: 2, why: 'a test server\'s own daemon needs ssh to place it: tests only' },
  'src/providers/remote-session-manager.ts': { max: 2, why: 'the cloud relay fallback for a host whose direct link is down: the cloud box is reached through the companion already' },
  'src/web/routes/bridge-send.ts': { max: 1, why: 'the cloud relay fallback for a host whose direct link is down: the cloud box is reached through the companion already' },
  'src/web/routes/browser-pair.ts': { max: 1, why: 'sign-in addresses of this Mac\'s host servers: the cloud box is a server of its own' },
  'src/web/routes/host-servers.ts': { max: 3, why: 'the cloud box refused with the sentence why (409 cloud_box_is_a_walnut_server)' },
  'src/web/routes/hosts-net.ts': { max: 1, why: 'host network setup routes: connection setup' },
  'src/web/routes/session-launch-v1.ts': { max: 1, why: 'whether the primary lists this box, for the phone\'s launcher: display' },
  'src/web/server.ts': { max: 2, why: 'wiring; the warmup skips a door row (nothing of this Walnut dials it)' },
  'src/web/terminal/dtach-lifecycle.ts': { max: 1, why: 'the terminal lifecycle over its route (terminal-route.ts)' },
  'src/web/terminal/terminal-route.ts': { max: 2, why: 'the terminal route: ssh or the link, both open a terminal; a door host has neither and says the door sentence' },
  'src/web/ws/bridge-session-stream.ts': { max: 1, why: 'the cloud relay fallback for a host whose direct link is down: the cloud box is reached through the companion already' },
  'web/src/components/first-run/first-run-model.ts': { max: 1, why: 'first-run wording per connection kind: display' },
  'web/src/components/sessions/DraftLaunchPills.tsx': { max: 1, why: 'names a host\'s alias beside its label, not the cloud box\'s internal one: display' },
  'web/src/components/settings/sections/RemoteHostsSection.tsx': { max: 3, why: 'Settings rows by connection kind, and how a machine is also reached: display' },
  'web/src/components/settings/sections/host-row-model.ts': { max: 2, why: 'the Remote Hosts map line per connection kind, a door host\'s "Through its door" or "Not dialed in": display' },
  'web/src/components/settings/sections/remote-hosts-model.ts': { max: 4, why: 'Settings rows by connection kind: display; a door row keeps its transport through a save' },
  'web/src/components/settings/sections/useSshHostEditor.ts': { max: 1, why: 'editing an SSH host\'s ssh fields: SSH only by nature' },
  'web/src/utils/host-display-label.ts': { max: 5, why: 'Cloud\'s label and route word, and a door host\'s (Dials in, isDoorRow as the server reads it): display' },
  'src/core/hosts/host-transports.ts': { max: 2, why: 'which row is a door row (the cloud box never is): the connection machinery' },
  'src/core/hosts/same-daemon-record.ts': { max: 1, why: 'a door host has no link of this Walnut\'s, so no record of a shared daemon names it' },
  'src/core/leader/companion-own-server.ts': { max: 2, why: 'the companion\'s own machine has no host service of this Walnut (the companion is the Walnut server there), so it answers that machine\'s sessions what every other host\'s own server answers its own: the feature is given to the one kind that lacked it' },
  'src/core/leader/host-started.ts': { max: 1, why: 'every host the companion leads, whatever its link, tells it what it started by itself; the companion\'s own machine is read by own-started.ts, with the marks of the starts the companion made there, so it is left out here and read once' },
  'src/core/leader/own-started.ts': { max: 1, why: 'the sessions of tasks the companion started on its own machine: a task made while the primary is away starts on every other host by that host\'s own server (replica/away-starts.ts), over any connection, and this machine has none but the companion' },
  'src/core/leader/companion-machine.ts': { max: 1, why: 'which machine the companion itself runs on, asked by what it answers there as that machine\'s own server (companion-own-server.ts): the feature every other host\'s own server has' },
  'src/core/leader/own-started.ts': { max: 1, why: 'a session the companion started on its own machine, found in its copy by that machine: no other machine is started by the companion itself' },
  'src/core/leader/start-doors.ts': { max: 3, why: 'a press for the companion\'s own machine while the companion leads: every other machine is started by its own Walnut server or by the leader, as before' },
  'src/core/offline-merge/apply-session.ts': { max: 2, why: 'a task this Mac made itself is started away by the companion\'s machine, or by the host whose record says the companion gave it the start, whichever way it is linked; and the words that name that machine' },
  'src/core/offline-merge/asked-starts.ts': { max: 1, why: 'a start the companion owes may have been made by it on its own machine alone, whichever way that one is linked: its journal is read since this Mac was last away' },
  'src/core/offline-merge/companion-start-wait.ts': { max: 1, why: 'whether the journal just read is that machine\'s, the only one that starts a task this Mac made itself' },
  'src/core/offline-merge/journals-read.ts': { max: 1, why: 'a start kept while away waits for every machine that may have started the task: any host whose link says there is no such host is not waited for, the cloud box is while a companion is set up, since it becomes a host only some time after a boot' },
  'src/core/leader/backup-gateway.ts': { max: 1, why: 'the Threads of the tasks on the cloud box\'s own machine, answered from the copy the companion keeps of them; every other host reads its own copy on its own server' },
  'src/providers/offline-host-core.ts': { max: 1, why: 'the thread writes held for a home on the cloud box\'s own machine go with its reads to the companion; every other host answers both from its own copy' },
  'src/core/leader/switch/machine-facts.ts': { max: 1, why: 'the old machine\'s row after a switch: a door row an earlier switch wrote becomes a network row once its network id is known' },
  'src/core/leader/switch/old-machine-reach.ts': { max: 1, why: 'the preflight says when the old machine becomes a door host its service will not dial: words, before the handover' },
  'src/core/leader/switch/setup-facts.ts': { max: 1, why: 'the leader switch setup offers no cloud box row as the standby: the cloud box is a Walnut server itself (no host service of this Walnut runs there), and the companion is offered as a witness of its own' },
  'src/providers/session-io.ts': { max: 1, why: 'a door target has no ssh destination: refused with the door sentence before any ssh' },
  'web/src/components/sessions/HostFeatureUnavailable.tsx': { max: 1, why: 'a door host\'s daemon update is its own Walnut\'s: the door sentence says so' },
  'web/src/components/sessions/SessionKebabSection.tsx': { max: 1, why: 'the session menu\'s SSH-only row says the door sentence on a door host: display' },
  'src/core/leader/start-given.ts': { max: 1, why: 'the cloud box asks for no start to be given: the companion starts there itself (start-here.ts), so it has the feature already' },
  'src/core/user-status.ts': { max: 1, why: 'words only: a start that waits for the companion\'s own machine is waited for 30 minutes at most, one given to a host until that host was read' },
}

describe('every branch on the connection kind is a decided one', () => {
  it('lists each file that branches, with why every kind keeps the feature', () => {
    const out = execFileSync('git', ['grep', '-cP', BRANCH, '--', 'src', 'web/src', ':!*.test.*', ':!*.spec.*'], { cwd: ROOT, encoding: 'utf8' })
    const found = Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => {
      const i = l.lastIndexOf(':')
      return [l.slice(0, i), Number(l.slice(i + 1))]
    }))
    const unlisted = Object.keys(found).filter((f) => !Object.hasOwn(BRANCHING_FILES, f))
    expect(unlisted, 'a new branch on the connection kind: give every kind the feature (or say why in the UI), then list it here').toEqual([])
    const over = Object.entries(found).filter(([f, n]) => n > BRANCHING_FILES[f]!.max).map(([f, n]) => `${f}: ${n} > ${BRANCHING_FILES[f]!.max}`)
    expect(over, 'more branches in a listed file: check each still gives every kind the feature, then raise its max').toEqual([])
  })
})

/**
 * The session channel's links (src/core/session-channel/leader-links.ts SESSION_LINK_KINDS): a
 * host that runs its sessions is reached the way the leader dialed it, or over the socket the host
 * dialed into the leader's door. Each kind carries the channel and every host call; only what must
 * ride the host's authenticated daemon link (the door credential's issue) is said to need it.
 * `e2e`: the cluster test (every piece a real process) where a host-judged session is started,
 * streamed (each fact once, in order) and operated (a send, an interrupt) over that kind alone.
 */
const SESSION_LINK_FEATURES: Record<SessionLinkKind, { channel: string; calls: string; issue: string; e2e: { file: string; tests: string[] } }> = {
  'leader-dialed': { channel: 'a WebSocket on a session-channel stream through the host\'s daemon link', calls: 'one HTTP request per call on a session-call stream', issue: 'over this link (POST /host-api/credential)', e2e: { file: 'tests/e2e/host-dialed-door-e2e.test.ts', tests: ['K1'] } },
  'host-dialed': { channel: 'the socket the host dialed into /host-door, after both proved who they are', calls: 'call/reply frames on the same socket, answered by the host\'s route table', issue: 'never: a credential is issued only over the daemon link, so a host reached only this way keeps the one it holds', e2e: { file: 'tests/e2e/host-dialed-door-e2e.test.ts', tests: ['D2', 'D3'] } },
}

/**
 * The other ways a host-judged session is reached that are no leader link, each with its test or
 * why it does not apply. A new way (a leader link kind above, or a reader beside them) is added here.
 */
const OTHER_SESSION_LINKS: Record<string, { what: string; e2e?: { file: string; tests: string[] }; notApplicable?: string }> = {
  'companion-listener': {
    what: 'the host dials its cloud companion\'s /host-listen with its own /bridge machine token; the companion reads (rows, facts, flow) and, while the Mac is away, operates the session by call frames (send, interrupt, a prompt\'s answer). A start is not callable there (C5b Amendment 6: its bundle is the leader\'s to build)',
    e2e: { file: 'tests/e2e/companion-host-listener-e2e.test.ts', tests: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'] },
  },
  local: {
    what: 'a session on the leader\'s own machine',
    notApplicable: 'the leader\'s own machine has no host service of its own: its runtime is the leader\'s (in its process or its own daemon), and the leader\'s runner runs and judges those sessions itself (judge-of.ts: a row of this server is never \'host\'), so there is no channel link to it. A host entry that names the leader\'s own machine is a host like any other (its own service and home) and links by one of the kinds above: every cluster test runs exactly that, all its processes on one machine',
  },
}

describe('every kind of session channel link carries the channel and the host calls', () => {
  it('every kind is classified (read from the source)', () => {
    expect([...SESSION_LINK_KINDS].sort()).toEqual(Object.keys(SESSION_LINK_FEATURES).sort())
  })

  it('every kind, and every other way a host-judged session is reached, names its cluster test or why none applies', () => {
    const named = [...Object.values(SESSION_LINK_FEATURES).map((f) => f.e2e), ...Object.values(OTHER_SESSION_LINKS).flatMap((f) => (f.e2e ? [f.e2e] : []))]
    for (const { file, tests } of named) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
      for (const id of tests) expect(src, `${file} names ${id}`).toMatch(new RegExp(`\\bit\\('${id}: `))
    }
    for (const [kind, f] of Object.entries(OTHER_SESSION_LINKS)) expect(!!f.e2e !== !!f.notApplicable, `${kind}: a test or why none applies, one of the two`).toBe(true)
  })

  for (const kind of SESSION_LINK_KINDS) {
    it(`${kind}: a send to a host session takes this link's own way`, async () => {
      const opened: string[] = []
      const framed: string[] = []
      const side = createLeaderSide({
        walnutId: async () => 'w1', permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
        openStream: async (_h, purpose) => { opened.push(purpose); throw new Error('no daemon link in this test') },
        ...(kind === 'leader-dialed' ? { dial: async () => fakeSocket() } : {}),
        applyBatch: async () => ({ written: [], skipped: [] }), loadCursor: async () => null,
        emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {}, ownerOf: () => 'devbox', log: () => {},
      })
      try {
        if (kind === 'host-dialed') side.adopt('devbox', { ...fakeSocket(), kind: 'host-dialed', call: async (_m, route) => { framed.push(route); return { status: 200, body: { ok: true } } } })
        else await side.noteHost('devbox', { connected: true, judges: true })
        await vi.waitFor(() => expect(side.linkKind('devbox')).toBe(kind))
        const sent = side.sendToHost('devbox', { sessionId: 's1', message: 'hi' })
        if (kind === 'host-dialed') {
          await expect(sent).resolves.toMatchObject({ ok: true })
          expect(framed).toEqual(['/host-api/sessions/send'])
          expect(opened).toEqual([])
        } else {
          // The stream way: this test has no daemon link, so the request is said never sent.
          await expect(sent).rejects.toMatchObject({ notSent: true })
          expect(opened).toEqual(['session-call'])
        }
      } finally {
        side.stop()
      }
    })
  }
})

function fakeSocket(): ChannelSocket {
  return { send: () => {}, close: () => {}, onMessage: () => {}, onClose: () => {} }
}
