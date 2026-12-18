IFS= read -r walnut_detached_gate && [ "$walnut_detached_gate" = go ] || { (printf '%s\n' "$$" > "$1.refused") 2>/dev/null || :; exit 125; }
unset walnut_detached_gate
exec </dev/null
x=$1; shift
exec 9>&2 2>/dev/null
trap : TERM
/bin/sh -c 'exec 2>&9 9>&-; exec "$@"' walnut-detached "$@"
s=$?
printf '%s\n' "$s" > "$x.t" && mv -f "$x.t" "$x"
