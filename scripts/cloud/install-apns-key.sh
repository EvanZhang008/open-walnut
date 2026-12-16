#!/usr/bin/env bash
# Install the cloud companion's OWN APNs key, so it can ring the phone for the approvals it keeps
# while the Mac is away, and send the test push (docs/reference/ios-push-notifications.md, "Giving
# the companion its own key"). Never the Mac's key: make a second, topic specific one.
#
# Usage (root, on the companion, from ROOT's code tree, never the service user's), the .p8 on stdin:
#   sudo bash /opt/walnut/scripts/cloud/install-apns-key.sh <key id> <team id> [production|sandbox] < AuthKey_<key id>.p8
#
#   /etc/walnut/                       root:walnut 0750  taken back first, as setup.sh step 8 does
#   /etc/walnut/apns/                  root:walnut 0750  only root writes here; the service reads
#   /etc/walnut/apns/AuthKey_<id>.p8   walnut 0600       a temp file renamed in
#   /etc/walnut/walnut.env             root 0600         only its WALNUT_APNS_* lines are rewritten
#
# Order, so a refusal changes nothing and a failure never leaves the service without a key:
#   1. /etc/walnut is taken back (etc-walnut.sh, shared with setup.sh): the dir becomes root's, and a
#      walnut.env that is a link or not a plain file is removed unread, so root never reads a file
#      the service user pointed it at into the service's environment;
#   2. stdin goes to a temp file in that root-owned dir and is checked before anything else changes;
#   3. the key file is renamed in, then walnut.env, then the service restarts;
#   4. only after the restart succeeded are older keys (another key id) removed.
# Then the key's public key SHA-256 fingerprint is printed (never the key).
# Knobs, for tests: ETC_WALNUT (default /etc/walnut), ROOT_USER (root), WALNUT_USER and
# WALNUT_GROUP (walnut), SYSTEMCTL (systemctl), OPENSSL (openssl).
set -euo pipefail
umask 077

KEY_ID="${1:-}"
TEAM_ID="${2:-}"
APNS_ENV="${3:-production}"
usage() { echo "usage: install-apns-key.sh <key id> <team id> [production|sandbox] < AuthKey_<key id>.p8" >&2; exit 2; }
[[ "$KEY_ID" =~ ^[A-Z0-9]{10}$ ]] || usage
[[ "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || usage
[[ "$APNS_ENV" == production || "$APNS_ENV" == sandbox ]] || usage
# The key comes on stdin: a terminal there is a forgotten `< AuthKey_<id>.p8`, which would wait forever.
if [ -t 0 ]; then usage; fi

ETC_WALNUT="${ETC_WALNUT:-/etc/walnut}"
ROOT_USER="${ROOT_USER:-root}"
WALNUT_USER="${WALNUT_USER:-walnut}"
WALNUT_GROUP="${WALNUT_GROUP:-walnut}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
OPENSSL="${OPENSSL:-openssl}"
DIR="$ETC_WALNUT/apns"
KEY_FILE="$DIR/AuthKey_$KEY_ID.p8"
ENV_FILE="$ETC_WALNUT/walnut.env"

command -v "$OPENSSL" >/dev/null 2>&1 || {
  echo "install-apns-key: $OPENSSL is not installed; it checks the key and prints its fingerprint. Install openssl and run this again; nothing was changed" >&2
  exit 1
}
[ -d "$ETC_WALNUT" ] && [ ! -L "$ETC_WALNUT" ] || { echo "install-apns-key: $ETC_WALNUT is missing; run the companion setup first" >&2; exit 1; }

# 1. Take /etc/walnut back, exactly as setup.sh does.
# shellcheck source=scripts/cloud/etc-walnut.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/etc-walnut.sh"
etc_walnut_take_back

# 2. The key, in a temp file only root can reach, checked before anything else changes.
tmp="$(mktemp "$ETC_WALNUT/.tmp.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
refuse() { echo "install-apns-key: $1; no key and no setting was changed" >&2; exit 1; }
# APNs tokens are signed with ES256, so the key must be an EC private key on the P-256 curve: an
# RSA or other key would install and then fail every send. An App Store Connect API key is also an
# EC P-256 PKCS#8 .p8 file and cannot be told apart from an APNs key here; Apple refuses it at the
# first send (403 InvalidProviderToken), which the test push shows. `-passin pass:` makes an
# encrypted key fail at once instead of asking for a pass phrase on the terminal.
if grep -q 'ENCRYPTED PRIVATE KEY' "$tmp"; then
  refuse "the key on stdin is encrypted; give the .p8 file exactly as Apple served it"
fi
grep -q 'PRIVATE KEY' "$tmp" || refuse "stdin is not a PEM private key"
pub="$("$OPENSSL" pkey -inform PEM -in "$tmp" -passin pass: -noout -text_pub 2>/dev/null </dev/null)" \
  || refuse "stdin is not a PEM private key that $OPENSSL ($("$OPENSSL" version 2>/dev/null || echo 'unknown version')) can read"
case "$pub" in
  *'ASN1 OID: prime256v1'*) ;;
  *) refuse "the key on stdin is not an EC P-256 key, so APNs could not use it (an APNs .p8 key is EC P-256)" ;;
esac
fingerprint="$("$OPENSSL" pkey -inform PEM -in "$tmp" -passin pass: -pubout -outform DER 2>/dev/null </dev/null | sha256sum | cut -d' ' -f1)"

# 3. The key file, then walnut.env, then the restart.
# A link or a non-directory planted at the name is removed unread, as at /etc/walnut's names.
if [ -L "$DIR" ] || { [ -e "$DIR" ] && [ ! -d "$DIR" ]; }; then rm -f "$DIR"; fi
mkdir -p "$DIR"
chown -h "$ROOT_USER:$WALNUT_GROUP" "$DIR"
chmod 750 "$DIR"
chown -h "$WALNUT_USER:$WALNUT_GROUP" "$tmp"
chmod 600 "$tmp"
mv -fT "$tmp" "$KEY_FILE"

{
  if [ -f "$ENV_FILE" ]; then grep -v -E '^WALNUT_APNS_(KEY_ID|TEAM_ID|KEY_PATH|ENV)=' "$ENV_FILE" || true; fi
  printf 'WALNUT_APNS_KEY_ID=%s\nWALNUT_APNS_TEAM_ID=%s\nWALNUT_APNS_KEY_PATH=%s\nWALNUT_APNS_ENV=%s\n' "$KEY_ID" "$TEAM_ID" "$KEY_FILE" "$APNS_ENV"
} | put_file "$ENV_FILE" 600

"$SYSTEMCTL" restart walnut || {
  echo "install-apns-key: key $KEY_ID is installed and walnut.env names it, but restarting walnut failed, so older keys were kept. Check 'journalctl -u walnut' and restart it" >&2
  exit 1
}

# 4. A key it replaced (another key id) goes only now: the running service read its new settings.
for old in "$DIR"/AuthKey_*.p8; do
  if [ "$old" != "$KEY_FILE" ] && { [ -e "$old" ] || [ -L "$old" ]; }; then rm -rf -- "$old"; fi
done
echo "APNs key $KEY_ID installed for the companion ($APNS_ENV). Public key SHA-256: $fingerprint"
