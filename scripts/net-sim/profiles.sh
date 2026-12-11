# The network profiles of net-sim (sourced by netsim.sh). The link is shaped in two places,
# so each direction has its own queue, as a real access link does:
#   up   = the leader's own interfaces (what the leader sends: its uplink)
#   down = the relay box's interface on the leader's network (what reaches the leader)
# The follower host's side stays clean (a dev host in a data centre).
# The relay is on both networks (lan-a: the leader's, lan-b: the host's); the two machines share none.
#
# netem keeps packets in order when a rate is set, so every jittery profile sets one: real
# Wi-Fi delays bunch up, it rarely reorders.

PROFILES_ORDER=(clean public-wifi lossy thin-uplink choked-uplink blackout network-change sleep-wake shuttle-outage)

# name -> "up netem args|down netem args" (empty: no shaping)
profile_args() {
  case "$1" in
    clean) echo "|" ;;
    # Measured on the incident's public Wi-Fi: ping avg 233 ms, max 722 ms, a few % loss.
    public-wifi) echo "delay 105ms 65ms distribution paretonormal loss 1.5% rate 20mbit|delay 105ms 65ms distribution paretonormal loss 1.5% rate 20mbit" ;;
    lossy) echo "delay 20ms 5ms loss 10% rate 50mbit|delay 20ms 5ms loss 10% rate 50mbit" ;;
    # The uplink a crowded hotspot gives: 1 Mbit/s and a deep queue (bufferbloat).
    thin-uplink) echo "delay 30ms 10ms rate 1mbit limit 400|delay 30ms 10ms rate 20mbit" ;;
    # An uplink below what a busy leader sends by itself (a crowded hotspot under loss): 256 kbit/s.
    choked-uplink) echo "delay 60ms 20ms loss 1% rate 256kbit limit 300|delay 60ms 20ms loss 1% rate 20mbit" ;;
    # Measured on a commuter shuttle's Wi-Fi (2026-12-11): the Mac's relayed link to a dev box
    # answered pings in 1.1 to 1.45 s (Walnut's liveness lines), IPv4 only.
    shuttle) echo "delay 550ms 100ms distribution normal rate 20mbit|delay 550ms 100ms distribution normal rate 20mbit" ;;
    down) echo "loss 100%|loss 100%" ;;
    *) return 1 ;;
  esac
}

is_event_profile() { case "$1" in blackout|network-change|sleep-wake|shuttle-outage) return 0 ;; *) return 1 ;; esac; }
# The shaping an event profile runs on outside its event.
steady_base() { case "$1" in blackout|network-change|sleep-wake) echo clean ;; shuttle-outage) echo shuttle ;; *) echo "$1" ;; esac; }
event_duration() { case "$1" in blackout) echo 150 ;; network-change) echo 120 ;; sleep-wake) echo 180 ;; shuttle-outage) echo 120 ;; esac; }
BLACKOUT_S="${NETSIM_BLACKOUT_S:-45}"
# The shuttle's outages that day: 24 of 2 s or more in 17 minutes, the two that cost a reconnect 19 and 20 s.
OUTAGE_S="${NETSIM_OUTAGE_S:-20}"
SLEEP_S="${NETSIM_SLEEP_S:-60}"
EVENT_AT_S="${NETSIM_EVENT_AT_S:-20}"

# Interfaces of container $1, minus the one on network $2 (if given).
ifaces_of() {
  local c="$1" skip_net="${2:-}" skip_ip=""
  [[ -n "$skip_net" ]] && skip_ip="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$skip_net\").IPAddress}}" "$c" 2>/dev/null || true)"
  docker exec "$c" ip -o -4 addr show | awk -v skip="$skip_ip" '$2 != "lo" { split($4, a, "/"); if (a[1] != skip) print $2 }' | sed 's/@.*//' | sort -u
}

shape() { # shape <container> <iface> <netem args or empty>
  local c="$1" i="$2" args="$3"
  docker exec -u 0 "$c" tc qdisc del dev "$i" root 2>/dev/null || true
  [[ -z "$args" ]] && return 0
  # shellcheck disable=SC2086
  docker exec -u 0 "$c" tc qdisc add dev "$i" root netem $args
}

apply_profile() {
  local name="$1" spec up down i
  spec="$(profile_args "$name")" || { echo "[net-sim] no profile $name (one of: ${PROFILES_ORDER[*]} down)" >&2; return 1; }
  up="${spec%%|*}" down="${spec#*|}"
  for i in $(ifaces_of "$LEADER"); do shape "$LEADER" "$i" "$up"; done
  for i in $(ifaces_of "$RELAY" "$NET_B"); do shape "$RELAY" "$i" "$down"; done
  echo "$name" >"$DIR/profile"
}

event_mark() { printf '{"event":"%s","at":%s}\n' "$1" "$(date +%s%3N)" >>"$DIR/leader/run/events.jsonl"; }

# The leader's address on its network now, and the one it moves to (.200 and .201 of its subnet
# in turn). The relay keeps its address: a laptop that wakes on another Wi-Fi gets a new address
# and route, while the relay out on the internet is where it was.
leader_ip() { docker inspect -f "{{(index .NetworkSettings.Networks \"$NET_A\").IPAddress}}" "$LEADER"; }
move_leader() {
  local from sub base to
  from="$(leader_ip)"
  sub="$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "$NET_A")"
  base="${sub%.*}"
  [[ "$from" == "$base.200" ]] && to="$base.201" || to="$base.200"
  # Off the network, then back on it at another address: every socket bound to the old
  # address is dead, as after a wake on another network.
  docker network disconnect "$NET_A" "$LEADER"
  docker network connect --ip "$to" "$NET_A" "$LEADER"
  echo "[net-sim] leader moved $from -> $to" >&2
}

run_event() {
  local name="$1"
  sleep "$EVENT_AT_S"
  case "$name" in
    blackout)
      apply_profile down; event_mark cut
      sleep "$BLACKOUT_S"
      apply_profile clean; event_mark mend ;;
    shuttle-outage)
      # Every packet lost both ways for less than QUIC's 30 s idle bound: walnut-net's connection rides it out.
      apply_profile down; event_mark cut
      sleep "$OUTAGE_S"
      apply_profile shuttle; event_mark mend ;;
    network-change)
      event_mark cut; move_leader; apply_profile clean; event_mark mend ;;
    sleep-wake)
      # A lid close: every process of the leader stops at once (docker pause freezes its
      # cgroup), the network changes while it sleeps, and it wakes on the new one.
      event_mark cut; docker pause "$LEADER" >/dev/null
      sleep "$SLEEP_S"
      move_leader
      docker unpause "$LEADER" >/dev/null; event_mark mend ;;
  esac
}
