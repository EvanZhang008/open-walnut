#!/usr/bin/env bash
# Install the cloud companion's OWN APNs key, so it can ring the phone for the approvals it keeps
# while the Mac is away, and send the test push (docs/reference/ios-push-notifications.md, "Giving
# the companion its own key"). Never the Mac's key: make a second, topic specific one.
#
# Usage (root, on the companion, from ROOT's code tree, never the service user's), the .p8 on stdin:
#   sudo bash /opt/walnut/scripts/cloud/install-apns-key.sh <key id> <team id> [production|sandbox] < AuthKey_<key id>.p8
#
#   /etc/walnut/                       root:walnut 0750  taken back, as setup.sh step 8 does
#   /etc/walnut/apns/                  root:walnut 0750  only root writes here; the service reads
#   /etc/walnut/apns/AuthKey_<id>.p8   walnut 0600       a temp file renamed in
#   /etc/walnut/walnut.env             root 0600         only its WALNUT_APNS_* lines are rewritten
#
# Order, so a refusal changes nothing and a failure never leaves the service without a key:
#   0. the code this runs is root's: this file, etc-walnut.sh and every directory above them are
#      root's and writable by nobody else, and the box has no record of an exposed code tree
#      (exit 3 otherwise, as setup.sh);
#   1. stdin goes to a temp dir only root can reach (mktemp -d, 0700, under /tmp, never $TMPDIR)
#      and is checked there, so a refused key leaves /etc/walnut exactly as it was;
#   2. /etc/walnut is taken back (etc-walnut.sh, shared with setup.sh): the dir becomes root's, and a
#      walnut.env that is a link or not a plain file is removed unread, so root never reads a file
#      the service user pointed it at into the service's environment;
#   3. the key file is renamed in (a link or a directory at its name is removed unread first), then
#      walnut.env, then the service restarts;
#   4. only after the restart succeeded are older keys (another key id) removed.
# Then the key's public key SHA-256 fingerprint is printed (never the key).
# Knobs, for tests: ETC_WALNUT (default /etc/walnut), ROOT_USER (root), WALNUT_USER and
# WALNUT_GROUP (walnut), SYSTEMCTL (systemctl), OPENSSL (openssl), EXPOSED_MARKER
# (/root/.walnut-code-tree-exposed, setup.sh's record).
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
EXPOSED_MARKER="${EXPOSED_MARKER:-/root/.walnut-code-tree-exposed}"
DIR="$ETC_WALNUT/apns"
KEY_FILE="$DIR/AuthKey_$KEY_ID.p8"
ENV_FILE="$ETC_WALNUT/walnut.env"

# 0. The code root runs. A service user that can change this file, etc-walnut.sh (sourced below)
# or a directory above them (to swap the tree) could have root run its own code, so they must all
# be root's and writable by no one else; a directory ABOVE the script's own may be sticky (/tmp),
# where nobody renames root's entries. setup.sh and ensure-harness.sh check their whole tree the
# same way and keep a record of a tree once found exposed, which refuses here too. No record is
# written here: this may run from another tree than the one that record is about. The check is
# inline because nothing may be sourced before it.
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SELF="$SELF_DIR/$(basename "${BASH_SOURCE[0]}")"
case "$ROOT_USER" in
  *[!0-9]*|'') ROOT_UID="$(id -u "$ROOT_USER" 2>/dev/null || echo 0)" ;;
  *) ROOT_UID="$ROOT_USER" ;;
esac
code_exposure() {
  local p d
  for p in "$SELF" "$SELF_DIR/etc-walnut.sh" "$SELF_DIR"; do
    if [ -L "$p" ] || [ -z "$(find "$p" -maxdepth 0 \( -uid 0 -o -uid "$ROOT_UID" \) ! -perm -020 ! -perm -002 -print 2>/dev/null)" ]; then
      echo "$p"; return 0
    fi
  done
  d="$SELF_DIR"
  while [ "$d" != / ]; do
    d="$(dirname "$d")"
    if [ -z "$(find "$d" -maxdepth 0 \( -uid 0 -o -uid "$ROOT_UID" \) \( -perm -1000 -o \( ! -perm -020 ! -perm -002 \) \) -print 2>/dev/null)" ]; then
      echo "$d"; return 0
    fi
  done
}
[ -f "$SELF_DIR/etc-walnut.sh" ] || { echo "install-apns-key: $SELF_DIR/etc-walnut.sh is missing, so this code tree is incomplete; nothing was changed" >&2; exit 1; }
exposed="$(code_exposure)"
if [ -n "$exposed" ]; then
  echo "install-apns-key: root will not run this: $exposed is not root's, or someone other than root can write it. Run it from root's own code tree (/opt/walnut); nothing was changed" >&2
  exit 3
fi
if [ -e "$EXPOSED_MARKER" ]; then
  echo "install-apns-key: root will not run code on this box yet: $EXPOSED_MARKER records a code tree a non-root user could change. Replace that tree from a fresh clone first, as setup.sh says; nothing was changed" >&2
  exit 3
fi

command -v "$OPENSSL" >/dev/null 2>&1 || {
  echo "install-apns-key: $OPENSSL is not installed; it checks the key and prints its fingerprint. Install openssl and run this again; nothing was changed" >&2
  exit 1
}
[ -d "$ETC_WALNUT" ] && [ ! -L "$ETC_WALNUT" ] || { echo "install-apns-key: $ETC_WALNUT is missing; run the companion setup first" >&2; exit 1; }

# 1. The key, checked in a temp dir only root can reach, before anything else is touched. /tmp is
# named: $TMPDIR could point at a directory the service user can write.
work="$(mktemp -d /tmp/install-apns-key.XXXXXX)"
tmp=""
trap 'rm -rf "$work"; if [ -n "$tmp" ]; then rm -f "$tmp"; fi' EXIT
key="$work/AuthKey.p8"
cat > "$key"
refuse() { echo "install-apns-key: $1; nothing was changed" >&2; exit 1; }
# APNs tokens are signed with ES256, so the key must be an EC private key on the P-256 curve: an
# RSA or other key would install and then fail every send. An App Store Connect API key is also an
# EC P-256 PKCS#8 .p8 file and cannot be told apart from an APNs key here; Apple refuses it at the
# first send (403 InvalidProviderToken), which the test push shows. Both encrypted forms are
# refused by their header lines (PKCS#8 `BEGIN ENCRYPTED PRIVATE KEY`, the traditional
# `Proc-Type: 4,ENCRYPTED`), and `-passin pass:` makes any other fail at once instead of asking
# for a pass phrase on the terminal.
if grep -Eq '^-----BEGIN [A-Z0-9 ]*ENCRYPTED|^Proc-Type:.*ENCRYPTED' "$key"; then
  refuse "the key on stdin is encrypted; give the .p8 file exactly as Apple served it"
fi
grep -q 'PRIVATE KEY' "$key" || refuse "stdin is not a PEM private key"
pub="$("$OPENSSL" pkey -inform PEM -in "$key" -passin pass: -noout -text_pub 2>/dev/null </dev/null)" \
  || refuse "stdin is not a PEM private key that $OPENSSL ($("$OPENSSL" version 2>/dev/null || echo 'unknown version')) can read"
case "$pub" in
  *'ASN1 OID: prime256v1'*) ;;
  *) refuse "the key on stdin is not an EC P-256 key, so APNs could not use it (an APNs .p8 key is EC P-256)" ;;
esac
fingerprint="$("$OPENSSL" pkey -inform PEM -in "$key" -passin pass: -pubout -outform DER 2>/dev/null </dev/null | sha256sum | cut -d' ' -f1)"

# From here on something changes, and a failure says what did.
fail() { echo "install-apns-key: $1" >&2; exit 1; }

# 2. Take /etc/walnut back, exactly as setup.sh does.
# shellcheck source=scripts/cloud/etc-walnut.sh
. "$SELF_DIR/etc-walnut.sh"
etc_walnut_take_back

# 3. The key file, then walnut.env, then the restart.
root_dir "$DIR" "$ROOT_USER:$WALNUT_GROUP" 750
# A link or a directory at the key's name is removed unread: a rename cannot replace a directory.
if [ -L "$KEY_FILE" ] || { [ -e "$KEY_FILE" ] && ! plain_file "$KEY_FILE"; }; then
  rm -rf -- "$KEY_FILE" || fail "$KEY_FILE is not a plain file and could not be removed, so the key was not installed; walnut.env and the service are as they were"
fi
tmp="$(mktemp "$DIR/.tmp.XXXXXX")"
cat "$key" > "$tmp"
chown -h "$WALNUT_USER:$WALNUT_GROUP" "$tmp"
chmod 600 "$tmp"
mv -fT "$tmp" "$KEY_FILE" || fail "the key could not be moved to $KEY_FILE, so it was not installed; walnut.env and the service are as they were"
tmp=""

{
  if [ -f "$ENV_FILE" ]; then grep -v -E '^WALNUT_APNS_(KEY_ID|TEAM_ID|KEY_PATH|ENV)=' "$ENV_FILE" || true; fi
  printf 'WALNUT_APNS_KEY_ID=%s\nWALNUT_APNS_TEAM_ID=%s\nWALNUT_APNS_KEY_PATH=%s\nWALNUT_APNS_ENV=%s\n' "$KEY_ID" "$TEAM_ID" "$KEY_FILE" "$APNS_ENV"
} | put_file "$ENV_FILE" 600 || fail "key $KEY_ID is at $KEY_FILE, but $ENV_FILE could not be written, so it does not name it and the service was not restarted"

"$SYSTEMCTL" restart walnut || {
  echo "install-apns-key: key $KEY_ID is installed and walnut.env names it, but restarting walnut failed, so older keys were kept. Check 'journalctl -u walnut' and restart it" >&2
  exit 1
}

# 4. A key it replaced (another key id) goes only now. A restart that succeeded says systemd
# stopped the server process and started a new one with walnut.env as it reads now (the unit is
# Type=simple: started, not yet serving, and its first send is what proves the key). Under the
# unit's KillMode=process (ensure-harness.sh) the session processes it started keep running with
# the old environment, but none of them sends a push, so the server, the one process that reads
# WALNUT_APNS_KEY_PATH, now names the new key, and every later start, Restart=always's included,
# reads it too.
for old in "$DIR"/AuthKey_*.p8; do
  if [ "$old" != "$KEY_FILE" ] && { [ -e "$old" ] || [ -L "$old" ]; }; then rm -rf -- "$old"; fi
done
echo "APNs key $KEY_ID installed for the companion ($APNS_ENV). Public key SHA-256: $fingerprint"
