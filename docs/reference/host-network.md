# Host network

The host network lets this Mac reach a Walnut machine that has no SSH door: a home box
behind a router, a laptop, a GPU machine. The machine joins with one invite link, and
from then on the Mac talks to its daemon over an encrypted connection, directly when the
two can see each other, otherwise through a relay: the one on the user's own cloud
companion, or iroh's public relays (the user's choice, below). Only Walnut uses this
connection; nothing else on either machine is reachable through it.

A machine on the host network is a host like any other: sessions, `host_exec`, files,
secrets and the host's MCP servers all work. Hosts reached over SSH keep working as before.

## The parts

| Part | Where | What it does |
|---|---|---|
| walnut-net | `native/walnut-net` (Rust, iroh 1.4.1) | Holds the machine's key (its network id), lets in only listed members, carries each daemon connection |
| Supervisor | `src/providers/net-core.ts` (both daemon twins, capability `net-v1`) | Runs walnut-net while `<net state>/config.json` exists, restarts it, downloads it when the install has none (`net-binary.ts`), and keeps it on a config it can run (below) |
| Member list and invites | `src/core/net/net-store.ts`, `src/web/routes/net-v1.ts` (cloud companion) | Keeps the user's machines, makes and checks invites, answers the relay's access question |
| No companion | `src/core/net/net-local.ts`, `net-rows.ts`, `join-ticket.ts` (the Mac) | The Mac keeps the list (`net.joined`) and its walnut-net checks each join (capability `net-join-v1`) |
| The Mac | `src/core/net/net-mac.ts`, `src/web/routes/hosts-net.ts` | Reads the list, makes each machine a `transport: net` host, hands each daemon its config |
| The link | `src/core/hosts/net-link.ts`, `DaemonConnection.dialNetHost` | Asks the Mac's walnut-net for a loopback port that reaches the machine's daemon |
| Hub forwards | `src/providers/hub-forward-core.ts`, `stream-relay-core.ts` `openOut`, `src/core/hosts/hub-ports.ts` (the Mac), `src/commands/net-hub.ts` | A machine's 127.0.0.1 port that reaches one port on the Mac's own loopback (below) |
| Relay | `scripts/cloud/net-relay.sh` | iroh-relay behind Caddy (`/relay`, `/ping`), and address discovery on UDP 7842 |
| Join | `src/core/net/net-join-script.ts`, `scripts/join.sh`, `src/commands/net.ts` | The script an invite link serves (and the same script with a ticket, attached to every release), and `walnut net join` |
| Join on Windows | `src/core/net/net-join-ps1.ts`, `scripts/join.ps1` | The PowerShell twin: readies WSL and its own Linux, then runs the join above inside it (below) |
| Walnut for Windows | `desktop-windows/` | The app a PC downloads and double-clicks: the same steps run hidden, then its own Walnut's console or this PC's join |

## Moving an existing SSH host

Join the machine with an invite named after its existing host alias first. It gets a
separate network row until the old host proves its identity. Then call the existing
`POST /api/hosts/net/sync` with `{"adopt":["devbox"]}`. The sync asks the old, already
connected daemon for `net.identity`, matches it to the joined member, and atomically
moves that endpoint into the original alias, keeping its label, server and other
settings. A missing link, a different key or a concurrent hostname change refuses the
move. Normal syncs never adopt hosts automatically.

Sessions keep their alias and use its current transport on reconnect. The SSH login
stays available in the user's SSH config for manual recovery, but Walnut never falls
back to it automatically: an expired certificate cannot hold the network link up.
Older Walnut versions fail promptly on the row's `.walnut-net.invalid` hostname,
rather than silently starting an SSH connection.

Service previews and embedded editors forward through this same daemon link with
`port-stream-v1`. The local listener binds only to 127.0.0.1, and the daemon connects
only to its own loopback (localhost, 127.x or ::1), never another machine. A daemon
without that capability reports that it needs an update. Existing SSH hosts keep
using their SSH forwards. Host-server installation scripts and checked file uploads
also use the daemon on network hosts, not a second SSH connection.

The in-app terminal rides the same link with `pty-stream-v1`: the daemon runs the
terminal's remote command (the dtach attach, or a plain login shell) on a pty under
the user's login shell with `-c`, as sshd would for `ssh -tt`: the passwd shell, unless
it is no login shell (`nologin`, `false`, not an executable file), then the daemon's
`$SHELL`, then `/bin/sh`. A close or a link drop hangs it up while its dtach master
keeps the shell. Past a 256 KiB unacked window the daemon stops the terminal's
foreground process group (read with `ps -o tpgid=`) until the server acks; 16 MiB
unacked still ends the stream. dtach's probe and install and the terminal's cleanup
run as scripts over `exec.script`, and a host-network machine gets the same automatic
compiler and dtach fixes as an SSH host. A daemon without `pty-stream-v1`
(an older build, or the source daemon an older leader left under Node) shows no Terminal tab, and its status says
it needs an update.

## Reaching a port on the primary (hub forwards)

A joined machine can open a port on its own 127.0.0.1 whose connections reach one port on the
primary's own loopback (the Mac's), over the daemon link the primary already holds to it. The
use it was made for: a machine's coderelay sends its model requests to its local port, and they
reach the Mac's coderelay, which listens on the Mac's 127.0.0.1 only. No port opens on any
network: the machine listens on 127.0.0.1, the Mac connects its own 127.0.0.1, and the bytes ride
the link that is already there (capability `hub-forward-v1`, both daemon twins).

It takes two keys, and both are off until set: the machine names its forward, and the primary
allows that machine on that port. With neither, nothing listens and every such stream is
refused, as before.

**On the machine**, its own file names each forward: `hub-forwards.json` in its net state dir
(`~/.local/state/open-walnut/net/` for the user's own daemon, beside its key; the daemon names it
in `hub.status`, and a plugin reads it as `hubForwardsFile` on `walnut.hosts.get`). No command of
the primary's writes it: the daemon only reads it, a plugin's `hosts.push` refuses any
`net/hub-forwards.json` and the file the daemon names, and host_copy refuses Walnut's state
folders it sits in. It is written in three ways only, each by the machine's own user:
`walnut net hub-forward add 18403` (`add <local_port> [port]`, the primary's port defaulting to
the same; `remove <local_port>`; no argument lists the forwards and how each is doing); a hand
edit; or a script that user runs, which is how a plugin sets up a new machine: its
`walnut.hosts.run` script there reads the file, adds or updates its own entry, and writes it back
(to a temporary file beside it, then a rename), leaving every other entry as it was. By hand:

    { "forwards": [{ "local_port": 18403, "to": "primary", "port": 18403 }] }

| Key | Meaning |
|---|---|
| `local_port` | The port on this machine's 127.0.0.1 (never another address) |
| `to` | `primary`, the only target (may be left out) |
| `port` | The port on the primary's own loopback |
| `walnut` | Only when more than one Walnut leads this machine: the id of the one whose primary takes it |

The daemon reads the file every 5 seconds: a change applies then, and a port it could not bind
(another program has it) is tried again then. At most 16 forwards; an entry it cannot use is left
out and logged.

**A forward listens only while a primary link would take its connections.** With none (the Mac
asleep or off, no Walnut leading the machine, or two leading it and the forward naming neither)
its port is not bound, so a connection there is refused by TCP (`ECONNREFUSED`), never accepted
and then closed. A client that falls back to another hub (coderelay) then knows for sure the
request was never sent, and moves it at once; a connection that was accepted may have reached
the hub, so it cannot. The forward binds the moment a primary's link names its Walnut on the
daemon and unbinds the moment that link closes; a link that goes quiet with its socket still
open (the Mac asleep) or is heard again is found within a second. The status says why it waits
(`waiting`), which is not an error.

**On the primary**, `config.yaml` lists which of its own loopback ports each machine may reach:

    net:
      hub_ports:
        - port: 18403
          hosts: [home-pc]

`hosts` are host aliases (the rows in Settings > Remote Hosts). A plugin may allow a host too,
with no edit of config.yaml: its manifest declares the ports it may open (`"hubPorts": [{ "port":
18403, "why": "..." }]`, docs/reference/plugin-development.md), and `walnut.hosts.allowHubPort(alias,
port)` allows one host on one of them. Walnut keeps that grant in its own state
(`local/hub-port-grants.json` in its data dir, never config.yaml); it counts while the plugin runs
and still declares the port, stops counting the moment the plugin is switched off, and is
dropped when the plugin is removed (or no longer declares the port). A port that is Walnut's own,
or not declared, is refused when the plugin asks. `walnut.hosts.list()` says per port who allowed
it (`allowedBy`: config.yaml, a plugin, or both). A stream is taken only for a
listed or granted port from a host listed or granted for it; the host is the link's own (the daemon this Mac dialled, whose
key walnut-net proved), never a name the stream carries. The Mac then connects 127.0.0.1 on that
port. It is always 127.0.0.1: a stream that names any other address (or anything that is not
an address) is refused.
Only the primary takes them (boot policy `hub-port-door`); a replica refuses. A port that is
Walnut's own on the Mac (its server, its door for host servers, its session daemon's socket,
which all trust a caller on loopback) is refused even when listed or granted.

How a connection goes: the machine's daemon accepts it on 127.0.0.1, holds it paused, and sends
`stream-open {sid, from: 'hub', port}` to the primary's session link (the server socket that
named its Walnut there and was heard last; never a lane, a follower, the companion or a probe).
The primary checks `net.hub_ports` and the plugins' grants, connects its port, and answers `stream.accept`; or it
answers `stream.close` with why, and the daemon closes the connection. From then on it is a port
stream like the ones above: the same 256 KiB window each way (a slow reader slows the sender),
FINs both ways, a reset on a cut.

- **Bounded**: at most 32 hub streams at once on the machine, and 32 per host on the primary;
  the next is refused until one ends. An open waits at most 8 s for the primary's answer.
- **A dropped link** cuts its forwarded connections (a reset, never a clean end), and the port
  stops listening until a link is back (above); then the next connection goes through. A
  connection accepted just as the link went is closed at once, and the port unbinds then.
- **Logged**, with the host and port and never a byte of what they carry: on the machine
  `hub forward: listening`, `not listening until a primary link takes it` (with why, once per
  change), `opened`, `refused` (with why) and `cannot listen`; on the primary
  `hub port: opened` and `hub port: refused`. The same refusal again is one line per 5 s per
  port, with the count it held back (`alsoRefused`); a new reason always gets its line.
- **Older versions**: a primary older than hub forwards answers `stream.close` ("this server
  does not take that stream"), and the machine closes the connection and keeps listening (its
  link is up). A daemon from before the wait accepted and closed while no primary was linked;
  its status has no `waiting`, read as null. The
  primary asks a machine's daemon only `hub.status`, and only when it has `hub-forward-v1`; an
  older daemon reads as needing an update.

**Status**: `walnut.hosts.list()` and `walnut.hosts.get(alias)` (the plugin API; the coderelay
App's Hosts tab reads it) carry `hub` on a host `net.hub_ports` names, one entry per port:

| Field | Meaning |
|---|---|
| `port` | The port on the primary's loopback |
| `linked` | The primary's link to the host is up |
| `forward` | The host's own forward to it (`localPort`, `listening`, `error`, `waiting`), from its daemon's `hub.status` (asked at most every 15 s, waited for at most 1.5 s); null while not known. `waiting` is why it does not listen although nothing is wrong (no link of this Walnut's would take it, say two Walnuts lead the host), null otherwise |
| `needsUpdate` | The host's daemon has no `hub-forward-v1` yet |
| `up` | Linked and the host's forward listens |
| `active`, `opened`, `refused` | Streams open now, opened and refused since this server started |
| `lastConnectedAt`, `lastRefusedAt`, `lastError` | When a stream last reached the port (ms since the epoch), the last refusal and its reason |

On the machine, `walnut net hub-forward` shows the same from its side (`hub.status`, which the
daemon answers to its primary and its own local clients, never the companion's bridge, a host
server, a lane or a test probe). A refusal there counts what the primary refused, never a
connection the machine's own client closed before the answer.

## Joining a machine

A pod in a Kubernetes cluster joins the same way, with the invite in a secret its entrypoint
reads on its first start: docs/reference/kubernetes-hosts.md.

1. Settings > Remote Hosts > Machines that joined with a link > Add a machine. The Mac
   turns the network on (`net.enabled`), tells the companion its own network id, and
   asks it for an invite: a 12 character code, one use, 10 minutes.
2. On the new machine the user runs `curl -fsSL https://<companion>/join/<code> | sh`.
   The script installs Walnut when it is missing, then runs `walnut net join`, which
   keeps the daemon running (`walnut daemon install`), has the daemon make the machine's
   key (it never leaves the machine), trades the code for a place on the list, and
   hands the daemon its config: the relay, the relay's address discovery pin, and the
   Macs it lets in.
3. The Mac sees the invite used (it watches it every 3 seconds) and reads the list again:
   the machine becomes a host row in `config.yaml` (`transport: net`, `endpoint: <id>`),
   and the Mac's own walnut-net may now dial it.

When the newest release cannot join yet (a feature reaches the release a day or two after
the preview build), the script installs the preview build (`walnut update --channel
nightly`), so a new machine never stops at step 1. It only ever uses the Walnut file
install.sh puts down (`~/.local/share/open-walnut/bin/walnut`), never another Walnut on PATH
(an npm install, an older server's), which it neither runs nor updates: a `walnut` in
~/.local/bin that is not a link into the install stays as it is, and the install's own links
then go inside it (`links/`). Step 2 installs the
login service with that file as its daemon (`walnut --service`). The fresh-machine checks run
the real command as a person pastes it: `.github/workflows/fresh-mac-join.yml` in Terminal on
a macOS runner, on a new account and on one where an older Walnut already runs, and
`windows-join.yml` in a PowerShell window on a Windows runner (below), each against a
throwaway Walnut in the same job (`tests/e2e/host-network-outside-join.e2e.test.ts`).

A machine whose older Walnut has run for days may have lost its session daemon's pid, port and
registry files to the temp cleanup (macOS removes files in /tmp nobody touched for 3 days)
while that daemon still runs and holds its instance lock, which a login service daemon beside
it would fail on. Step 2 then finds it through that lock, writes its pid, port and instance
files back (`recoverLostDaemon` in `src/commands/net.ts`, never over a file that is there),
and hands it over to the login service like any running daemon; the CI job's
`existing-swept` Mac rehearses it. Daemons from this version on keep their own files fresh
(`keepRuntimeFiles` in `src/providers/daemon-core.ts`).

Since 2026-11-26 a daemon's files are no longer in /tmp at all: a daemon started on a machine
where none ran since the boot keeps them in `~/.cache/open-walnut` (`src/lib/daemon-dir.ts`, and
`src/providers/remote-daemon-dir.ts` for a host reached over ssh), which no temp cleanup empties.
The lock and the freshening stay for the daemons that still run from /tmp/open-walnut: a daemon,
and the sessions it started, keep their dir until the machine's next reboot.

The same daemon is found by everything else that looks for it by those files
(`src/providers/daemon-lost-files.ts`). The server's own start asks the lock before it looks,
and before it decides whether the daemon runs in its own process: without that, every session
start failed with "port file not created within 10s" after an update from a release older than
the keeper. A daemon that starts and yields to the running one writes that daemon's files back
as it leaves, which is what a remote host's start command waits for and what its stop command
reads. `tests/providers/daemon-lost-files-e2e.test.ts` runs the three starters with a real
session each.

### Windows

Walnut runs on Windows inside WSL (Linux beside Windows), in a Linux of its own called
`OpenWalnut`, so the user's own WSL Linuxes are never touched. Add a machine shows a second
line for PowerShell: `irm https://<companion>/join/<code>/windows | iex`, or with no
companion `$env:WALNUT_JOIN_TICKET='wn1-...'; iex ((New-Object Net.WebClient).DownloadString('<join.ps1>'))`.
The script (Windows PowerShell 5.1 and newer):

1. checks the ticket, then WSL is there and new enough for systemd (`wsl --version`); when
   it is not, Windows asks for an administrator once (`wsl --update`, or `wsl --install
   --no-distribution` and then a restart, after which the user runs a new link: one works
   once, for 10 minutes). This is the only step that needs one;
2. makes `OpenWalnut` from Ubuntu's WSL image (`wsl --import`, the image pinned with its
   SHA-256 in `WSL_ROOTFS`), under `%LOCALAPPDATA%\OpenWalnut\wsl`, with a user named
   after the Windows one (`walnut` when that names a system account) and a uid from 1500 up,
   so its daemon's instance lock (a loopback port from uid and directory, which every WSL
   Linux shares) never meets one of a Walnut in the user's own WSL Linux, with systemd on and
   the Windows PATH off (`/etc/wsl.conf`), and lets that user's services run without a login
   (`loginctl enable-linger`);
3. writes `%LOCALAPPDATA%\OpenWalnut\start.ps1`, whose one hidden `-Hold` process (a named
   mutex, `Local\OpenWalnutHold`) holds the Linux open, since WSL stops a Linux nobody holds,
   systemd services or not, and opens it again after `wsl --shutdown` or a WSL update; it runs
   from a sign-in item
   (`HKCU\...\Run\OpenWalnut`) and from "Open Walnut" in the Start menu, which also shows
   `walnut net status`. Both are per user and need no administrator; nothing is downloaded
   as a program, so SmartScreen has nothing to check;
4. runs the Linux join inside it (fetched to a file first, so a failed download fails), which
   installs Walnut and its login service there.

Both Windows lines turn TLS 1.2 on first (`PS_TLS12`): Windows PowerShell 5.1 may offer only
TLS 1.0. A Mac with no companion shows its Windows line only once the newest release carries
`join.ps1` (`join-ps1-published.ts`). `.github/workflows/windows-join.yml` runs the line in a
PowerShell window on a Windows runner, records it, and checks the hold, a WSL stop, and a
sign-in start.

**The Windows app.** Once the newest release carries Walnut for Windows
(`desktop-windows/`, `Walnut-Setup-x64.exe`; `join-ps1-published.ts` asks), Add a machine
also says: download the app on the PC, open it, choose Add this PC to my Walnut and paste the
link (the companion's invite link, or the ticket). The app runs the same steps hidden
(`appScriptWindows`, `WALNUT_APP_MODE=join`), shows them as four steps, and needs no
PowerShell. It is not code signed yet, so Windows asks before its first run ("Windows
protected your PC": More info, Run anyway); the row says so. The same app also sets up a
Walnut of the PC's own (`WALNUT_APP_MODE=own`, its console in the app's window), and
`.github/workflows/windows-app.yml` runs that path on a Windows runner from the download to
the console, recorded.

The machine then lists as a Linux machine with the PC's name. To take it off the PC:
`wsl --unregister OpenWalnut`, remove the `OpenWalnut` sign-in item, and delete
`%LOCALAPPDATA%\OpenWalnut` and the Start menu entry (the join prints the exact line).

## Choosing the relay

Settings > Remote Hosts, under the machines: "When two machines cannot connect directly,
they go through" one of three (`net.relay` in `config.yaml`, `PUT /api/hosts/net/relay`):

| Choice | walnut-net | What it shares |
|---|---|---|
| Your relay (`own`) | the companion's relay, `relayMode` absent (the config it always had) | nothing beyond the user's own machines |
| Public relays (`public`) | iroh's n0 preset: n0's relays and address lookup, publishing only the relay URL | n0's relays pass on traffic they cannot read, and see the machines' internet addresses and which talk to each other; n0's lookup lists which relay each machine uses |
| No relay (`none`) | no relay, no lookup | nothing; machines behind two home routers may not connect |

A paired companion always means Your relay: a machine that joins through it comes up on its
relay, so with any other choice each new one would be unreachable (the other two rows say
what they share but cannot be picked). Without one, No relay unless the user picks Public
relays (decided 2026-12-26: third-party relays are off by default and need an explicit
choice). A network an older Walnut turned on with no pick (`net.enabled` and no `net.relay`) is on
public relays already and stays there; this version writes a pick with the switch. When a
machine is not reached with no relay in use, the host's hint and the join say so, and where
to pick Public relays. A change goes to every machine
first, while the Mac still reaches it the old way, then to the Mac; a machine that is away
keeps the old way until the Mac reaches it again, and the Mac still finds it there:

- The Mac keeps where it last reached each machine (`net.where`: its addresses, the address
  the Mac reached it at first, and the relay it was on when that is one of the Mac's own:
  the companion's, n0's while the Mac is on public relays, or the one the Mac's walnut-net
  is homed on) and dials it there too; with No relay only the addresses. The relay
  kept stays while the machine is still on it (one that could not move yet, also after
  unpairing) and goes only when it reports another one. A relay a
  machine names is never taken from it, so a machine cannot send the Mac anywhere, and
  with Your relay no relay but a companion's is contacted, except for a machine still on a
  relay the Mac was on before (an earlier companion's), which is dialled there until it
  moves. Never n0's: with Your relay walnut-net drops every public relay the user did not list
  himself from a dial and a join ticket (`node.rs` `relay_allowed`, `join.rs`; decided 2026-12-09:
  an install with its own relay must not fall back to a public one the user did not pick), so a machine last seen only on n0's relay
  is reached once it is on the companion's relay too, or needs a new invite. That is an address book, never the list: it
  decides no machine's membership, and an entry a Remove dropped is never written back.
  2026-11-04: a PC away while a companion was paired stayed on n0's relay, and the Mac,
  which had dropped that relay as one the PC merely named, never found it again.
- With a companion paired and no pick, `net.relay` is kept as `own`, so unpairing later goes to
  No relay, not to public relays nobody picked (a pick of Public relays made before is kept).
  A machine that needs a relay is then out of reach, but it is told nothing and stays on the
  companion's relay: it is back once that companion is paired again, else pick Public relays
  and add it again with a new link. An older Walnut reads `own` without a companion as public relays, so going back works. A machine on public relays that is away when a companion is
  paired is not dialled on the n0 relay it was last seen on (walnut-net 0.3.1 on; before it,
  for 14 days after it was last seen there, `relayAt`): it needs a new invite, or to come up
  on the companion's relay by itself.
- No relay is refused while a machine the Mac reaches now would be cut off: one linked
  through a relay, or directly at an address the machine does not have (a router in
  between, crossed with the relay's help). Told to drop its relay, it could never be told
  otherwise. A machine that is away is not told, so it is safe.
- Every walnut-net listens on the UDP port it had last time (`<key>.port` beside its key; a
  port another program took gets a new one), so with no relay a machine that restarts is
  found at the same address. A machine whose address changes while the Mac cannot reach it
  needs a new invite.
- An older daemon (no `net-join-v1`) or walnut-net (control protocol 1) would drop the relay
  mode and run with no relay at all: it is never handed public or none. It keeps the
  config it has until it is updated, and the Mac's own sync says why. The machines are told
  only once the Mac's own walnut-net reports relay modes, so the Mac can always follow them.
  A host that starts walnut-net with a relay mode downloads this version first.

## Without a companion

A Mac with no companion keeps the list itself: `net.joined` in its `config.yaml`, plus
its `transport: net` host rows. Add a machine makes the invite on the Mac: walnut-net gets
a hash of the code (`net.invites`) and, while an invite is open, answers a new machine on
the ALPN `walnut/join/1` (one line: the code, the host name, the platform, where it listens;
checked in constant time, one use, 10 minutes, 5 failures per caller and 30 overall per 10
minutes).
The command Settings shows is

    curl -fsSL https://github.com/EvanZhang008/open-walnut/releases/latest/download/join.sh | sh -s -- wn1-...

where `wn1-...` is the ticket: the Mac's id, the code, the relay choice, and the Mac's
addresses and relay. `walnut net join <ticket>` has the machine's daemon let the Mac in
(`net.join` with `relayMode`), then ask the Mac, over the host network, to take it in; when
the Mac refuses (a used or old link, too many tries) or does not answer, the machine goes
back to the network it had (none: off), so pasting the command twice never cuts off a
machine that joined. A machine that had no network and gets no answer keeps the Mac's
config, so one whose Mac took it in but lost the answer is still reached, and the same
command can run again. The Mac must be awake and online while the machine joins.

The Mac keeps the machine before walnut-net forgets the invite, so a write that fails tries
again. walnut-net keeps invites in memory: one it lost (it restarted) ends and is never handed
over again, since it may have been used just before. A server that starts takes any join an
earlier run never read, and has walnut-net forget the invites that run made. At most 16 links
are open at once. Pairing a companion later moves the list to it (the Mac puts every
machine it has on the companion's list).

The same walnut-net also lets the user's phones reach the Mac with no companion: Walnut
Connect, its own ALPN and list ([Walnut Connect](./walnut-connect.md)).

## What keeps strangers out

- Every daemon's walnut-net closes a connection before any stream unless the peer's id
  (its key, proven by the TLS handshake) is a member with `accept: true`. A joined
  machine lets in only the Macs; the Mac lets in nobody. The one exception is the join
  ALPN on a Mac with no companion: open only while an invite is, it reads one line and
  answers whether the code was right; no stream reaches the daemon.
- The relay lets in only members: for each connection it asks the companion
  (`POST /api/v1/net/relay-access`, loopback only, with a token from `/etc/walnut`).
- An invite is checked by hash in constant time, a wrong one counts toward the caller's
  auth rate limit, and only the Mac that owns the companion may make one, list the
  machines or remove one.
- A hub forward opens nothing on any network: the machine listens on 127.0.0.1, and the Mac
  takes a stream only for a port its own `net.hub_ports` lists for that machine, on its own
  127.0.0.1 (above).
- Address discovery on UDP 7842 tells a caller its own public address and nothing else:
  it relays nothing and accepts no stream. It has its own certificate, made on the
  companion; machines trust that certificate alone (the pin rides their config).

## A config walnut-net cannot run

The supervisor knows which config the running walnut-net took. A new one goes in by a
reload, one at a time; a change of relay or key restarts walnut-net (exit 75), and the
configure answers once the new process is up.

- A reload walnut-net refuses leaves the config it runs in place, on disk too, and the
  configure says why.
- A config it cannot read at start (exit 78) is replaced by the last one it came up on or
  took in a reload (`config.last-good.json`), and the configure says so. A start that
  fails for another reason (an unreadable key, a port) keeps the new config and retries.
- A member whose id is not a key, or whose address is bad, is left out of the list with a
  warning in its log; the other members stay.
- A daemon that moved to a new walnut-net version runs the newest older download while it
  downloads the new one, then moves to it. It keeps that version and one older one.

## When the companion is down or loses its list

The relay and the member list live on the companion. While it is down, no machine joins,
a link already up directly stays up, and a new link waits for the relay. A companion that
comes back without its list (a rebuilt box) gets every machine back from the Mac, which
keeps each one as a host row; a list file it cannot read is an error, never an empty list,
so the Mac never takes that for every machine removed. An entry in the list that this
version does not know (a newer version wrote it) is kept as it is by every write.

## Keeping a machine's daemon on the Mac's build

Nothing on a joined machine updates its daemon, and the Mac has no SSH to it, so the Mac
does it over the link itself (`src/providers/daemon-net-update.ts`): about 20 seconds after
the machine connects with a daemon of another build, when that daemon is a user or cron
service of Walnut's (`walnut daemon status` there), the Mac reads the machine's target with
the same probe the SSH path uses (`src/core/host-server/host-target.ts`) and takes this build's
daemon for it: the prebuilt `dist/daemon-binaries/daemon-<target>` when there is one, else, on
the compiled Mac (which ships no daemon binaries), the machine's walnut file of this build
(`src/core/host-server/host-file.ts`, as the SSH path's daemon deploy does). It writes the gz
there in chunks (`fs.writePart`, each checked by sha256; a delta from the file the service runs
goes as content pieces the machine keeps across tries and builds, `daemon-update-pieces.ts`, and
every part goes on the uplink's shared pace in slices, `link-upload-pace.ts`), checks the whole file and that its
`__daemon --version` is this build's daemon (else nothing on the machine changes), and starts
`walnut daemon update --scope <scope>` from a script detached from the daemon, which exits
during the handover. The script asks again while the old daemon answers "has active
operations" (8 times, 10 s apart; after that refusal the old service config is back), and
stops before its next try once a later update started there, so a server of an older build
never puts its build back over a newer one. The Mac reads the answer once the machine is
back on the new build. After the last try the script checks that a daemon serves (its pid
alive, its port file there) for up to 90 s, loading the LaunchAgent, starting the user unit
or starting the boot script whenever it is not running; when none answers, it puts back the
service config and its ownership record it copied before the first try, reloads the service
and waits again (`src/providers/daemon-update-tail.ts`). A daemon that served is watched for
15 minutes more, and one that dies or keeps restarting then is put back the same way
(`src/providers/daemon-update-probation.ts`). The script touches its pid file every 15 s while
it runs, and ends a `walnut daemon update` that runs past 15 minutes, so its check always
comes. What it took is in `update.tail` beside `update.done`. While the machine is away during its update, its status says its
daemon is being updated; after 10 minutes it says the update did not come back and the
machine needs a restart or a new login. When the Mac's own wait ended first, it reads the
record once the machine is back and logs it, and a failed update stays a line under the
host in Settings with its reason until an update of that build goes through
(`src/providers/daemon-net-update-record.ts`). Sessions keep running, as with any service update. Only the leader
does it (never a follower or a test server), never while a session or file write is in
flight (a short one met after the upload is waited out), once per build per 10 minutes, then
later and later after a failure, and after 4 failed tries of a build only on request or with
the next build. When the machine comes back on another build after the Mac updated it, its
own Walnut keeps the daemon on its build (that Walnut updates the same service whenever it
reconnects), so the Mac stops updating it by itself for that build rather than swap the
two back and forth; it says so once in the log. A machine whose config says `autofix: false`
is updated only on request (`host_daemon_update <host>`, which a task's session may call
under its `host_exec` grant); the hold is logged once per build. Which way every kind of
host gets updated is in `src/providers/daemon-update-paths.ts`.

## Removing a machine

Settings > the machine > Remove. The Mac notes the removal in `net.removing` (a restart
halfway finishes it), the companion drops the machine from the list (so the relay refuses
it), the Mac tells the machine to stop its walnut-net (it keeps its key), and drops its
host row. No sync hands the machine its list again while it is being removed. When the
companion cannot be reached, nothing changes and Remove says why. A machine that is away
when it is removed is not told, but it can no longer reach anything.

## A slow or changing network

- Every path's congestion control is Cubic, QUIC's default (`node.rs` `congestion`);
  `WALNUT_NET_CC=bbr` picks BBR. The Walnut server passes `WALNUT_NET_CC=cubic` to the walnut-net
  it starts unless its own environment names one (`net-config-core.ts` `netChildEnv`), so a host
  still on 0.3.1, which ran BBR unless told otherwise, runs Cubic too. 0.3.1 ran BBR because on a
  slow public network (2026-12-09) Cubic had filled the Mac's relay socket: a relayed path is QUIC
  inside one TCP connection, which hides every loss, so Cubic grows until QUIC's flow control
  stops it (1.2 MB unsent, 9 to 13 s round trips). BBR collapsed instead: it keeps what is in
  flight near twice its bandwidth estimate times the least round trip it saw, and a relayed path's
  round trip grows with whatever waits in the relay's TCP queues, the other direction's too; the
  window runs out, what it delivers falls, the estimate follows it and the window shrinks again.
  On 12-10 the Mac's reads of a dev host's history moved 0.35 to 3.2 MB/s before 0.3.1 and 130
  to 290 KB/s after it, on the same relay path, and small copies from the Mac to that host went
  from 0.2 s to 0.4 to 1.5 s at the median: worse at 05:44Z, when the Mac took 0.3.1, and again at
  06:44Z, when the host did. `scripts/net-sim/cc-ab` (relay at 50 ms, the leader's uplink shared
  with a plain TCP upload): BBR read 77 KB/s and uploaded 30 KB/s, Cubic 374 and 326 KB/s; with
  only walnut-net on the link BBR kept small calls at 143 ms where Cubic's took 1.5 s, the gain
  0.3.1 was for, and the one this gives back. Until a host's own Walnut server has updated it
  keeps BBR on what it sends, whatever the Mac runs.
- Each path in `walnut net status` carries `cc`: this end's congestion window, BBR's bandwidth
  estimate (`bwKbps`, null on Cubic), the packets it declared lost, its congestion events and the
  bytes each way, so a slow link shows which end holds the bytes back.
  `WALNUT_NET_STATS_SECS=<n>` logs the same for each connection every n seconds.
- A sleep makes walnut-net tell iroh the network may have changed and dial every machine it
  had dialled again (`node.rs` `watch_sleep`, `refresh_outgoing`). A sleep is a clock that runs
  while asleep (Linux `CLOCK_BOOTTIME`, macOS `CLOCK_MONOTONIC`) running 5 s past one that stops
  then, so setting the wall clock is never one. The fresh connection takes the new streams; a
  stream already open on the old one finishes there (its last bytes acknowledged), and the old
  one is closed (code 409) once none is left (`retire`), by QUIC's idle timeout if its path is
  gone, or at once (410) when its member is removed. A dial that fails
  keeps the old one. A connection cached across a wake still read as open while its path was
  stale, and a stream on it hung until QUIC's idle timeout (24 s in the network simulator,
  against 0.6 s for a fresh dial).
- A Walnut link that goes silent is not closed while walnut-net still holds the very connection
  it rides (`providers/net-link-hold.ts`): a redial opens a new stream on that same connection,
  so a close only adds a redial, a handshake and a resync to the outage. The link's walnut-net
  connection id (`link.conn` in `walnut net status`) is read right after its handshake; a probe
  that would close the link tells its callers "no answer" at once and looks at walnut-net every
  2 s, closing the link once walnut-net holds another connection (it dialled fresh after a
  sleep), none, or cannot say, or after 45 s of silence. Without this, a short
  outage that walnut-net's connection rides out on both machines still costs a reconnect, and the
  link comes back seconds after the network does. `scripts/net-sim` profile `satellite-outage` drills it.
- After this Mac wakes, a link whose main socket answers no ping is closed within 8 s
  (`NET_WAKE_SILENT_MAX_MS`): bytes on its other sockets, a relay that answers nothing either, or
  this Mac's own sending keep it no longer, and no hold outlasts it, as walnut-net dials every member
  fresh after a sleep. Otherwise a lane that hears bytes on the
  fresh connection could keep a silent link open far longer than a redial takes.
  A host op's check meanwhile answers `judging`, not `silent`, and the op waits for the redial.
- walnut-net is ended as hung only after 30 s with no answer (`NET_SILENT_END_MS`, `net-adopt.ts`),
  except after a wake with a sleep seen behind it, when every link is dialled fresh anyway (the server's
  own loop held up reads as a wake too, and then walnut-net is starved, not hung). Ending it drops every link at once,
  and one starved of CPU for a few seconds comes back with its links up.
- Five or more hosts lost within two minutes, with no wake, network change or plan behind it, are one
  cut (`core/hosts/links-lost-together.ts`): one log line, one count for the "All host links keep
  dropping at once" alarm, and each kind of warn about those links told once.
- A reconnect dial begun before a wake or network change is cut at the signal and made again at
  once inside the same attempt, at most twice per attempt; only the reconnect loop's own dial is cut
  (`providers/dial-cut.ts`; it otherwise
  waited its whole 30 s upgrade). A cut forward port stays: walnut-net keeps one per member and has
  no op to release it, so the next dial reuses it. A `net.*` request that finds walnut-net's control
  socket gone or refused (ENOENT, ECONNREFUSED: its lease ran out at a wake, or it was ended as hung)
  asks the supervisor whether its pid is still there and waits up to 10 s for the next walnut-net
  (`net-core-commands.ts`); that look never counts a missed hello. A host op's dial (`host_exec`,
  `host_http`, `host_mcp`) that meets a link on its way back waits within its own 15 s
  (`core/hosts/dial-wait.ts`) by joining the loop's attempt or the one it scheduled, never dialling
  itself; only a link down less than 2 minutes of awake time (a sleep counts one short step), whose
  next attempt is due within the call's time, is waited for, and the call's time is counted awake
  too. A host with a door (`door_daemon_calls`) answers there first, as before; a link back up that
  answers no check is refused `silent` at once; and a link that stops coming back on a standing
  cause (a login, a changed host key) answers with that cause.
- A dial through the forward port that reached the machine but heard nothing back in time says
  "did not answer in time" (kind `timeout`), never that the Walnut server there did not start; a
  reset with the machine reached (walnut-net there found no server listening) is the one case read
  as the server (`net-link.ts` `explainNetDialFailure`). A reconnect whose last failed dial began
  before this machine woke reads "This Mac just woke and is reconnecting" instead of that failure
  (`daemon-reconnect-cause.ts` `wokeSinceAttempt`, `host-problem.ts` `lastAttemptLine`).
- A daemon connection says whether it still hears its peer (0.3.3, control protocol 4,
  `liveness.rs`). The machine that dials sends a keep-alive after 1 s of silence (iroh's default
  is 5 s; a phone's connection keeps it), so a healthy path hears something every second plus a
  round trip. One that has heard nothing for `max(4 s, 1 s + 4 round trips)` (7 s at the 1.5 s
  round trips of a slow wireless network, room for a lost keep-alive and its retransmission on a jittery
  path) is quiet; the side that accepted it counts on 6 s instead of 1 s, since an older machine
  that dialled it keeps iroh's 5 s keep-alive. Only what arrives is measured: a path whose uplink
  alone died while the peer still sends reads as live a while longer. A quiet one's link in `net.status` says `live: false` (with
  `quietMs` and `quietBoundMs`), which every reader takes as not linked (`net-link-up.ts`), and a
  new stream is not put on it (`node.rs` `connection`): a fresh connection is dialled, and the
  quiet one is retired as after a sleep. Nothing is closed for being quiet, so a slow path that is
  only late loses no stream; the bound leaves room for a lost keep-alive and its retransmission.
  Before this QUIC's 30 s idle timeout was the only judge: in a short upstream outage
  the Mac's walnut-net reported a dead link as linked for up to 30 s, and a
  Walnut dial put on it hung its full 30 s.
- A network change the Walnut server sees (its addresses changed, `host-wake-signal.ts`) reaches
  walnut-net: `net.recheck` (capability `net-recheck-v1`) sends the control op `network-change`,
  and walnut-net tells iroh and dials every member fresh as after a sleep, once per 5 s burst. An
  older walnut-net (protocol 3) is left alone.

## A worker held in a blocking call (0.4.1)

2026-12-19, a busy Linux dev host: history reads of its sessions were slow on the link, not on
the file (the Mac logged 585 slow reads of that host in two days, 2 to 11 s on the link, the
file read 24 ms). iroh's network monitor lists the machine's interfaces over rtnetlink on a
worker of walnut-net's runtime each time an address or a route changes there (43 scans in 15
minutes), and the kernel held that worker for 1.5 to 1.9 s at a time while another process had
its routing lock. A tokio worker that wakes with one task does not wake another worker, so the
second worker slept on, nobody read the sockets or ran a timer, and every link of the machine
stood still as long as the scan was held: its control socket answered nothing for 2.0 and 2.6 s
in those windows, and in an earlier capture the Mac heard nothing from that host for 2 to 9 s at
the end of 15 of 15 slow reads while its other two hosts, on the same relay connection, stayed
live.

- `native/walnut-net/src/runtime.rs`: walnut-net runs on a runtime with a keeper, a plain
  thread that hands the runtime an empty task every 50 ms. The task goes through the runtime's
  shared queue, which wakes a sleeping worker, and that worker then reads the sockets the held
  one left. Four workers instead of two: only all four held at once stop the runtime.
- `status` says it under `runtime`: `held` (a worker in one call for 250 ms or more) and
  `stalls` (nothing ran for 250 ms or more: every worker held, or the process got no CPU), each
  with `count`, `worstMs`, `lastMs`, `lastAt`. Each kind writes one log line per 30 s. A machine
  with many `held` and no `stalls` is one where the keeper does its work.
- Measured on that host, an idle 0.4.0 and an idle 0.4.1 side by side for 15 minutes, each asked
  for `status` every 100 ms: 0.4.0 took 250 ms or more 13 times (worst 4,735 ms), 0.4.1 never
  (worst 43 ms) while it counted 17 held workers (worst 4,812 ms) and no stall. The keeper cost
  about 0.3% of one core there.
- More workers alone change nothing (tokio 1.54.1: an echo waited the whole 2 s of a hold with 2
  workers and with 4; 43 ms with the keeper).
- What it does not cover: a task the held worker itself woke just before it was held waits in
  that worker's own slot, which no other worker takes from, until the hold ends (tokio has no
  stable switch for that slot). The monitor's scan wakes nothing before it blocks.

Tests: `native/walnut-net/src/runtime.rs` (an echo answers within 1 s while 1, 2 and 3 of the 4
workers are held 3 s, which fails without the keeper at 3 s; all four held is one stall),
`liveness_tests.rs` `a_worker_held_in_a_blocking_call_does_not_stop_the_link` (a real link whose
peer has a worker held 4 s). `cargo test` runs in no GitHub workflow: the maintainer's land check
runs `cargo test --locked` when a change touches `native/walnut-net/`; anywhere else run it by
hand. The guard every land runs is `tests/providers/net-runtime-keeper.test.ts`: no module of
walnut-net builds a runtime of its own, and `runtime::build()` starts the keeper.

## Containers that come and go (0.4.2)

After 0.4.1 the same dev host still went silent now and then: in 15 minutes the Mac once heard
nothing from it for 1,761 ms, in the same second as an interface scan the kernel held for 1.0 s.
The keeper could not help: the task that was held is the one that sends.

- netwatch counts every interface on Linux, so each container that starts or stops (a veth pair
  appears or goes) is a major network change to iroh. Measured there with an idle walnut-net
  logging iroh's link changes: 63 in 10 minutes, all 63 major; between one state and the next
  only `veth*` interfaces came or went (75 of them) while `eth0` never changed. Later 10 minute
  runs there had 123, 44 and 51, all major.
- On a major change iroh rebinds its sockets, checks its relay connections, resets its resolver
  and probes the network again. The rebind and the relay check each make iroh's relay actor list
  the interfaces over rtnetlink (iroh 1.4.1 `relay/actor.rs` `send_check_connection`), and that
  actor is the task that forwards every outgoing packet of the relay path. While the kernel
  holds its scan, the machine sends nothing on that path.
- `native/walnut-net/vendor/netwatch` is netwatch 0.19.3 with one change (`VENDORED.md` there):
  on Linux, `State::is_major_change` leaves container plumbing out. That is an interface that is
  not the default route's and either has no address but link-local ones (the host side of a
  veth pair, a VM's tap) or is a bridge a container tool keeps (`docker*`, `br-` and 12 hex
  digits, `podman*`, `virbr*`, `lxcbr*`, `lxdbr*`, `cni*`, `flannel*`, `kube-ipvs*`). A container
  is then a minor change: iroh probes the network again (no packet while its relay connection
  is up) and tells QUIC, which pings each path; no rebind, no relay check, no scan in the relay
  actor. The machine's own interfaces (`eth0`, a VPN, Wi-Fi, `br0`, `br-lan`), an interface
  that gains a routable address, and the default route's interface are major as before.
- iroh has no switch for this, so the crate is replaced with `[patch.crates-io]` in
  `native/walnut-net/Cargo.toml`. When iroh moves to another netwatch the copy moves with it
  (`tests/providers/net-vendored-netwatch.test.ts` fails until it does).

Measured side by side for 10 minutes on that host, each logging iroh's link changes: the
released 0.4.1 saw 51 changes, all 51 major; 0.4.2 saw 51 changes, none major.

## Across a server restart (experiment `net_survives_restart`, off by default)

A host whose updates hand over (experiment `host_update_handover`) keeps its walnut-net this way at every
restart of its server, whatever this experiment says.

Today the server starts walnut-net with `--exit-on-stdin-eof` and stops it when it shuts down, so
every restart of the server (a deploy) drops every host link for about 8 s (2026-12-11: 15 restarts,
walnut-net "stopping SIGTERM" 0.1 to 0.2 s after each). 0.4.0 (control protocol 5,
`native/walnut-net/src/instance.rs`) has what a later server needs to keep it running instead;
none of it is on until a server asks:

- `run --lease-secs N` (1 to 3600): no stdin watch unless `--exit-on-stdin-eof` is also given,
  and it ends by itself once no `hold` came for N seconds (counted while the machine is awake),
  so one that no server takes over is never left behind. Each time the lease runs out across a
  sleep, or 2 s or more after its end (the process could not run), it starts over from then
  (0.4.3), so with no server it ends after one N of awake time with no sleep or stall: the
  awake clock is not all awake time, as a hibernation counts on it too (2026-12-21 on the Mac: a
  935 s Low Power Sleep counted 98 s, the 45 s lease ran out at the wake while the server held it
  every 5 s, and every host link waited about 50 s for a new walnut-net).
- `{"op":"hold"}` starts the lease over; `{"op":"hello"}` says its pid, version, protocol, the
  path and SHA-256 of the binary it runs (hashed at start, with a lease only, so today's start reads
  nothing more), the SHA-256 of the config text it runs, and its lease. Without a lease both only
  answer (`lease: null`, `sha256: null`). `{"op":"stop"}` ends it as a SIGTERM would, so a server
  that took one over never signals a pid that may be someone else's by then.
- With a lease it writes `running.json` (0600) beside its config before its ready line: pid,
  start, version, protocol, binary, config, control socket, lease; on exit it removes it (only
  while it still names it) before its control socket, so a successor's is never removed. A crash
  leaves it behind: a server trusts it only while `hello` on its socket answers the same pid.
- Its stderr goes to whatever the server gave it: with a lease, `walnut-net.log` itself (below).
- A second walnut-net on the same control socket refuses to run while one answers there, before
  it binds an endpoint or writes anything (`control.rs` `bind`).

The server side (`src/providers/net-adopt.ts` judges and watches, `net-takeover.ts` decides at
start, `net-core.ts` supervises, `net-core-commands.ts` holds the `net.*` commands, `net-fetch.ts`
the download), only with the experiment `net_survives_restart` on (its own switch: "every
experiment on" leaves it off; capability `net-adopt-v1`). A host's Walnut server gets it from the
leader in `net.configure` (`survivesRestart`, sent only to a host with the capability, so it
reaches a host at the next member-list push) and keeps it in `survives-restart` beside the config
for its next starts; `WALNUT_NET_SURVIVES_RESTART=1` also turns it on:

- **Start:** detached (its own session and process group: a signal to the daemon's group passes it by), stdin
  closed, stderr appended to `walnut-net.log` (the supervisor copies it to `.1` and cuts it past
  1 MB on its hold clock), `--lease-secs 45`. A walnut-net older than 0.4.0 ignores the flag and
  says an older protocol in its ready line: it is ended at once and started as before.
- **Hold:** `hold` every 5 s (a third of the lease when that is shorter).
- **Shutdown drain:** `netSupervisor.shutdown()` leaves a leased walnut-net running, unheld; off, or
  one with no lease, it is stopped as before.
- **The next daemon's start:** `hello` on the control socket. It takes the one running over when
  it answers protocol 5 or later with a lease, `running.json` names the same pid, that pid's start
  time can be read (Linux `/proc/<pid>/stat`, macOS libproc, else `ps -o lstart=`; every later
  signal to the pid is checked against it), and its binary's SHA-256 is that of the walnut-net this daemon would start (the file
  streamed, never read in one go; while this version still downloads, that of the older download,
  so a version bump drops the links once, not twice). Then: no new start, a reload only when the config's SHA-256
  differs, and a watch: `hello` (same pid) and `hold` every 5 s. Its pid gone is its exit; two
  missed hellos end it (`stop`, then SIGTERM and later SIGKILL after the start-time check) and its
  exit is reported only once the pid is gone, so two never run on one key. One that keeps its pid
  2 s after a SIGKILL that was sent never runs again (2026-12-17: one lived 49 s past its SIGKILL
  after a wake, its flow-diverted sockets closed only as it finally exited, and every host link
  waited): its control socket is unlinked, only while the path still names the listener it bound
  (its listener still takes connections, and a new walnut-net refuses to bind where one does), its
  end is reported at once and the next starts beside it; its pid is watched until it goes, only to
  log it (`STUCK_AFTER_KILL_MS`, net-adopt.ts and net-end.ts; the same for a child the daemon
  started, for one asked to restart that is still there 5 s on, and for one not taken over at the
  start, clearRunning). Beside it the new one cannot have its UDP port: it binds another and keeps
  it (a host with no relay is then dialled at a new port; with a fixed `bindPort` the new one
  cannot bind and backs off until the old one goes). The
  relay makes the newer connection of a key active (iroh-relay `Clients::register`); should the new
  one drop while the old is still held, the relay makes the old one active again until it goes.
  An exit restarts with
  the usual backoff (after a reload that needs a new endpoint: looked at every 200 ms and started
  again at once). A good `hello` is followed by a `hold` at once, before the slower checks, so a
  loaded host's hashing cannot run the lease out.
- **Not taken over:** a leased one (a changed binary, a running.json that names another pid) is
  asked to `stop` over its socket, then SIGKILLed by pid only if it still answers 10 s later and its
  start time is unchanged; an older or unleased one is only waited for (10 s); then a new one starts.
- **Ending one taken over** (`enabled: false`, a binary update, the daemon's `stop`): `stop` on its
  socket, SIGTERM or SIGKILL to its pid only after the start-time check. Never a group, never a name.
- **Turning it off:** a daemon with it off that finds `running.json` (only a leased walnut-net writes
  one) asks that walnut-net to stop before it starts its own, so the network does not wait out the
  lease. A release from before this step does not look: its start is refused ("another walnut-net
  already runs") and backs off until the lease ends, about 45 to 75 s with no host links, once.

Tests: `native/walnut-net/tests/lease.rs` (the built binary), `tests/providers/net-adopt.test.ts`
(a stand-in walnut-net that outlives its supervisor: take over, changed binary, mismatched pid,
crash, a hung one, restart on reload, `enabled: false`, the experiment turned off after being on,
an older download kept while this version downloads, the leader's word), `tests/providers/net-lease-dormant.test.ts`
(off: today's start and drain), `tests/providers/net-restart-e2e.test.ts` (two daemons and real
walnut-nets across a daemon restart: no link drop on, a new link off, a new binary, the experiment
turned off after being on).

## Limits

- A joined machine learns the Mac's id and the relay from the Mac, over the link itself.
  A new Mac (a new key) or a companion at a new address cannot reach the machines that
  joined before: run a new invite on each.
- An older Walnut reads a machine's row as an SSH host whose name never resolves (it fails
  at once). Its Remote Hosts editor may save the row without `transport` and `endpoint`;
  this version takes such a row back by its hostname and the machine's name (the row's
  label, else its name).

## Where things live

| What | Path |
|---|---|
| A machine's key, config and log | `~/.local/state/open-walnut/net/` for the user's own daemon (the login service or not; never moved by `XDG_STATE_HOME`, so one machine has one key), else `<daemon dir>/net` |
| The downloaded walnut-net | `<net state>/bin/walnut-net-<version>` (this version and one older) |
| The member list | the companion's `${XDG_STATE_HOME}/open-walnut/net-members.json` (outside its synced data) |
| The Mac's settings | `net.enabled`, `net.relay`, `net.hub_ports`, and with no companion `net.joined`, in `config.yaml` |
| A machine's hub forwards | `hub-forwards.json` in its net state dir (above) |

## Releases

walnut-net is published as the prerelease `walnut-net-v<version>` by
`.github/workflows/walnut-net.yml`, which builds a new version as soon as a push to main
moves it (or by hand; a published version is never changed). The join workflows wait for it
and a Walnut release holds until it is out (`scripts/net-release-ready.sh`).
A daemon whose install has no walnut-net downloads its platform's file from there and
checks it against `NET_BIN_SHA256` in `src/providers/net-binary.ts`, else that release's
`SHA256SUMS`. `WALNUT_BUILD_NET=1 bash scripts/build-daemon.sh` builds it locally with cargo.

## Setting up the companion

`scripts/cloud/setup.sh` runs `scripts/cloud/net-relay.sh`: the official iroh-relay 1.4.1
build (pinned SHA-256), the relay and address discovery units (a throwaway user, no
capabilities, nothing writable), and the env Walnut needs to hand machines their config.
The AWS stack (`infra/lib/walnut-cloud-stack.ts`) opens UDP 7842. On a companion whose
firewall does not, machines still connect, through the relay on 443.

## What rides which stream

walnut-net carries every connection to a machine's forward port as a QUIC stream of its own, so
the Mac keeps its bulk bytes off the stream its commands and pongs ride:

| Connection to the port | Carries |
|---|---|
| the session socket | commands, their answers, events, pongs; the small copies bound to it (`triggers.configure`, `bridge.configure`) |
| the bulk socket | file reads and writes, the replicas, the notes' pictures, and the whole host copy sent `bind: false` (`host-slice-unbound-v1`; `DaemonConnection.bulkOnOwnNetStream`); every upload (`fs.writePart`, `upload.part`, `attachments.put`, `replica.put`) on the uplink's one pace (`link-upload-pace.ts`) |
| the stream lane (`stream-lane-v1`, while a host server runs there) | every byte stream: the follower's copies, a session's channel and calls, a page from the host server (`DaemonConnection.netLaneForward`) |

On one connection, `src/lib/link-window.ts` keeps each stream to its window and all streams of
the link to 1 MiB in flight, so a command waits behind at most that much; the lane takes the
streams' bytes off the session socket altogether, which counts on a thin uplink (1 MiB is 32 s at
256 kbit/s). The daemon keeps the same room for its own port and terminal streams of each link
(`stream-relay-core.ts`, `pty-stream-core.ts`, `rooms`): a source with a piece in flight pauses
while its link has 1 MiB counted, a terminal by stopping its foreground group. A reader that
stopped counts one piece: the link is ordered, so once a later piece of any stream is acked, a
stream with no ack for 3 s whose bytes that ack proved delivered counts at most one piece against
the others (its own window still holds it). Every other unacked byte counts: freeing ordinary
streams whose acks were only behind kept the drill's 256 kbit/s uplink fuller, and session starts
there waited longer.
A session's catch-up replay after a reconnect (`daemon-session-replay.ts`) reads its stream file
in 64 KB pieces and sends the next only while the session socket holds under 256 KB unwritten;
the attach answers after the last replayed line (outside the daemon's command drain, so a
swap never waits on a slow replay), and the session's events meanwhile (live lines, its exit)
follow the answer. A terminal the link's room stopped goes on once the link is half empty, not
at every ack. Past the daemon's socket, walnut-net's QUIC stream window (about 1.25 MB by default)
still holds what the link has not carried yet.

A stream of its own keeps a frame from waiting behind another stream's frame inside walnut-net,
not behind its bytes in the uplink's queue: whatever the bulk socket writes at once leaves through
the same queue as the session socket's commands and pongs. So a file part written to a machine
goes as slices of about 250 ms of the pace every upload of this Mac shares (SSH and link alike,
`upload-yield.ts`: it follows the host links' ping times, grows while they are quiet and halves
when their frames queue), each slice written only once the pace lets it go
(`src/providers/link-upload-pace.ts`). 2026-12-10: a Walnut server update went up as 256 KB frames,
48 MB a try, and the machine's history reads took 8 to 9 s while it ran. Every bulk upload takes that
pace (`DaemonConnection.BULK_UPLOADS`): a session's uploaded file (`upload.part`) and a note's
picture (`attachments.put`) in base64 slices the same way (`LINK_PART_SHAPES`), and a replica batch
(`replica.put`, at most 512 KB of whole files) whole once the pace let its bytes through.

The host copy goes as what changed since the one the daemon holds (`host-slice-delta-v1`,
`src/providers/host-slice-delta-core.ts`): the daemon checks it makes the copy the Mac named and
otherwise asks for the whole one. A daemon without one of these capabilities gets what it had
before: the copy bound on the session socket, the streams there too. A stream open waits for its
answer as long as the link's round trip asks, and longer while the link is busy bringing other
bytes (`openWhileHearingMs`, up to 45 s). The lane's bytes count for the link's liveness as the
bulk socket's do (`laneHeardAt`): a read's probe takes them as an answer, and a quiet check, which
takes only the session socket's answer, still leaves a link whose lane hears up. Guards:
`tests/providers/net-host-own-streams.test.ts`, `tests/providers/daemon-connection-quiet-link.test.ts`.

## Trying it on a bad network (net-sim)

`scripts/net-sim/` runs a leader and a follower host as two docker containers on two internal
networks, linked by walnut-net through a relay of their own, with tc netem shaping the link
(public Wi-Fi, 10% loss, a thin or choked uplink, a blackout, a network change, sleep and
wake). It measures what a person feels (host_exec, a session's start and first answer,
history reads) against the link's own floor, and the leader's bytes on the wire. Linux with
docker only, never on the Mac and never against a running Walnut.

```bash
NETSIM_DIR=/tmp/netsim-$USER NETSIM_SEED_TASKS=200 scripts/net-sim/netsim.sh up   # a busy leader
scripts/net-sim/netsim.sh load 3            # three busy sessions on the host
scripts/net-sim/netsim.sh measure public-wifi lossy choked-uplink clean
cat /tmp/netsim-$USER/results/summary.md
scripts/net-sim/netsim.sh down
```

Compare a change by running the same profiles from its tree (`NETSIM_REPO=<tree>`) into its own
`NETSIM_RESULTS` dir, twice each; the box's own load shows up as Walnut time, so measure
`clean` in the same run. Profiles, knobs and limits: `scripts/net-sim/README.md`.

## Knobs

| Env | Meaning |
|---|---|
| `WALNUT_NET_BIN` | Use this walnut-net |
| `WALNUT_NET_CC=bbr` | walnut-net's QUIC paths use BBR instead of Cubic (walnut-net reads it from its environment; the Walnut server that starts it passes `cubic` when its own environment names none) |
| `WALNUT_NET_STATS_SECS=<n>` | walnut-net logs each connection's congestion state (`path stats`) every n seconds |
| `WALNUT_NET_NO_DOWNLOAD=1` | Never download it |
| `WALNUT_NET_SURVIVES_RESTART=1` / `0` | walnut-net outlives the daemon and the next one takes it over (a host's Walnut server also takes the leader's experiment `net_survives_restart` from `net.configure`), or never |
| `WALNUT_NET_LEASE_SECS=<n>` | The lease a walnut-net outliving its daemon is started on (3 to 3600; tests; default 45) |
| `WALNUT_NET_RELEASE_BASE_URL` | Where releases are downloaded from |
| `WALNUT_NET_ALLOW_HTTP_RELAY=1` | Let walnut-net use a plain-HTTP relay (tests) |
| `WALNUT_NET_ALLOW_HTTP_JOIN=1` | Let `walnut net join` talk to a plain-HTTP companion (tests) |
| `WALNUT_JOIN_DAEMON_DIR` | `walnut net join` uses the daemon in this dir and installs no service (tests) |
| `WALNUT_NET_DAEMON_UPDATE=0` | The Mac never updates a joined machine's daemon by itself (`host_daemon_update` still does) |
| `WALNUT_NET_ACTIVE=1` / `0` | Run the network on a test or throwaway server (off there by default: its copied config would put a test key in the Mac's place), or never |
| `WALNUT_NET_RELAYS`, `WALNUT_NET_RELAY_TOKEN_FILE`, `WALNUT_NET_RELAY_ROOT_FILE` | The companion's relay settings (written by `net-relay.sh`) |
