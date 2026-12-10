# cc-ab: walnut-net alone, A/B

net-sim (one directory up) runs two whole Walnut servers. This one runs only walnut-net, so two
builds or two congestion controllers can be compared on the same shaped relay path in about
two minutes a run, with nothing of Walnut's own in the numbers.

```
 leader (lan-a)                         relay (lan-a, lan-b)          follower (lan-b)
 walnut-net + measure.py                iroh-relay, plain HTTP        walnut-net + backend.py
   forward port ── QUIC over the relay's TCP connections ─────────────── stand-in server
 tc netem: what the leader sends        tc netem: what reaches the leader
```

- `backend.py` answers `G <id> <n>` with n bytes (a history read) and takes `U <id> <n>` (an upload).
- `measure.py`: four phases of `CC_PHASE_S` seconds (default 30): idle, download (0.8 MB reads back
  to back), upload (4 MB uploads), both. Small calls (300 bytes) every 200 ms on their own stream
  throughout: p50 / p95 per phase, read and upload KB/s.
- `measure2.py`: `CC_TOTAL_S` seconds of a busy link: small calls every 200 ms, reads of 0.3 to
  1 MB at random on three streams, an upload of 2 to 9 MB about every 20 s; per minute and total.
- `ccab.sh compete start|stop`: a plain TCP upload from the leader to the relay box beside
  walnut-net, the way another upload on the same uplink (another app, a sync) fills it.
- `CC_STATS=2` makes a walnut-net that has it log `path stats` every 2 s (cwnd, BBR's bandwidth
  estimate, lost packets) to `$CCAB_DIR/<machine>/net.log`.

## Run (a Linux box with docker)

```bash
scripts/net-sim/netsim.sh up && scripts/net-sim/netsim.sh down   # builds the image once (nsim-machine:1)
mkdir -p /tmp/ccab-bins && cp <walnut-net builds> /tmp/ccab-bins/  # e.g. walnut-net-0.3.0, walnut-net-new
cp <iroh-relay 1.4.1> /tmp/ccab-bins/iroh-relay                   # netsim.sh up downloads one into $NETSIM_DIR/bin
export CCAB_BINS=/tmp/ccab-bins
scripts/net-sim/cc-ab/ccab.sh up
scripts/net-sim/cc-ab/ccab.sh run a walnut-net-0.3.0 cubic walnut-net-0.3.0 cubic rtt50
scripts/net-sim/cc-ab/ccab.sh compete start          # the leader's uplink busy with another upload
scripts/net-sim/cc-ab/ccab.sh run b walnut-net-new bbr walnut-net-new bbr rtt50
scripts/net-sim/cc-ab/ccab.sh compete stop
scripts/net-sim/cc-ab/ccab.sh down
```

The third and fifth arguments of `run` are each side's `WALNUT_NET_CC`. Results:
`$CCAB_DIR/results/<tag>-<profile>.txt` (default `CCAB_DIR=/tmp/ccab-$USER`).

## Profiles (the leader's side; the follower's is clean, as a data-centre host's)

| Profile | Leader uplink | Leader downlink |
|---|---|---|
| `rtt50` | 25 ms, 20 Mbit/s | 25 ms, 50 Mbit/s |
| `rtt50-thin` | 25 ms, 5 Mbit/s | 25 ms, 50 Mbit/s |
| `rtt50-norate` | 25 ms | 25 ms |
| `wifi50` | 25 ms +-8 ms, 0.3% loss, 20 Mbit/s | 25 ms +-8 ms, 0.3% loss, 50 Mbit/s |
| `clean` | none | none |

Every queue holds 2000 packets, so a full uplink adds about a second of delay, as a home
router's does.

## What it showed (2026-12-10: walnut-net 0.3.0, 0.3.1 with each controller, 0.3.2)

`rtt50`, `measure.py`, 20 s phases. Reads and uploads in KB/s, small calls p50 in ms.

| Leader / follower | Download phase: read | Upload phase: upload, small p50 | Both: read, upload |
|---|---|---|---|
| 0.3.0 (Cubic) both | 4097 | 2218, 493 | 1354, 2223 |
| 0.3.1 Cubic both | 4161 | 2224, 499 | 1399, 2218 |
| 0.3.1 BBR both | 2397 | 1499, 71 | 2028, 2011 |
| 0.3.1 Cubic leader, BBR follower | 2000 | 2224, 477 | **76**, 2162 |
| 0.3.2 (no `WALNUT_NET_CC`) both | 4151 | 2218, 491 | 1364, 2227 |

The same with `compete start` (a plain TCP upload filling the leader's uplink):

| Leader / follower | Read | Upload |
|---|---|---|
| 0.3.0 (Cubic) both | 306 | 390 |
| 0.3.1 Cubic both | 374 | 326 |
| 0.3.1 BBR both | **77** | **30** |
| 0.3.1 BBR leader, Cubic follower | 493 | **30** |
| 0.3.2 (no `WALNUT_NET_CC`) both | 313 | 390 |

`wifi50`, `measure2.py`, 180 s (the relay's TCP is the bottleneck and walnut-net is all of it):
BBR both kept small calls at 143 ms p50 where Cubic both took 1459 ms, reads 209 against 244 KB/s.

So BBR keeps queues short while walnut-net is alone on the link, and its sends collapse 4 to 13
times as soon as anything else queues on the path, the other direction's traffic included. The
2026-12-10 production numbers were the second case (`docs/reference/host-network.md`, "A slow or
changing network"), so Cubic is the default again and BBR is `WALNUT_NET_CC=bbr`.
