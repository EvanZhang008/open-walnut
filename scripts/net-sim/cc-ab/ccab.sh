#!/usr/bin/env bash
# cc-ab: walnut-net alone, A/B. A leader and a follower walnut-net linked through an iroh relay
# (no direct path), tc netem on the leader's side, a stand-in Walnut server behind the follower
# (backend.py), and a load driven through the leader's forward port (measure.py: four phases;
# measure2.py: a long mixed load). Compares walnut-net builds and congestion controllers on the
# same network. See README.md here.
#
#   ccab.sh up                                   start relay, leader, follower (image: net-sim's)
#   ccab.sh run <tag> <leader-bin> <leader-cc> <follower-bin> <follower-cc> [profile]
#   ccab.sh compete start|stop                   a plain TCP upload on the leader's uplink beside it
#   ccab.sh down
#
# CCAB_BINS: a directory with the walnut-net builds to compare (walnut-net-*) and iroh-relay.
# CCAB_DIR: run dir (default /tmp/ccab-$USER). CCAB_IMAGE: default nsim-machine:1 (netsim.sh up builds it).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
P=ccab IMG="${CCAB_IMAGE:-nsim-machine:1}" D="${CCAB_DIR:-/tmp/ccab-$(id -un)}"
BINS="${CCAB_BINS:-$HERE/bin}"
L=$P-leader F=$P-follower R=$P-relay NA=$P-a NB=$P-b
mx() { docker exec "$@"; }
# Any walnut-net build in a machine (they all read and write the same key file).
first_bin() { basename "$(ls "$D/$1"/bin/walnut-net-* | sed -n 1p)"; }
shape() { # container ip-on-net args
  local c="$1" ip="$2" args="$3" i
  i=$(docker exec "$c" ip -o -4 addr show | awk -v ip="$ip" '{split($4,a,"/"); if (a[1]==ip) print $2}' | sed 's/@.*//')
  docker exec -u 0 "$c" tc qdisc del dev "$i" root 2>/dev/null || true
  [[ -n "$args" ]] && docker exec -u 0 "$c" tc qdisc add dev "$i" root netem $args
  echo "$c $i: ${args:-none}"
}
ipof() { docker inspect -f "{{(index .NetworkSettings.Networks \"$2\").IPAddress}}" "$1"; }
profile() {
  local up down
  case "$1" in
    rtt50) up="delay 25ms rate 20mbit limit 2000"; down="delay 25ms rate 50mbit limit 2000" ;;
    rtt50-thin) up="delay 25ms rate 5mbit limit 2000"; down="delay 25ms rate 50mbit limit 2000" ;;
    rtt50-norate) up="delay 25ms"; down="delay 25ms" ;;
    wifi50) up="delay 25ms 8ms distribution normal loss 0.3% rate 20mbit limit 2000"; down="delay 25ms 8ms distribution normal loss 0.3% rate 50mbit limit 2000" ;;
    clean) up=""; down="" ;;
    *) echo "no profile $1"; return 1 ;;
  esac
  shape "$L" "$(ipof "$L" "$NA")" "$up"
  shape "$R" "$(ipof "$R" "$NA")" "$down"
}
start_net() { # container bin cc
  local c="$1" bin="$2" cc="$3"
  # The one before, by its pid file, and wait for it to exit (it holds the key's UDP port).
  docker exec "$c" bash -c 'if test -f /sim/net.pid; then p=$(cat /sim/net.pid); kill "$p" 2>/dev/null; for _ in $(seq 50); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; fi; rm -f /sim/net.pid /sim/ctl.sock; true'
  docker exec -d -e WALNUT_NET_STATS_SECS="${CC_STATS:-0}" -e WALNUT_NET_CC="$cc" -e WALNUT_NET_ALLOW_HTTP_RELAY=1 "$c" bash -c "echo \$\$ > /sim/net.pid; exec /sim/bin/$bin run --config /sim/cfg.json 2>>/sim/net.log"
}
case "${1:-}" in
  up)
    mkdir -p "$D"/{leader,follower,relay}/bin "$D/results"
    for m in leader follower; do cp -f "$BINS"/walnut-net-* "$D/$m/bin/"; cp -f "$HERE"/*.py "$D/$m/"; done
    cp -f "$BINS/iroh-relay" "$D/relay/bin/"
    printf 'enable_relay = true\nhttp_bind_addr = "0.0.0.0:3340"\nenable_quic_addr_discovery = false\nenable_metrics = false\n' >"$D/relay/relay.toml"
    docker network create --internal "$NA" >/dev/null; docker network create --internal "$NB" >/dev/null
    run() { docker run -d --init --name "$2" --hostname "$1" --network "$3" ${4:+--network-alias "$4"} --cap-add NET_ADMIN --memory 2g -v "$D/$1:/sim" -e HOME=/sim "$IMG" sleep infinity >/dev/null; }
    run relay "$R" "$NA" relay; docker network connect --alias relay "$NB" "$R"
    run leader "$L" "$NA"; run follower "$F" "$NB"
    docker exec -d "$R" bash -c 'exec /sim/bin/iroh-relay -c /sim/relay.toml >>/sim/relay.log 2>&1'
    lid=$(mx "$L" "/sim/bin/$(first_bin leader)" id --key /sim/net.key | jq -r .id)
    fid=$(mx "$F" "/sim/bin/$(first_bin follower)" id --key /sim/net.key | jq -r .id)
    echo "$fid" >"$D/fid"
    relay='"http://relay:3340"'
    echo "{\"version\":1,\"key\":\"/sim/net.key\",\"relays\":[$relay],\"members\":[{\"id\":\"$fid\",\"name\":\"follower\",\"accept\":false,\"relays\":[$relay]}],\"daemonPortFile\":\"/sim/none.port\",\"control\":\"/sim/ctl.sock\"}" >"$D/leader/cfg.json"
    echo "{\"version\":1,\"key\":\"/sim/net.key\",\"relays\":[$relay],\"members\":[{\"id\":\"$lid\",\"name\":\"leader\",\"accept\":true,\"relays\":[$relay]}],\"daemonPortFile\":\"/sim/daemon.port\",\"control\":\"/sim/ctl.sock\"}" >"$D/follower/cfg.json"
    docker exec -d "$F" bash -c 'exec python3 -u /sim/backend.py /sim/daemon.port >>/sim/backend.log 2>&1'
    sleep 2; mx "$L" curl -fsS http://relay:3340/ping && echo " relay up"
    ;;
  run)
    tag="$2" lbin="$3" lcc="$4" fbin="$5" fcc="$6" prof="${7:-rtt50}"
    profile "$prof"
    start_net "$F" "$fbin" "$fcc"; start_net "$L" "$lbin" "$lcc"
    for _ in $(seq 30); do mx "$L" test -S /sim/ctl.sock && break; sleep 1; done
    sleep 2
    cp -f "$HERE"/*.py "$D/leader/"
    # Every CC_* knob set here reaches the load (measure.py, measure2.py).
    knobs=(); while IFS='=' read -r k _; do knobs+=(-e "$k"); done < <(env | grep '^CC_' || true)
    mx ${knobs[@]+"${knobs[@]}"} "$L" python3 -u "/sim/${CC_MEASURE:-measure.py}" /sim/ctl.sock "$(cat "$D/fid")" "$tag $prof L=$lbin/$lcc F=$fbin/$fcc" | tee "$D/results/$tag-$prof.txt"
    mx "$L" bash -c 'tail -n 3 /sim/net.log' | cut -c1-300
    ;;
  compete) # compete start|stop: a plain TCP upload from the leader to the relay box beside walnut-net
    if [[ "$2" == start ]]; then
      cp -f "$HERE/tcpload.py" "$D/relay/"; cp -f "$HERE/tcpload.py" "$D/leader/"
      docker exec -d "$R" bash -c 'echo $$ > /sim/sink.pid; exec python3 /sim/tcpload.py sink 9000'
      sleep 1
      docker exec -d "$L" bash -c 'echo $$ > /sim/load.pid; exec python3 /sim/tcpload.py send relay 9000'
    else
      docker exec "$L" bash -c 'kill $(cat /sim/load.pid) 2>/dev/null; true'
      docker exec "$R" bash -c 'kill $(cat /sim/sink.pid) 2>/dev/null; true'
    fi
    ;;
  down)
    docker rm -f "$L" "$F" "$R" >/dev/null 2>&1 || true
    docker network rm "$NA" "$NB" >/dev/null 2>&1 || true
    ;;
  *) echo "usage: up | run <tag> <lbin> <lcc> <fbin> <fcc> [profile] | compete start|stop | down"; exit 2 ;;
esac
