#!/usr/bin/env bash
# Asks everyone who sends to this box for small TCP packets. Run by setup.sh as root; safe to re-run.
#
# Why: some home routers damage a few of the big TCP packets a home sends out, and let the small
# ones through. The damage passes TCP's own checksum, so TLS finds it ("bad record MAC") and ends
# the whole connection with everything on it: a Mac's link to this box, a phone's upload, a push.
# Measured 2026-12-25 from one such home, 4 MB uploads to a companion: at the usual packet size
# (1448) 12 of 168 broke, at 1220 (the size that was clean six weeks before) 5 of 96, at 1000 none
# of 252. The cost is about 2% more header bytes on what is sent to this box.
#
# How: the route out advertises a TCP segment size of 1000 (advmss), which each sender keeps to.
# It is one more default route beside the one DHCP gives, preferred by its lower metric, so taking
# it away leaves the box as it was:
#   rm /etc/systemd/network/*.network.d/60-walnut-small-packets.conf && networkctl reload
# The change undoes itself within two minutes when the box cannot reach out with it. IPv4 only.
set -euo pipefail

SEGMENT=1000
# Below what DHCP routes get (100 from netplan, 512 or 1024 from networkd): the lowest one is used.
METRIC=50
CONF=60-walnut-small-packets.conf
ETC="${WALNUT_NET_ETC:-/etc/systemd/network}" # tests point these two elsewhere
OK="${WALNUT_NET_RUN:-/run}/walnut-small-packets-ok.$$"
TRIES="${WALNUT_NET_TRIES:-10}"

fail() { echo "small-packets: $1" >&2; exit 1; }

if ! systemctl is-active --quiet systemd-networkd || ! command -v networkctl >/dev/null; then
  fail "this box's network is not run by systemd-networkd; set 'advmss $SEGMENT' on its default route by hand"
fi
dev="$(ip -o -4 route show default | awk 'NR == 1 {for (i = 1; i < NF; i++) if ($i == "dev") print $(i + 1)}')"
[ -n "$dev" ] || fail "no IPv4 default route"
file="$(networkctl status "$dev" --no-pager | sed -n 's/^ *Network File: *//p')"
case "$file" in *.network) ;; *) fail "$dev is not run by a .network file" ;; esac
target="$ETC/$(basename "$file").d/$CONF"

want="# Written by scripts/cloud/small-packets.sh, which says why. Undo: remove this file, then networkctl reload.
[Route]
Gateway=_dhcp4
Metric=$METRIC
TCPAdvertisedMaximumSegmentSize=$SEGMENT"
# The kernel lists default routes in the order it prefers them: only the first one counts.
in_place() { [ -f "$target" ] && [ "$(cat "$target")" = "$want" ] && ip -4 route show default | awk -v s="$SEGMENT" 'NR == 1 && $0 ~ ("advmss " s "( |$)") {ok = 1} END {exit !ok}'; }
if in_place; then
  echo "small-packets: already asked for (segments of $SEGMENT bytes)"
  exit 0
fi

# The undo does not depend on this shell, or on the connection it came over.
systemd-run --quiet --collect --on-active=100 --timer-property=AccuracySec=1s --unit="walnut-small-packets-undo-$$" \
  /bin/sh -c "[ -e '$OK' ] || { rm -f '$target'; networkctl reload; }; rm -f '$OK'"
mkdir -p "$(dirname "$target")"
printf '%s\n' "$want" > "$target"
chmod 644 "$target"
networkctl reload
for _ in $(seq "$TRIES"); do in_place && break; sleep 1; done
in_place || fail "the route did not take the segment size; it is undone within two minutes"
curl -fsS -o /dev/null --retry 2 --max-time 10 https://github.com || fail "this box cannot reach out; it is undone within two minutes"
touch "$OK"
# Another run's undo may have come between.
in_place || fail "the setting was taken away while it was being checked; run this again"
echo "small-packets: every sender is asked for segments of $SEGMENT bytes"
