# net-sim: Walnut on a bad network

A repeatable drill of an unstable network between two Walnut servers, linked the way a real
install links them: a leader (the Mac's role) reaches a follower host (a dev box) over
walnut-net, through a relay of its own, never a public one. The network between them is
shaped per profile, and a measurement records what a person and a session feel.

Runs on a Linux box with docker. Never on the Mac, never against a running Walnut.

```
 leader container (lan-a)                    relay container (lan-a, lan-b)            follower container (lan-b)
 Walnut server (this tree, startServer)      iroh-relay 1.4.1, plain HTTP :3340        Walnut daemon (daemon-standalone.ts)
  + its daemon + walnut-net  ── QUIC over the relay ──────────────────────────────── walnut-net
  + measure.ts (loopback API calls)          tc netem: what reaches the leader         + the follower server the leader's
 tc netem: what the leader sends                                                          host-server manager sets up
                                                                                          + a mock `claude`
```

- Every machine is a container of one image (`image/Dockerfile`), with this tree mounted read-only
  at `/repo` and its own `/sim` (HOME, daemon dir, logs).
- The two networks are `docker network create --internal`: no route out, so nothing outside is
  reached, the n0 relays included. Leader and follower share no network, so the only path is
  the relay (the path the real link took in the incident this was built for).
- Each walnut-net gets its config through its own daemon's `net.configure` (what `net-mac.ts`
  sends on a real Mac): relay `http://relay:3340`, the other machine as a member.
  `WALNUT_NET_ACTIVE=0` keeps the leader's own network sync out of it.
- The leader's host-server manager installs nothing (`WALNUT_HOST_SERVER_APP_DIR` points at a
  stand-in install that runs `/repo/src/cli.ts`); it sends `server.configure` and the host's
  daemon runs the follower, as on a real host.

`cc-ab/` beside this runs only walnut-net, two builds or two congestion controllers on one
shaped relay path, in about two minutes a run (`cc-ab/README.md`).

## Run

```bash
# A tree with node_modules (bun install), docker, and cargo or a walnut-net binary.
export NETSIM_REPO=/path/to/walnut          # default: the checkout this script is in
export NETSIM_DIR=/tmp/netsim-$USER         # run dir: machines, results
scripts/net-sim/netsim.sh up                # about 2 to 5 minutes the first time
scripts/net-sim/netsim.sh sweep             # every profile, about 20 to 25 minutes
cat "$NETSIM_DIR/results/summary.md"
scripts/net-sim/netsim.sh down              # removes the containers, networks, machines' dirs
```

One profile: `netsim.sh measure public-wifi`. Shape the link by hand while you poke at it:
`netsim.sh profile lossy`, then `netsim.sh profile clean`. `netsim.sh status` shows the
containers, the link's path and the qdiscs; `netsim.sh logs leader|follower|relay`.

Measure another tree (a fix in another clone): `down`, then `NETSIM_REPO=<that tree> up` and the
same `sweep`. walnut-net is built from `$NETSIM_REPO/native/walnut-net` unless `NETSIM_NET_BIN`
names a binary. Give each run its own `NETSIM_RESULTS` dir to compare them.

An empty leader is the light case. A leader with a user's worth of work shows what Walnut's own
traffic does to the link; the incident this was built for needed it (the light case answers
host_exec in under a second on public Wi-Fi, the real one took 6 to 33 s):

```bash
NETSIM_SEED_TASKS=200 netsim.sh up    # 200 tasks with a session on the host each, a Board on every tenth
netsim.sh load 3                      # 3 busy sessions on the host, and a task or Board edit every 10 s
NETSIM_RESULTS=$NETSIM_DIR/results-busy netsim.sh sweep
```

Knobs: `NETSIM_RUNS` (steady probe sets, default 30), `NETSIM_PROBE_GAP_MS` (one set every 2000 ms, so a
run spans a minute and meets a busy leader's bursts), `NETSIM_SEED_TASKS` (0), `NETSIM_SEED_BOARD_KB`
(40), `NETSIM_CHURN_S` (10; 0: no edits), `NETSIM_BLACKOUT_S` (45), `NETSIM_SLEEP_S`
(60), `NETSIM_EVENT_AT_S` (20), `NETSIM_OUTAGE_S` (20, `satellite-outage`), `NETSIM_EVENT_READS` (1 in `NETSIM_ENV_LEADER`: an event run also reads a session's history every 2 s, as an open session page does), `NETSIM_IN_PROCESS_DAEMON` (the leader's daemon in its server's
process, the default, or `0`), `NETSIM_ENV_LEADER` / `NETSIM_ENV_FOLLOWER` (more `export`
lines for a machine, e.g. `"WALNUT_X=1"`), `NETSIM_PREFIX` (names, default `nsim`).

## Profiles

| Profile | Leader uplink (its own egress) | Leader downlink (relay egress to it) | Event |
|---|---|---|---|
| `clean` | none | none | |
| `public-wifi` | 105 ms +-65 ms paretonormal, 1.5% loss, 20 Mbit | same | |
| `lossy` | 20 ms, 10% loss | same | |
| `thin-uplink` | 30 ms, 1 Mbit/s, 400-packet queue | 30 ms, 20 Mbit | |
| `choked-uplink` | 60 ms, 1% loss, 256 kbit/s, 300-packet queue | 60 ms, 1% loss, 20 Mbit | |
| `blackout` | clean | clean | at 20 s, 100% loss both ways for 45 s |
| `satellite-outage` | 550 ms +-100 ms, 20 Mbit (`satellite`) | same | at 20 s, 100% loss both ways for 20 s (`NETSIM_OUTAGE_S`) |
| `network-change` | clean | clean | at 20 s the leader leaves its network and comes back at another address (the relay keeps its own) |
| `sleep-wake` | clean | clean | at 20 s the leader is frozen (`docker pause`) 60 s and wakes at another address |

## What is measured (`node/measure.ts`)

- Steady profiles send one set of probes every 2 s for a minute; the rows below are per probe.
- `icmp`, `relayHttp`: the network itself (ping and `GET /ping` of the relay).
- `linkFloor`: a ping on a socket of our own through the same walnut-net forward port to the
  host's daemon. Network + relay + walnut-net, no Walnut server: the floor.
- `hostExec`: `POST /api/v1/hosts/simdev/exec {"command":"echo ok"}` as a session (the path
  `host_exec` takes). `hostExec - linkFloor` is what Walnut adds.
- `sessionStart`, `firstReply`, `historyRead`: a session started on the host (it runs its
  sessions there, so this goes through the follower), its first answer, three history reads.
- Event profiles probe every 2 s and report the time from the mend to the first answer and to
  "back to normal" (three answers in a row under 3x the clean p50).
- Log lines of the leader per run: `no answer from the follower`, `does not answer reads`,
  reconnects, stale pongs, lines resent, walnut-net's relay dials.

- The leader's bytes up and down on its interface per run (`/sys/class/net`), so a run shows
  how much of the uplink Walnut's own copies take.

Output: `results/<profile>.json` (every probe), `results/summary.json`, `results/summary.md`.

## Limits

- The relay is plain HTTP (the real one is HTTPS behind a proxy): a reconnect here costs one
  round trip less than it does for real.
- No address discovery (QUIC on UDP 7842) and no direct path: every byte goes through the relay.
- One leader with little data: the copy and replica rounds a real Mac sends are small here.
- The box is shared: CPU load from other work shows up as Walnut time. Run `clean` in the same
  sweep and compare against it.
