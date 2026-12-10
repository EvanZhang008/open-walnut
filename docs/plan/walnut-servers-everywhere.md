# One Walnut server, on any machine, reachable from anywhere

Status: stages 1 to 4 built (stage 3 for speech to text). Builds on
[the control plane](./walnut-control-plane.md) (who leads, the companion's copy,
the one request path) and [daemon-first hosts](./daemon-first-hosts.md).

## Summary

There is one Walnut server program. It runs on the Mac, on the cloud companion,
and on any host the user picks (a cloud desktop, say). Each copy plays one role:

| Role | Where it runs today | What it does |
|---|---|---|
| **leader** | the Mac | owns the data, runs everything |
| **follower** | the cloud companion; a server on a host (new) | sends what the leader owns to the leader while it answers, answers from its own copy while it does not |
| **alone** | a follower that cannot reach any leader | answers from its copy and its local daemon, keeps its own writes for the leader |

A follower always has a local daemon when it runs on a host, so "alone" still
means working sessions on that host. Followers find the leader through the
daemon they already talk to: the leader connects to every daemon, and every
daemon keeps the leader book (`src/providers/leader-core.ts`: which Walnut, who
leads, the epoch). A server never searches the network for a leader.

Any server can also be **exposed**: put behind a tunnel or a reverse proxy so a
browser anywhere (a phone, another computer) can open it. How the tunnel is made
is a **provider**: a short definition (a command to run, the pattern of the URL it
prints, the lines that mean "sign in again"). Walnut ships a generic one and
runs it; a provider for a company's own tunnel service lives in a private plugin
and contributes only its definition.

## Routing: one rule, three kinds of route

Every request a follower gets falls into one of three kinds:

1. **Leader first.** Anything the leader owns (tasks, the Personal AI, launches,
   messages across hosts). While the leader answers, the follower carries the
   request to it and passes the answer back as it is. While it does not, the
   follower answers from its copy, or says plainly that this needs the leader.
   This is the companion's one request path (control plane doc), now a property
   of every follower.
2. **Local always.** What belongs to the machine the follower runs on: its own
   sessions' streams, its files, its health. Answered locally, leader or not.
3. **Feature with fallbacks.** A capability with an ordered list of engines.
   Speech to text is the model case: the leader's engine (the Mac has the good
   local model), then this server's own engine if it has one, then a hosted API
   if a key is configured, then a plain sentence saying why voice is off.
   `routeFeature` (`src/core/feature-route.ts`) tries such a list in order:
   an engine not set up here is skipped, a failure hands the input on, and a
   verdict about the input itself (an undecodable recording) ends the list.

How a follower reaches the leader depends on the path it has:

| Path | Who has it | What crosses |
|---|---|---|
| **byte path** | a server on a host: a stream its daemon passes from its link to the Mac's (see "One kind of link") | every HTTP request and WebSocket, unchanged, no size cap |
| **bridge forward** | the companion: the Mac's daemon dials its `/bridge` | `/api/v1` calls as `server.http`, 1 MB in, 256 KB out |

The decision "does the leader answer now" is one function per follower, fed by
the leader's heartbeat and the last forward's outcome (`macAnswers` in
`src/web/v1-forward/proxy.ts`). Every route asks it; none keeps its own view.

## Exposure

### What runs

```
browser ── tunnel provider (a process this server runs) ── 127.0.0.1:<tunnel port> ── this server
```

- The server listens on a second loopback port, the **tunnel port**, only for
  tunnels and reverse proxies. Nothing that arrives there is ever treated as
  this machine: a tunnel connects from loopback, so loopback proves nothing
  (`src/web/middleware/local-trust.ts`). Every request on it needs a device token,
  WebSockets included. The main port keeps its rules.
- The server runs the provider's command with the tunnel port filled in, reads
  its output for the public URL (and, for a CLI that prints its address before
  the connection is up, a ready line), and keeps it running: restart with
  backoff after an exit, `needs sign-in` when a line says the sign-in expired (no
  tight loop of retries), `missing` when the command is not installed, a restart
  when the address stops answering, stop on shutdown. One provider at a time per
  server (`src/core/expose/supervisor.ts`, `src/web/expose-runtime.ts`).
- State is shown in Settings (Phones & Cloud, Open from a browser): the provider,
  its options, the switch, its state in one sentence with Retry when it waits,
  the URL, and the code that signs a browser in.
- Only the person at this machine turns it on or changes it (`/api/expose`, and
  the `expose` section of a config write): a session or a signed-in device gets
  `403`, because the command runs here and the switch puts this server one
  address away from the internet.

### Providers

| Provider | Where it lives | Notes |
|---|---|---|
| `command` | built in | any tunnel CLI: the user writes the command, its arguments (`{port}` is the tunnel port), the URL pattern and optionally a ready pattern in config.yaml (`expose.command`). For example `cloudflared tunnel --url http://127.0.0.1:{port}`. |
| a company tunnel service | a private plugin | registers one definition through `walnut.expose.register(...)` (docs/reference/plugin-development.md, "Tunnel providers"): command, arguments, options the person sets (a tunnel name), URL and ready patterns, sign-in patterns, the hints to show (how to install it, how to sign in again). No code of its own runs in the tunnel's lifecycle. |

A definition is data, not code, so a host server can run a provider whose plugin
is installed only on the Mac: in stage 2 the Mac sends the definition along with
the host's settings.

### Where the tunnel runs

This Walnut has one tunnel, under one name, and it runs on one machine: this
computer, or the server this computer keeps on one of its hosts
(`src/core/expose/placement.ts`). Settings, Open from a browser, shows it as
**Runs on**, with the hosts a provider names as always on and This computer.

- **Default.** A provider may name the machines that stay on, as a pattern on a
  host's hostname (`alwaysOnHostPattern`). Until the person picks, the tunnel
  runs on the first such host (by key), unless its Walnut server was turned off
  by hand (`hosts.<key>.server.enabled: false`); with none, here. The host that
  carries it runs a Walnut server, installed there if it had none: installing
  the plugin and turning the tunnel on is all the person does. The built-in
  `command` provider always runs here: its command is written for this computer.
- **A pick** (`expose.run_on`: `here` or a host key) wins, for any host. A host
  removed from config.yaml puts it back here.
- **On a host**, none runs here once the host holds it (the handover, below).
  That host's server runs (whatever its own switch says, which Settings then
  holds on) with this computer's provider and options, and the status here is
  that host's report, with `runsOn` naming the host. The sign-in code lists the
  host's address once, as the host's.
- **The handover** (`src/web/expose-runtime.ts`, `hostHolds` in placement.ts).
  While the host's server installs and starts, the tunnel keeps running here
  (or starts here), so the address answers meanwhile; the status says
  `movingTo` with what the host is doing ("Connected through X. Moving to Dev
  box once it runs there. Installing Walnut on the host."). It moves once the
  host reports this same tunnel (same provider and filled options, its
  `tunnelKey`) connected: at the address this computer's had (or with none
  here), at once; at another address, after 2 minutes (`HOLD_GRACE_MS`). The
  service gives a name to the newest connection, and which one is newer cannot
  be read from clocks (a Mac that wakes up reconnects with the same address and
  is the newest again), so the order is made, not measured: the tunnel here
  stops first, then the host is asked to connect again (its retry count), then
  the handover is recorded (`local/expose-handover.json`: the host, the tunnel's
  key and its address). The address is down for the host's reconnect, a few
  seconds. A restart of this computer with the record starts nothing here: a
  newer connection here would take the name from the host silently. The record
  clears when the tunnel moves back here or to another host, its provider or
  options change, or it is turned off; a provider that is not registered yet
  (its plugin still loading) keeps it. A host's view that changes (its tunnel's
  state, address, key or since) re-checks the handover
  (`noteHostViewForTunnel`, debounced; the check changes no view).
- **The record holds only while the host holds** (`src/web/expose-handover.ts`).
  When this computer has not seen the host hold the tunnel for 5 minutes
  (`RELEASE_GRACE_MS`: the host down, rebooting, reinstalling, its tunnel
  retrying or asking for a sign-in), it asks the address itself. A Walnut
  answering there keeps the record (this computer may only have lost its link
  to a healthy host); no answer, or the service's error page, releases it, and
  the tunnel runs here again until the host holds it again (the same handover).
  A provider with a sign-in page in front answers for everyone: then the host's
  own report decides while this computer can see it, and the record stays while
  it cannot.
- **Which machine answers** (`src/core/expose/probe.ts`). Every listener a
  tunnel points at (this computer's tunnel port, a host server's public port, a
  host replica's front) answers `/__walnut/tunnel-probe` itself with its run's
  token, never forwarding it. The supervisor's check every minute counts an
  error page as down (an older connection the service no longer routes to gets
  one, and is restarted after three), and another Walnut answering as fine (the
  machine the tunnel moves to holds the name; taking it back would start a
  fight). A sign-in page in front counts as answering, as before.
- **A restart here leaves the host alone.** A stopping server disposes its
  plugins while the hosts' links are still up; the provider going with them
  must not take the tunnel off the host that carries it, so the host-server
  manager changes no host while this server stops (`frozen`, read from the
  plugin registry, again right before each configure), and the definition it
  sends is the one read with the settings. While config.yaml names a provider
  that is not registered (a plugin still loading, or one that failed), a host
  that may carry the tunnel is left as it was last configured
  (`keepAsConfigured`). The host's tunnel retry count is kept across restarts
  here, machine-local (`local/host-server-tunnel-retries.json`, never synced):
  the server there restarts its tunnel whenever the count changes, and one that
  started over at 0 would restart it every time.
- **A missing CLI installs itself.** A provider may declare `installCommand`, a
  shell command that installs its CLI. The machine that runs the tunnel (this
  computer or the host) runs it once when the command is not found, then starts
  the tunnel; the status says `activity` meanwhile. It runs from the home dir in
  its own process group: a timeout (10 minutes) or a stopping server ends all of
  it, and the answer waits until it is gone, so Retry never starts a second one
  beside it. A failed install waits like a missing CLI, and Retry runs it once
  more.
- **Why one machine.** A tunnel service may give a name to whoever connected last
  (measured on one: the second machine took the address at once, and the first
  stayed "connected" while it got nothing). Two machines holding one name would
  take it from each other at every reconnect. So the place is one answer both
  sides read, and a host's own tunnel that would use this computer's address
  (same provider, same options) is held back with the reason, wherever this
  computer's runs. A host that connects while the plugins still load (or one
  reloads) waits for them before its settings are read, so a provider seconds
  away never reads as gone and the host never drops the tunnel it carries.
  Moving the tunnel back here while the host cannot be reached starts it here at
  once (the newest connection takes the name); the host lets go when it is
  reached again. For the same
  reason a test server (`web --ephemeral`) starts with every copied tunnel off.
- **Moves** follow config: a pick, a host added or removed, a host's server
  turned off, a provider that registers late. The runtime here and the host
  servers' manager both reconcile on each.

### Signing in a browser

A browser that is not this machine needs a device token. The console mints a
**browser sign-in code** (`POST /api/devices/browser-code`, this machine only):
eight characters, one use, ten minutes. The browser that opens the exposed URL
sees the existing "not paired" notice, now with a field for the code (or a link
carrying it after `#pair=`, so the code never reaches a server log). The code is
exchanged once (`POST /api/v1/browser-pair`, public on a primary, rate limited)
for an ordinary device token named `browser-<6 hex>`, which the device list shows
and can revoke. Wrong codes have their own count, apart from token failures:
through a tunnel every caller is the same loopback address, and a browser still
holding a removed token spends the token count on its first page load. In stage
2 the token is copied to the server's followers the way phone tokens are today
(device adoption), so the same browser keeps working while the leader is away.

The sign-in renews itself (`src/core/browser-sign-in.ts`), so the token the page
holds lasts hours and the long-lived credential is one no script can read:

- the **access token** is the device token the page keeps in localStorage and
  sends (headers, the WebSocket, the media cookie `walnut_device`). Its hash is the
  record's `tokenHash` like any device token's, so every server checks it the same
  way; the primary refuses it 20 hours after it was issued (`token_expired`);
- the **refresh token** lives only in a cookie the server sets: `walnut_refresh`,
  HttpOnly, SameSite=Strict, Path=/api/auth/browser, a year, set again at every
  renewal. Safari's 7-day rules (script storage, script-written cookies) never
  reach a cookie the server set. Its name is one per origin, as the access token's
  localStorage is (`_s` for https, `_<port>` for a port other than the default):
  a cookie ignores the port, so two Walnuts on one host name would otherwise
  overwrite each other's.

`POST /api/auth/browser/refresh` (`src/web/routes/browser-sign-in.ts`, public on a
primary, same-origin calls only) trades the refresh token for a new pair once: the
old one is recorded as spent. The page renews when a quarter of the token's life is
left (at the latest five hours before), whenever it comes back to the foreground,
and when a request is refused as `token_expired` (that request then goes again). A
page whose storage Safari cleared renews from the cookie before it shows the
sign-in screen. A spent refresh token presented again signs the browser out
(someone else holds a copy), except within a minute of its use (two tabs at once:
the same answer, or 409 and the page asks again) or when nothing issued since was
ever used (an answer that never reached the phone: answered again). The access
token a renewal replaced is answered `token_expired`, never as signed out, until
the next renewal: a request the page sent before it stored the new one renews and
goes again. A sign-in not renewed for a year ends (at its next renewal, and a sweep
every 6 hours signs out one that never comes back), and so does one whose page
comes to renew with its access token but no refresh cookie (`refresh_missing`: it
could never renew again). Nothing is bound to an
address: a phone moves between Wi-Fi and cellular. "Sign out browsers signed in with a link" in
Settings ends at once every one it lists (`POST /api/devices/browser-sign-ins/revoke`
with their `names`, so the count it asks about is the count signed out; with no
body, every one), and removing a browser closes its open WebSocket at once (4401).
A browser removed on the computer has its refresh token recorded with the revoked
token hashes, so its page, opened again later, is told `device_removed` ("signed
out from your computer") instead of only that its token is unknown; a sign-in that
ended for its own reason (replayed, its cookie gone, a year unused) is not. Each
browser's name is numbered when it signs in ("iPhone Safari 2"), one above the
highest of its kind listed, so a row never takes the name of one removed before it. A WebSocket lives
no longer than the access token it was opened with: it is closed with 4419 when
that runs out, and the page renews if it has not and connects again. A browser
signed in with a link never pairs another device and never has the owner's
rights (`browser_cannot_pair`): a device it paired would hold a token with no time.

Only the primary renews. A host replica and a plain host server forward the call
to the Mac (cookies and the answer's Set-Cookie pass as they are); while the Mac is
away they answer 503 and the page keeps the token it holds. Their device copy holds
each browser's current access token with a time (`until`): its access time plus a
week (`HOST_COPY_GRACE_MS`), so a phone keeps working through a host for a week of
the Mac away, and a token past it is refused there. The Mac stops sending a row
past its time, and a new token replaces the old at every renewal. An older host
server ignores the time and keeps a row until the Mac's list drops it. A renewing
browser is never copied to the companion (its token changes daily); a browser that
carries over from before renewing has its old token refused for good on the Mac
and its copy on the companion removed, as a device's own rotation does.

A browser signed in before renewing existed holds a token with no time. Its first
renewal sends it, and the server starts the pair in its place, so it never needs a
new code; the `walnut_signin` cookie of the build before (HttpOnly, Path=/api, the
whole token) counts the same way, and is cleared then. `GET
/api/devices/browser-session` still answers such a browser, and a page of an older
build asking it for a renewing one gets 204 and that cookie cleared. A token that
never expires (the iOS app, the Walnut extension, an API key) is unchanged.

## A server on a host

A host the user picks can run a follower: the **host server**. It is what makes a
cloud desktop a front door that is up while the Mac sleeps.

```
phone ── tunnel (on the host) ── host server ── stream via the host's daemon ──(Mac awake)── Mac's tunnel port
                                     │                                  └──(Mac away)── the companion
                                     └──(neither)── its own copy + the host's daemon
```

- **Lifecycle.** The host's daemon keeps the host server running (start, restart
  after a crash, survive the Mac sleeping); the Mac installs and upgrades it on
  connect, the way it deploys the daemon. It listens on one loopback port, the
  one its tunnel points at.
- **Leader path.** While the daemon says the Mac leads and hears it, every
  request and WebSocket goes to the Mac byte for byte, on a stream through the
  daemon that lands on the Mac's tunnel port. The phone sees the Mac's full
  console. A stream that cannot be opened (the Mac's link just went) sends that
  request, if it is a read, on to the companion at once.
- **Leader away.** Requests go to the companion, on a stream through the same
  daemon, while the companion is linked to the host. With neither, the host
  server answers alone: its own page of this Walnut's sessions on the host,
  read and written through the host's daemon; writes go to that daemon's
  journal, which the Mac drains when it returns (see "Host server, leader
  away"). Its API answers `503 leader_away` for everything else.
- **Copies.** The Mac pushes the same copies it pushes to the companion (the task
  store, the search index) to every follower, the host server included: to the
  host server on a stream through its daemon (`src/core/replication/replica-targets.ts`
  names the targets; `src/core/server-role.ts` says which role this server plays
  and whether its leader answers).
- **Runtime.** A host server is the compiled walnut file for the host's system
  (docs/plan/walnut-single-binary.md), so the host needs nothing installed first:
  no Node, no npm, no compiler, no network. On connect the Mac:
  1. reads the host's system with one sh probe: `uname`, musl or glibc,
     `getconf LONG_BIT` and the loader the file starts through
     (`src/core/host-server/host-target.ts`). Linux x64 gets bun's baseline
     build, which needs no AVX2; Alpine gets the musl build; a 32-bit system on
     a 64-bit kernel (Raspberry Pi OS) is told plainly that it is not supported.
  2. gets its own build as that file (`src/core/host-server/host-file.ts`), only
     a build of a commit (a server built from uncommitted changes says so and
     installs nothing):
     - the `walnut-<target>` files beside the running build, when the same
       `build-binary.mjs` run made them: production runs the compiled file as
       `<stage>/dist-bin/walnut-<mac target>` with its siblings in that dir, and
       every file of one run carries the same asset archive id;
     - else, when the running build comes from a checkout (production's staged
       copy names its checkout in `.walnut-source-root`, scripts/dev-prod.sh),
       a build in a clone of the build's commit, never in the checkout
       (`host-file-build.ts`; about a minute, once per build; targets asked
       together are one run);
     - else, for a published build (an install of the compiled file, an npm
       install), a download (`host-file-download.ts`): the GitHub release's
       `walnut-<version>-<target>.gz`, checked against `SHA256SUMS`, or npm's
       platform package `@open-walnut/<target>@<version>` (its `package/walnut`),
       checked against the registry's sha512 integrity and its `gitHead`.
       Nightlies are published on npm only, so a prerelease asks npm first; a
       stable version asks npm when its GitHub release lacks the file. A file
       that runs on this computer must also answer this build's version and
       commit to `--version`.
     Anything else (running from source, a version on neither GitHub nor npm,
     a build that names no commit) stops with a sentence in the host's status
     that says which; nothing is installed on the host instead. A file that was
     built or downloaded is cached in the data dir
     (`cache/host-server/files/<id>/`); one that sits beside the running build is
     gzipped in memory when a host asks and never copied there.
  3. sends it over the daemon deploy's SSH path (`DaemonConnection.uploadFile`:
     one stream, then 256 KB chunks over their own connections when a proxy
     kills a large transfer), with the install script. A file the host already
     has is not sent again, and a cut chunked upload goes on from the chunks
     already there.
  4. installs it on the host (`fileInstallScript` in `install.ts`):
     `~/.open-walnut-host/app/<id>/walnut`, checked by its sha256, by
     `--version` (it must name this build's version and commit; it also unpacks
     the file's own runtime tree into the host server's data dir) and by its
     `__selftest`, `.ready` written last. An install that failed is not sent
     again until the person presses Retry.
  5. asks the installed file for a free port (`BUN_BE_BUN=1 <file> -e`, the
     file running as bun) and has the daemon start `<file> host-server`, or
     `<file> web --replica` (the replica).
  6. once it reports, keeps that program as the one that works (the state file)
     and removes the older builds on the host, keeping the one that ran before
     it (`pruneScript`). A new build that does not report in time gives the host
     back the program that worked, and is not tried again until Retry.
  7. a newer build of this Mac waits while the program that works there reports:
     it goes once this server has served it 30 minutes with no newer deploy, and
     at most 6 hours after the host first fell behind (the state file keeps that
     time across deploys; `WALNUT_HOST_SERVER_UPDATE_QUIET_MIN`,
     `WALNUT_HOST_SERVER_UPDATE_MAX_BEHIND_MIN`); the 30 s report poll sends it
     then. It goes at once on Retry, when nothing works there, when the settings
     ask for another program, and when the program there answers this Mac's
     copies as too old (`schema_newer`, `unknown_kind`)
     (`src/core/host-server/update-hold.ts`). Every deploy used to send the file
     (2026-10-29: 27 to 76 a day, 61 MB through a relay that cuts upload bursts).

### One kind of link

Every connection is the same thing: a two way link between **a server and a
daemon**. How it was dialled is a detail of the transport underneath; once up,
either side sends requests and events on it.

```
  Mac server ──┐               ┌── companion server
  (SSH, dials) │               │  (the daemon dials its /bridge)
               ▼               ▼
          daemon (one per host) ◄── loopback ── host server
```

- Daemons never link to each other, and servers never link to each other.
  (The Mac's HTTPS push to the companion is the one exception today.)
- One server reaches another through a daemon both are linked to. The
  companion already reaches the Mac this way (`server.http` through the Mac's
  daemon). A host server links to its own host's daemon only, and reaches the
  Mac and the companion through it.
- The daemon's one primitive for this is a **byte stream** between two of its
  links (`src/providers/stream-relay-core.ts`, both twins, capability
  `stream-relay-v1`): `stream.open {sid, to}`, then accept, data, ack, end and
  close frames in either direction. The server that receives a stream treats it
  as an ordinary connection to its own door (`src/lib/link-stream.ts`). The
  daemon holds no bytes: each end acks what it read and keeps at most a window
  unacked, so a slow end slows its peer and never fills the daemon. Bytes are
  base64 in JSON frames: simpler than a binary framing, and a third more bytes.
- Who may open to whom: the host server to the primary of its own Walnut or to
  the companion; the primary to the host server of its Walnut; the bridge opens
  nothing and only answers. A stream ends when either link drops.

So the daemon on a host has up to three clients, and tells them apart, because
most of what it does assumes a trusted client is the leader:

| Client | How it connects | What the daemon lets it do |
|---|---|---|
| the Mac's server | the SSH forward (a trusted socket, tagged with its data dir by `leader.configure` / `host.slice`) | everything: it configures the host (hooks, triggers, the host copy, the bridge), drains the journal, stops sessions, says which server the daemon keeps running here, opens streams to it |
| the cloud companion | the bridge (the daemon dials out; one slot) | the narrow bridge set; it leads only by the leader book's rules; it answers streams a host server opens |
| the host server | loopback, then `follower.hello {walnutId, home, token}` | reads (`follower.status`, the session list, a session's stream), its report, streams to the Mac or the companion; never a configure command |

A follower socket is never mistaken for the leader:

- its frames are not "the primary was heard" (otherwise a host server that is
  always up would keep the companion from ever leading while the Mac sleeps);
- it is never the target of a session's `walnut` call, a relayed message, a
  trigger event or a cron note, all of which only the leader acts on;
- a command that writes state the leader owns (`leader.*`, `host.slice`,
  `replica.*`, `hooks.configure`, `triggers.configure`, `bridge.configure`,
  `server.configure`, `offline.drain`, a stop) is refused with `follower_refused`;
- `follower.hello` takes only the token the daemon started that server with, so
  no stray process on the host takes its place.

The bridge slot stays the companion's. Who leads right now comes from the leader
book through `follower.status` (holder, epoch, whether the primary was heard),
so the host server keeps no view of its own and probes nothing.

The daemon keeps the host server running (`server.configure {spec}` from the
leader only, `server.status`; `src/providers/host-server-core.ts`, both twins,
capability `host-server-v1`): it starts it in its own process group with a token
of its own, restarts it with backoff after an exit, adopts it after a daemon
restart (pid and start time must match), passes it the spec's `settings` (its
tunnel) without a restart, keeps its last `follower.report` for the leader, and
stops it when the spec is removed. One spec per Walnut data dir, so a test
server never touches the real one.

### The stream lane

The Mac's link to a host rides one SSH connection that every session on the
host shares (the ControlMaster). A stream can be megabytes (a copy of the
search index, the web app a browser loads through the host server), and on a
network that corrupts packets one bad MAC ends the SSH connection it rode, with
every session's stream on it. So while a host server runs, the Mac keeps a
second link to that daemon, the **lane** (`src/providers/stream-lane.ts`,
capability `stream-lane-v1`), and the streams ride it:

- It is its own SSH connection (`ControlMaster=no`, `ControlPath=none`, ahead of
  anything a config file says), so a lane that dies takes nothing else with it.
  Its remote command reads stdin, so it ends with the server that holds it,
  also one that crashed.
- A lane that was up dials again at once (a bulk stream on that network ends
  its connection every 15 MB or so, measured); a dial that fails waits longer
  each time (5 s to 5 min). A stream waits for a lane that is coming back
  rather than take the session link: the Mac's for up to 10 s, a host
  server's for up to 3 s in the daemon (its lane closed less than 30 s ago).
- On it, the Mac sends `stream.lane {home, walnutId}` (the Walnut its
  `leader.configure` described). The daemon then lets that socket send only
  hello, ping and stream frames (`lane_refused` otherwise), sends it no
  broadcast, never takes it for the primary, lets it open streams to its
  follower only, and offers a follower's stream to the primary to the lane
  first while it answers its beats.
- It is optional. With an old daemon, or a login that needs a fresh sign-in
  (an expired certificate: the master still serves, a new connection does
  not), streams ride the session link as before. A stream that was on a lane
  when it dropped ends with it: the request it carried fails (a copy round is
  tried again on its next round, a browser shows the error).

### Host server, leader away

With neither the Mac nor the companion answering, the host server answers a
browser itself, from the host's daemon: the sessions this Walnut runs on that
host. That is what a phone needs while the Mac sleeps and there is no companion:
see how the work goes, write to a session, answer what it asks.

```
browser ──► host server ──(no leader)──► /_alone/ ──follower link──► host daemon ──► the session's CLI
                                                                         └──► journal ──(Mac back)──► offline.drain
```

- **The page** (`src/host-server/alone-page.ts`): one HTML file with its own
  script, served for every page request while alone. Without a device token it
  says why Walnut is away and names nothing. With the token this browser holds
  for that address (it signed in while the Mac answered: same origin, same
  storage) it lists this Walnut's sessions on the host (lane and environment
  sessions left out) with their task and state (working, idle, needs you,
  stopped), shows a conversation, sends a message to a running session and
  answers its permission prompt (Allow, Deny, or the options of a question).
  It asks `/_alone/state` every 5 seconds and opens the full console again as
  soon as the Mac or the companion answers, unless a message is being written:
  then it says so and keeps the text until the person opens it. Script and style
  run under a nonce per response (CSP `default-src 'none'`); every text goes in
  through `textContent`.
- **The API** (`src/host-server/alone-api.ts`): `GET /_alone/state` (route and
  whether the token holds, nothing named), `GET /_alone/sessions`,
  `GET /_alone/sessions/:sid/transcript` (the phone's transcript shape,
  `src/core/sessions/transcript-from-jsonl.ts`), `POST .../messages {text}` and
  `POST .../permission {requestId, allow, message?, answers?}`. Every call but
  `state` needs the device token, and answers only while the server is alone
  (`409 leader_answers` otherwise). Refusals read as the Mac's: a stopped session
  is `409 not_running`, an unknown one `404`.
- **Who may ask**: the Mac sends every host server the hash of each phone's and
  browser's token, never a token and never a machine credential
  (`src/core/replication/device-replica.ts`, kind `devices` on
  `/bridge/replica`; `src/host-server/device-copy.ts` keeps it, mode 0600). The
  whole list each time it changes, every 30 seconds at most, at once after a
  device is removed. A device removed while the Mac is away keeps working on the
  host server until the Mac is back, as on the companion. An unreadable
  `auth.json` sends nothing (it would sign everyone out).
- **The daemon** (`follower-alone-v1`, both twins): `follower.sessions`
  (`offline-host-core.ts sessionsOf` plus each session's state and pending
  prompt), `follower.send` (`deliverHuman`: the text as typed, journaled as a
  `delivery` record with no sender, which the Mac's drain treats as a person's
  message: it reopens a completed task) and `follower.permission` (the same
  answer line the companion's `leader.control` writes). A write comes only from
  the follower socket the daemon started for that Walnut, only while the Mac
  has not been heard for 30 seconds (the window the host server routes by, so
  the page and the daemon agree; `leader_answers` otherwise), and only for a
  session of that Walnut on the host. A sleeping Mac keeps its socket open and
  sends nothing, so that window, not the socket, is the test. `read-history` from a follower reads its own Walnut's
  sessions only, and from anyone a session id names a stream file and nothing
  else (the old `canonicalPath` argument, which no server sent, is gone: it read
  any file for the bridge too).
- **Not here**: starting, resuming or stopping a session, changing its model or
  mode, tasks, notes and search. A stopped session waits for the Mac (only the
  server builds a session's command line). The companion, when there is one,
  does all of it while it leads.

## What stays out of the open source tree

Only the provider definition of a company's tunnel service is private: its
command name, its URL shape, the wording of its sign-in error, how to install it.
That definition lives in the user's private plugin store. Everything that runs
it (the tunnel port, the supervisor, the sign-in code, the host server, the
routing) is generic and lives here.

## Security

- The tunnel port never grants local trust, whatever headers arrive.
- The sign-in code is single use, short lived, and its exchange is rate limited;
  a wrong code costs the caller a strike. The exchange is public on a primary
  only: a replica asks for its own device token first, so its `/api/v1` forward
  is no door from the internet to the primary's codes.
- A tunnel provider's own access control (a company sign-in, a tailnet) stays in
  front; the device token is the second lock, never the only one we recommend.
- A host server's stream lands on the Mac's tunnel port (token required), never
  on its main port (which trusts loopback); every forwarded request carries
  X-Forwarded-For, so no server takes it for its own machine.

## Stages

| # | Stage | State |
|---|---|---|
| 1 | Exposure: tunnel port, supervisor, `command` provider, plugin API, sign-in code, Settings | built |
| 2 | Host server, leader awake: install and run on a host, streams through its daemon, byte forward | built |
| 3 | Feature routing: one helper (`src/core/feature-route.ts`), speech to text on every server | built for speech to text |
| 4 | Host server, leader away: the sessions on the host through its daemon, a device copy, journaled writes | built |

## Not yet

- More than one follower that may lead (only the companion takes the lead).
- A host server reaching hosts other than its own while the Mac is away.
- Tailscale Serve as a built-in provider (its lifecycle is a setting, not a process).
