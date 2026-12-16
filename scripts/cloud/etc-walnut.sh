# shellcheck shell=bash
# /etc/walnut, root's config for the companion's service: how root takes it back and writes in it.
# Sourced, never run, by setup.sh (step 8) and install-apns-key.sh, so both follow one rule.
# Needs ETC_WALNUT, ROOT_USER and WALNUT_GROUP.
#
# Older versions gave the whole dir to the service user, so the take-back comes first: from then
# on the service user can create, rename or remove no name in it, and no name can be swapped
# under root. `mkdir -p` alone is not enough: cloud-init already made the dir, and mkdir -p
# leaves an existing dir as it is. A name planted there before the take-back is kept only when it
# is a plain file with one link; anything else (a link, a dir, a hard link to someone else's
# file) is removed unread, so root never reads or writes through it.

plain_file() { [ -f "$1" ] && [ ! -L "$1" ] && [ -n "$(find "$1" -maxdepth 0 -links 1 -print 2>/dev/null)" ]; }

# root_dir <path> <owner:group> <mode>: <path> becomes a real directory with that owner and mode.
# A link or a non-directory planted at the name is removed unread first. The one way root takes
# a directory back here: /etc/walnut itself, apns/ (install-apns-key.sh), claim/ (setup.sh).
root_dir() {
  if [ -L "$1" ] || { [ -e "$1" ] && [ ! -d "$1" ]; }; then rm -f "$1"; fi
  # shellcheck disable=SC2174  # -m for the last directory only is the point: its parent exists.
  mkdir -p -m "$3" "$1"
  chown -h "$2" "$1"
  chmod "$3" "$1"
}

etc_walnut_take_back() {
  root_dir "$ETC_WALNUT" "$ROOT_USER:$WALNUT_GROUP" 750
  local name
  for name in walnut.env setup-token; do
    if { [ -e "$ETC_WALNUT/$name" ] || [ -L "$ETC_WALNUT/$name" ]; } && ! plain_file "$ETC_WALNUT/$name"; then
      echo "    removing $ETC_WALNUT/$name: not a plain file"
      rm -rf "${ETC_WALNUT:?}/$name"
    fi
  done
}

# stdin -> <path in $ETC_WALNUT>, root-owned, mode <mode>: a temp file renamed over the name.
# On any failure the temp file goes and it returns 1, leaving the name as it was.
put_file() {
  local tmp
  tmp="$(mktemp "$ETC_WALNUT/.tmp.XXXXXX")" || return 1
  { cat > "$tmp" && chmod "$2" "$tmp" && mv -fT "$tmp" "$1"; } || { rm -f "$tmp"; return 1; }
}
