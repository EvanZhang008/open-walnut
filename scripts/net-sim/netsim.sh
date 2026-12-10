#!/usr/bin/env bash
# net-sim: a leader Walnut and a follower host linked over walnut-net through a relay of our
# own, each machine its own container on its own network, with the network between them
# shaped by tc netem. See scripts/net-sim/README.md.
#
#   netsim.sh up                 build the image, start relay + follower host + leader, link them
#   netsim.sh profile <name>     shape the link now (the pair keeps running)
#   netsim.sh measure <name>...  shape it, measure, write <run dir>/results/<name>.json
#   netsim.sh sweep              every profile in order, then results/summary.md
#   netsim.sh load <n> [rate]    n busy sessions on the host (their output streams to the leader)
#   netsim.sh upload <json>      a Walnut server update's upload to the host over the link (node/upload-drill.ts)
#   netsim.sh upload-stop        stop it; its lines are in <run dir>/leader/run/upload-drill.out.jsonl
#   netsim.sh status | logs [leader|follower|relay] | down
#
# Env: NETSIM_REPO (the tree to run, with node_modules; default this checkout), NETSIM_DIR (run
# dir, default /tmp/netsim-$USER), NETSIM_PREFIX (container and network names, default nsim),
# NETSIM_NET_BIN (a walnut-net binary; default: built from NETSIM_REPO with cargo),
# NETSIM_RELAY_BIN (an iroh-relay 1.4.1 binary; default: the pinned release, downloaded once),
# NETSIM_BUN (default: bun on PATH), NETSIM_RUNS (steady probe sets per profile, default 30,
# one every NETSIM_PROBE_GAP_MS=2000), NETSIM_SEED_TASKS (a leader with that many tasks on the
# host, default 0), NETSIM_RESULTS (where results go, default <run dir>/results).
#
# Safety: the two networks are docker --internal (no route to the internet, so no public
# relay or anything else outside is ever reached); every container is named <prefix>-*, and
# `down` removes only those and the run dir it made. Nothing here touches a Walnut of the
# machine it runs on.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO="$(cd "${NETSIM_REPO:-$HERE/../..}" && pwd -P)"
P="${NETSIM_PREFIX:-nsim}"
DIR="${NETSIM_DIR:-/tmp/netsim-$(id -un)}"
IMAGE="$P-machine:1"
RUNS="${NETSIM_RUNS:-30}"
RESULTS="${NETSIM_RESULTS:-$DIR/results}"
IROH_VERSION=1.4.1
IROH_SHA256_X64=75254641e3fad7fcbac6dee4d485556fbe06ef708340a9d8810469270ba626b8
HOST_KEY=simdev
LEADER="$P-leader" FOLLOWER="$P-follower" RELAY="$P-relay"
NET_A="$P-lan-a" NET_B="$P-lan-b"
# shellcheck source=profiles.sh
. "$HERE/profiles.sh"

say() { printf '[net-sim] %s\n' "$*" >&2; }
die() { say "$*"; exit 1; }
dx() { docker exec "$@"; }
# A command in a machine as its own user, with the machine's env file.
mx() { local m="$1"; shift; docker exec "$m" bash -c ". /sim/env.sh; $*"; }

wait_for() { # wait_for <seconds> <what> <command...>
  local secs="$1" what="$2"; shift 2
  local end=$((SECONDS + secs))
  until "$@" >/dev/null 2>&1; do
    (( SECONDS < end )) || die "timed out after ${secs}s waiting for $what"
    sleep 1
  done
}

stage_bins() {
  mkdir -p "$DIR/bin"
  local bun="${NETSIM_BUN:-$(command -v bun || true)}"
  [[ -x "$bun" ]] || die "no bun: set NETSIM_BUN"
  cp -f "$bun" "$DIR/bin/bun"
  if [[ -n "${NETSIM_RELAY_BIN:-}" ]]; then cp -f "$NETSIM_RELAY_BIN" "$DIR/bin/iroh-relay"
  elif [[ ! -x "$DIR/bin/iroh-relay" ]]; then
    [[ "$(uname -m)" == x86_64 ]] || die "set NETSIM_RELAY_BIN (only the x86_64 relay is pinned here)"
    local tmp; tmp="$(mktemp -d)"
    curl -fsSL --retry 3 -o "$tmp/r.tgz" "https://github.com/n0-computer/iroh/releases/download/v$IROH_VERSION/iroh-relay-v$IROH_VERSION-x86_64-unknown-linux-musl.tar.gz"
    echo "$IROH_SHA256_X64  $tmp/r.tgz" | sha256sum -c --quiet -
    tar -xzf "$tmp/r.tgz" -C "$tmp" ./iroh-relay && mv "$tmp/iroh-relay" "$DIR/bin/iroh-relay" && rm -rf "$tmp"
  fi
  if [[ -n "${NETSIM_NET_BIN:-}" ]]; then cp -f "$NETSIM_NET_BIN" "$DIR/bin/walnut-net"
  else
    command -v cargo >/dev/null || die "no cargo: set NETSIM_NET_BIN to a walnut-net binary"
    say "building walnut-net from $REPO/native/walnut-net"
    CARGO_TARGET_DIR="${NETSIM_CARGO_TARGET:-$DIR/cargo-target}" cargo build -q --release --locked --manifest-path "$REPO/native/walnut-net/Cargo.toml"
    cp -f "${NETSIM_CARGO_TARGET:-$DIR/cargo-target}/release/walnut-net" "$DIR/bin/walnut-net"
  fi
  chmod 755 "$DIR/bin/"*
  "$DIR/bin/walnut-net" --version >&2
}

build_image() {
  local ctx; ctx="$(mktemp -d)"
  cp "$HERE/image/Dockerfile" "$DIR/bin/bun" "$ctx/"
  docker build -q -t "$IMAGE" --build-arg UID="$(id -u)" --build-arg GID="$(id -g)" "$ctx" >/dev/null
  rm -rf "$ctx"
}

# The files each machine starts from: its env, its bins, and (follower) the stand-in install the
# leader's host-server manager runs as the follower (WALNUT_HOST_SERVER_APP_DIR) and a mock CLI.
seed_machine() {
  local m="$1" d="$DIR/$1"
  mkdir -p "$d/home" "$d/run/daemon" "$d/bin"
  cp -f "$DIR/bin/walnut-net" "$d/bin/walnut-net"
  cat >"$d/env.sh" <<EOF
export HOME=/sim/home USER=sim SHELL=/bin/bash LANG=C.UTF-8 TZ=UTC
export PATH=/sim/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export NETSIM_MACHINE=$m WALNUT_DAEMON_DIR=/sim/run/daemon
export WALNUT_NET_BIN=/sim/bin/walnut-net WALNUT_NET_NO_DOWNLOAD=1 WALNUT_NET_ALLOW_HTTP_RELAY=1
export WALNUT_NO_AUTO_UPDATE=1 WALNUT_DISABLE_BACKGROUND_AI=1 WALNUT_LOCAL_CLAUDE_PROBE=0
EOF
  # Mock claude: the long-running stream-json CLI the replica tests use.
  cp -f "$REPO/tests/helpers/replica-mock-cli.cjs" "$d/bin/mock-claude.cjs"
  printf '#!/bin/sh\nexec /usr/local/bin/bun /sim/bin/mock-claude.cjs "$@"\n' >"$d/bin/claude"
  printf '#!/bin/sh\necho "ssh is disabled in net-sim" >&2\nexit 255\n' >"$d/bin/ssh"
  chmod 755 "$d/bin/claude" "$d/bin/ssh"
  if [[ "$m" == leader ]]; then
    cat >>"$d/env.sh" <<'EOF'
# Never the network sync of a real Mac (net-mac.ts): net-sim hands each walnut-net its config.
export WALNUT_NET_ACTIVE=0 WALNUT_NET_DAEMON_UPDATE=0 WALNUT_HOST_SERVICE_OFFER=0 WALNUT_DISABLE_SEARCH=1
export WALNUT_HOST_SERVER_APP_DIR=/sim/app WALNUT_HOST_SERVER_APP_COMMAND=/usr/local/bin/bun
export NETSIM_LEADER_PORT=3456
EOF
    echo "export NETSIM_SEED_TASKS=${NETSIM_SEED_TASKS:-0} NETSIM_SEED_BOARD_KB=${NETSIM_SEED_BOARD_KB:-40}" >>"$d/env.sh"
    [[ -n "${NETSIM_IN_PROCESS_DAEMON:-}" ]] && echo "export WALNUT_IN_PROCESS_DAEMON=$NETSIM_IN_PROCESS_DAEMON" >>"$d/env.sh"
  else
    mkdir -p "$d/app/dist"
    printf 'await import("file:///repo/src/cli.ts")\n' >"$d/app/dist/cli.js"
    printf '{"name":"netsim-app","type":"module","private":true}\n' >"$d/app/package.json"
  fi
  # Passed through as-is: a run may set the leader's or the host's knobs (NETSIM_ENV_LEADER="A=1 B=2").
  local extra_var="NETSIM_ENV_${m^^}"
  [[ -n "${!extra_var:-}" ]] && echo "export ${!extra_var}" >>"$d/env.sh"
  return 0
}

run_machine() { # run_machine <name> <container> <network> [alias]
  local m="$1" c="$2" net="$3" alias="${4:-}"
  docker run -d --init --name "$c" --hostname "$m" --network "$net" ${alias:+--network-alias "$alias"} \
    --cap-add NET_ADMIN --memory 4g --pids-limit 2048 \
    -v "$REPO:/repo:ro" -v "$DIR/$m:/sim" -e HOME=/sim/home "$IMAGE" sleep infinity >/dev/null
}

cmd_up() {
  command -v docker >/dev/null || die "docker is needed"
  docker inspect "$LEADER" >/dev/null 2>&1 && die "$LEADER exists: netsim.sh down first"
  mkdir -p "$RESULTS"
  [[ -d "$REPO/node_modules" ]] || die "$REPO has no node_modules (bun install there first)"
  stage_bins
  build_image
  # Each network with the subnet docker picks, made again with it named: a network with a named
  # subnet takes a fixed address (`--ip`), which the network-change event needs.
  local n sub
  for n in "$NET_A" "$NET_B"; do
    docker network create --internal "$n" >/dev/null
    sub="$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "$n")"
    docker network rm "$n" >/dev/null
    docker network create --internal --subnet "$sub" "$n" >/dev/null
  done

  # The relay box: on both networks as `relay`, plain HTTP (WALNUT_NET_ALLOW_HTTP_RELAY),
  # no access check and no address discovery (nothing else ever reaches these networks).
  mkdir -p "$DIR/relay/bin" && cp -f "$DIR/bin/iroh-relay" "$DIR/relay/bin/"
  printf 'enable_relay = true\nhttp_bind_addr = "0.0.0.0:3340"\nenable_quic_addr_discovery = false\nenable_metrics = false\n' >"$DIR/relay/relay.toml"
  run_machine relay "$RELAY" "$NET_A" relay
  docker network connect --alias relay "$NET_B" "$RELAY"
  docker exec -d "$RELAY" bash -c 'exec /sim/bin/iroh-relay -c /sim/relay.toml >>/sim/relay.log 2>&1'

  seed_machine follower
  seed_machine leader
  run_machine follower "$FOLLOWER" "$NET_B"
  run_machine leader "$LEADER" "$NET_A"
  wait_for 30 "the relay" dx "$LEADER" curl -fsS http://relay:3340/ping

  # The follower host's daemon (the source twin, as a host without the built binary runs it).
  docker exec -d "$FOLLOWER" bash -c '. /sim/env.sh; cd /sim/home; exec bun /repo/src/providers/daemon-standalone.ts --start >>/sim/run/daemon.out 2>&1'
  wait_for 90 "the follower's daemon" test -s "$DIR/follower/run/daemon/daemon.port"
  local fid lid
  fid="$(mx "$FOLLOWER" 'bun /repo/scripts/net-sim/node/rpc.ts /sim/run/daemon net.identity' | jq -r .endpointId)"
  [[ "$fid" =~ ^[0-9a-f]{64}$ ]] || die "no network id from the follower ($fid)"

  # The leader: its config names the host as a host-network machine that runs its sessions.
  mkdir -p "$DIR/leader/home/.open-walnut"
  cat >"$DIR/leader/home/.open-walnut/config.yaml" <<EOF
version: 1
user:
  name: Drill
defaults:
  priority: none
  platform: local
provider:
  type: claude-code
hosts:
  $HOST_KEY:
    hostname: $HOST_KEY.walnut-net.invalid
    label: $HOST_KEY
    enabled: true
    transport: net
    endpoint: $fid
    runs_sessions: true
    server_program: replica
    server:
      enabled: true
EOF
  docker exec -d "$LEADER" bash -c '. /sim/env.sh; cd /sim/home; exec bun /repo/scripts/net-sim/node/leader-boot.ts >/sim/run/leader.out 2>/sim/run/leader.err'
  wait_for 180 "the leader server" grep -q '"ready":true' "$DIR/leader/run/leader.out"
  grep '"ready":true' "$DIR/leader/run/leader.out" | tail -1 >"$DIR/leader/run/leader.json"
  wait_for 60 "the leader's daemon" test -s "$DIR/leader/run/daemon/daemon.port"
  lid="$(mx "$LEADER" 'bun /repo/scripts/net-sim/node/rpc.ts /sim/run/daemon net.identity' | jq -r .endpointId)"
  [[ "$lid" =~ ^[0-9a-f]{64}$ ]] || die "no network id from the leader ($lid)"
  printf '{"leader":"%s","follower":"%s"}\n' "$lid" "$fid" | tee "$DIR/leader/run/ids.json" >"$DIR/follower/run/ids.json"

  # Each walnut-net's config, through its daemon's own `net.configure` (what net-mac.ts sends),
  # the shape the user's own relay gives: custom relay, the other machine as a member there.
  local relay='"http://relay:3340"'
  mx "$FOLLOWER" "bun /repo/scripts/net-sim/node/rpc.ts /sim/run/daemon net.configure '{\"enabled\":true,\"relays\":[$relay],\"members\":[{\"id\":\"$lid\",\"name\":\"leader\",\"accept\":true,\"relays\":[$relay]}]}' --timeout 60000" >&2
  mx "$LEADER" "bun /repo/scripts/net-sim/node/rpc.ts /sim/run/daemon net.configure '{\"enabled\":true,\"relays\":[$relay],\"members\":[{\"id\":\"$fid\",\"name\":\"$HOST_KEY\",\"accept\":false,\"relays\":[$relay]}]}' --timeout 60000" >&2
  mx "$LEADER" "curl -fsS -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:3456/api/hosts/$HOST_KEY/connect" >/dev/null || true
  say "waiting for the leader to link the host and set up its follower"
  wait_for 300 "the host link" host_connected
  local tid; tid="$(jq -r .taskId "$DIR/leader/run/leader.json")"
  mx "$LEADER" "curl -fsS -X POST -H 'content-type: application/json' -d '{\"task_id\":\"$tid\",\"host\":\"$HOST_KEY\"}' http://127.0.0.1:3456/api/v1/host-exec/grants" >/dev/null
  wait_for 300 "the follower server on the host" follower_ready
  say "up: leader $lid, host $fid ($(path_kind))"
}

host_connected() {
  mx "$LEADER" "curl -fsS http://127.0.0.1:3456/api/hosts/status" | jq -e ".hosts[] | select(.host==\"$HOST_KEY\") | .connected == true" >/dev/null
}
follower_ready() {
  mx "$LEADER" "curl -fsS http://127.0.0.1:3456/api/host-servers" | jq -e ".hosts[] | select(.hostKey == \"$HOST_KEY\") | .view.phase == \"running\" and .view.daemon.report.presence.answers == true" >/dev/null
}
path_kind() {
  mx "$LEADER" 'bun /repo/scripts/net-sim/node/rpc.ts /sim/run/daemon net.status' | jq -r '[.node.peers[]?.link.path] | join(",")' 2>/dev/null || echo unknown
}

cmd_profile() { apply_profile "${1:?profile name}"; say "profile $1 on"; }

cmd_measure() {
  for name in "$@"; do
    local out="/sim/run/result-$name.json"
    rm -f "$DIR/leader/run/events.jsonl" "$DIR/leader/run/result-$name.json"
    apply_profile "$(steady_base "$name")"
    say "measuring $name"
    if is_event_profile "$name"; then
      dx -d "$LEADER" bash -c ". /sim/env.sh; bun /repo/scripts/net-sim/node/measure.ts --profile $name --mode event --duration $(event_duration "$name") --out $out >/sim/run/measure-$name.out 2>&1; echo done >>/sim/run/measure-$name.out"
      run_event "$name"
      wait_for 900 "the measurement of $name" grep -q '^done$' "$DIR/leader/run/measure-$name.out"
    else
      mx "$LEADER" "bun /repo/scripts/net-sim/node/measure.ts --profile $name --mode steady --runs $RUNS --out $out" >&2
    fi
    mkdir -p "$RESULTS"; cp "$DIR/leader/run/result-$name.json" "$RESULTS/$name.json"
    [[ -f "$DIR/leader/run/events.jsonl" ]] && cp "$DIR/leader/run/events.jsonl" "$RESULTS/$name.events.jsonl"
    follower_counts >"$RESULTS/$name.follower.json" || true
    apply_profile clean
  done
  summarize
}

# The follower side's own log lines for the last run (the host daemon and its follower server).
follower_counts() {
  mx "$FOLLOWER" 'cat /sim/run/daemon/open-walnut-*.log 2>/dev/null | grep -c "" ; true' | jq -R '{followerLogLines: (tonumber? // 0)}'
}

summarize() { "$DIR/bin/bun" "$HERE/node/summary.ts" "$RESULTS" >&2 || say "summary failed"; }

cmd_sweep() { cmd_measure "${@:-${PROFILES_ORDER[@]}}"; }

# N busy sessions on the host, streaming their turns for an hour, and (with a seeded leader)
# a seeded task or Board edited on the leader every NETSIM_CHURN_S seconds (node/load.ts).
cmd_load() {
  mx "$LEADER" "bun /repo/scripts/net-sim/node/load.ts ${1:?how many sessions} ${2:-20}" >&2
  if [[ -s "$DIR/leader/run/seeded.json" && "${NETSIM_CHURN_S:-10}" != 0 ]]; then
    docker exec -d "$LEADER" bash -c ". /sim/env.sh; exec bun /repo/scripts/net-sim/node/load.ts churn ${NETSIM_CHURN_S:-10} >>/sim/run/churn.out 2>&1"
  fi
}

# The upload drill runs in the leader server's process (leader-boot.ts takes the request file).
cmd_upload() {
  local req="${1:?a JSON request with gz, base and version}"
  jq -e . <<<"$req" >/dev/null || die "the request is not JSON"
  rm -f "$DIR/leader/run/upload-drill.stop"
  printf '%s\n' "$req" >"$DIR/leader/run/upload-drill.req.json.tmp"
  mv -f "$DIR/leader/run/upload-drill.req.json.tmp" "$DIR/leader/run/upload-drill.req.json"
  say "upload drill asked"
}
cmd_upload_stop() { : >"$DIR/leader/run/upload-drill.stop"; say "upload drill stopping"; }

cmd_status() {
  docker ps -a --filter "name=^$P-" --format '{{.Names}}  {{.Status}}'
  docker exec "$LEADER" true 2>/dev/null && { say "path: $(path_kind)"; host_connected && say "host linked" || say "host not linked"; }
  for c in "$LEADER" "$RELAY"; do docker exec "$c" tc qdisc show 2>/dev/null | sed "s/^/$c: /"; done
}

cmd_logs() {
  case "${1:-leader}" in
    leader) dx "$LEADER" bash -c 'tail -n 80 /sim/run/daemon/open-walnut-*.log' ;;
    follower) dx "$FOLLOWER" bash -c 'tail -n 80 /sim/run/daemon/open-walnut-*.log /sim/run/daemon/daemon-*.log' ;;
    relay) dx "$RELAY" tail -n 80 /sim/relay.log ;;
  esac
}

cmd_down() {
  for c in "$LEADER" "$FOLLOWER" "$RELAY"; do docker rm -f "$c" >/dev/null 2>&1 || true; done
  for n in "$NET_A" "$NET_B"; do docker network rm "$n" >/dev/null 2>&1 || true; done
  # Keep the results; the machines' dirs go (their homes, logs, keys).
  if [[ "${1:-}" == --all ]]; then rm -rf "$DIR"; else rm -rf "$DIR/leader" "$DIR/follower" "$DIR/relay"; fi
  say "down"
}

case "${1:-}" in
  up) shift; cmd_up "$@" ;;
  profile) shift; cmd_profile "$@" ;;
  measure) shift; cmd_measure "$@" ;;
  sweep) shift; cmd_sweep "$@" ;;
  load) shift; cmd_load "$@" ;;
  upload) shift; cmd_upload "$@" ;;
  upload-stop) cmd_upload_stop ;;
  status) cmd_status ;;
  logs) shift; cmd_logs "$@" ;;
  down) shift; cmd_down "$@" ;;
  *) sed -n '2,25p' "${BASH_SOURCE[0]}"; exit 2 ;;
esac
