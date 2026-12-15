#!/usr/bin/env bash
# Install the cloud companion's OWN APNs key, so it can ring the phone for the approvals it keeps
# while the Mac is away, and send the test push (docs/reference/ios-push-notifications.md, "Giving
# the companion its own key"). Never the Mac's key: make a second, topic specific one.
#
# Usage (root, on the companion), the .p8 file on stdin:
#   sudo bash scripts/cloud/install-apns-key.sh <key id> <team id> [production|sandbox] < AuthKey_<KEYID>.p8
#
#   /etc/walnut/apns/                  root:walnut 0750  only root writes here; the service reads
#   /etc/walnut/apns/AuthKey_<id>.p8   walnut 0600       a temp file renamed in; older keys removed
#   /etc/walnut/walnut.env             root 0600         only its WALNUT_APNS_* lines are rewritten
#
# Root never writes by path in a directory the service user can write (setup.sh, step 8): each
# file is written to a temp file in a root-owned directory and renamed over its name. Then the
# service restarts, and the key's public key SHA-256 fingerprint is printed (never the key).
# Knobs, for tests: ETC_WALNUT (default /etc/walnut), ROOT_USER (root), WALNUT_USER and
# WALNUT_GROUP (walnut), SYSTEMCTL (systemctl), OPENSSL (openssl).
set -euo pipefail
umask 077

KEY_ID="${1:-}"
TEAM_ID="${2:-}"
APNS_ENV="${3:-production}"
usage() { echo "usage: install-apns-key.sh <key id> <team id> [production|sandbox] < AuthKey.p8" >&2; exit 2; }
[[ "$KEY_ID" =~ ^[A-Z0-9]{10}$ ]] || usage
[[ "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || usage
[[ "$APNS_ENV" == production || "$APNS_ENV" == sandbox ]] || usage

ETC_WALNUT="${ETC_WALNUT:-/etc/walnut}"
ROOT_USER="${ROOT_USER:-root}"
WALNUT_USER="${WALNUT_USER:-walnut}"
WALNUT_GROUP="${WALNUT_GROUP:-walnut}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
OPENSSL="${OPENSSL:-openssl}"
DIR="$ETC_WALNUT/apns"
KEY_FILE="$DIR/AuthKey_$KEY_ID.p8"
ENV_FILE="$ETC_WALNUT/walnut.env"

[ -d "$ETC_WALNUT" ] && [ ! -L "$ETC_WALNUT" ] || { echo "install-apns-key: $ETC_WALNUT is missing; run the companion setup first" >&2; exit 1; }
# A link or a non-directory planted at the name is removed unread, as setup.sh does in /etc/walnut.
if [ -L "$DIR" ] || { [ -e "$DIR" ] && [ ! -d "$DIR" ]; }; then rm -f "$DIR"; fi
mkdir -p "$DIR"
chown -h "$ROOT_USER:$WALNUT_GROUP" "$DIR"
chmod 750 "$DIR"

tmp="$(mktemp "$DIR/.tmp.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
# The key must be an EC private key OpenSSL can read: anything else (an empty stdin, a public
# key, the App Store Connect key's look-alike that is not PEM) is refused before any file changes.
if ! grep -q 'PRIVATE KEY' "$tmp" || ! fingerprint="$("$OPENSSL" pkey -in "$tmp" -pubout -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)" \
  || [ "$fingerprint" = "$(printf '' | sha256sum | cut -d' ' -f1)" ]; then
  echo "install-apns-key: stdin is not a PEM private key; nothing was changed" >&2
  exit 1
fi
chown "$WALNUT_USER:$WALNUT_GROUP" "$tmp"
chmod 600 "$tmp"
mv -fT "$tmp" "$KEY_FILE"
# A key it replaced (another key id) goes: only the key walnut.env names stays readable.
for old in "$DIR"/AuthKey_*.p8; do
  [ "$old" = "$KEY_FILE" ] || rm -f "$old"
done

envtmp="$(mktemp "$ETC_WALNUT/.tmp.XXXXXX")"
trap 'rm -f "$tmp" "$envtmp"' EXIT
{
  if [ -f "$ENV_FILE" ]; then grep -v -E '^WALNUT_APNS_(KEY_ID|TEAM_ID|KEY_PATH|ENV)=' "$ENV_FILE" || true; fi
  printf 'WALNUT_APNS_KEY_ID=%s\nWALNUT_APNS_TEAM_ID=%s\nWALNUT_APNS_KEY_PATH=%s\nWALNUT_APNS_ENV=%s\n' "$KEY_ID" "$TEAM_ID" "$KEY_FILE" "$APNS_ENV"
} > "$envtmp"
chown "$ROOT_USER" "$envtmp"
chmod 600 "$envtmp"
mv -fT "$envtmp" "$ENV_FILE"

"$SYSTEMCTL" restart walnut
echo "APNs key $KEY_ID installed for the companion ($APNS_ENV). Public key SHA-256: $fingerprint"
