/**
 * What runs in a pod besides Walnut's own programs: the one rule the leader (core/pods/host.ts) and the
 * pod's own process manager (daemon-pod-quiet.ts) tell an idle pod by.
 */

/** The script that keeps Walnut's own process manager running there, as a pattern of awk's. */
const BOOT_SCRIPT = 'daemon-boot[.]sh'
/** The folder of the install root those scripts are in, as a pattern of awk's. */
const SCRIPT_FOLDER = '\\/daemon\\/'
/**
 * A shell that runs a script Walnut keeps in its install root (the boot script, the watch of a new build
 * after an update, a stand-in), by where the script is: a new one needs no line here. What such a shell
 * starts is Walnut's too. Only the script the shell runs counts, never one its arguments name or one in a
 * `daemon` folder of the task's.
 */
const WALNUT_SCRIPT = '^([^ ]*\\/)?(ba|z|da)?sh [^ ]*\\/([.]local\\/share\\/open-walnut|[.]open-walnut-host\\/walnuts\\/[^\\/ ]+)' + SCRIPT_FOLDER + '[^\\/ ]+[.]sh( |$)'

/**
 * On a pod: what runs there besides Walnut's own programs, one line each (none: it may sleep).
 * Idle shells do not count; a shell's child does. Task folders are in a folder of Walnut's
 * (`.../open-walnut/tasks/<id>`): a program a task built there is the task's, not Walnut's.
 * With WALNUT_IDS=1 each line starts with its pid and its parent's. With WALNUT_YOUNGER=<seconds> a program
 * that has rested for that long is left out, with what it started: no terminal, and under 5% of a core over
 * its life, what its ended children used included (ps S). One in a terminal or that computes is never, whatever started it.
 */
export const WHAT_RUNS = `
me=$$
old=; held=
if [ -n "\${WALNUT_YOUNGER:-}" ]; then
  ages=$(ps S -u "$(id -u)" -o pid= -o etimes= -o cputimes= -o tty=)
  old=" $(printf '%s\\n' "$ages" | awk -v max="$WALNUT_YOUNGER" '$4 == "?" && $2 + 0 >= max + 0 && $3 * 20 < $2 + 0 { printf "%s ", $1 }')"
  held=" $(printf '%s\\n' "$ages" | awk '$4 != "?" || ($3 >= 60 && $3 * 20 >= $2 + 0) { printf "%s ", $1 }')"
fi
ps -u "$(id -u)" -o pid= -o ppid= -o args= | awk -v me="$me" -v ids="\${WALNUT_IDS:-}" -v old="$old" -v held="$held" '
  { pid=$1; par[pid]=$2; exe[pid]=$3; $1=""; $2=""; sub(/^ +/, ""); a[pid]=$0 }
  END {
    # This very run: its shell, and what started it.
    for (x=me; x in par && !(x in up); x=par[x]) up[x]=1
    for (p in a) {
      s=a[p]; e=exe[p]
      if (p in up || par[p]==me) continue
      if (e ~ /\\/(walnut-net|coderelay)[^\\/]*$/ || (e ~ /\\/\\.?open-walnut(-host)?\\// && e !~ /\\/open-walnut\\/tasks\\//) || e ~ /(^|\\/)(tini|dtach|cron)$/) continue
      if (e ~ /(^|\\/)-?(ba|z|da)?sh$/ && (s ~ /${BOOT_SCRIPT}|walnut-pod-entrypoint/ || s !~ / [^-]/)) continue
      if (s ~ /${WALNUT_SCRIPT}/ || a[par[p]] ~ /${WALNUT_SCRIPT}/) continue
      task[p]=1
    }
    for (p in task) {
      left=0
      for (x=p; x in par && !left && !index(held, " " x " "); x=par[x]) left=(x in task && index(old, " " x " "))
      if (!left) print (ids ? p " " par[p] " " : "") substr(a[p], 1, 120)
    }
  }' | head -200
`

/** A line of WHAT_RUNS that is Claude Code itself: whether it works is its session's to say, not its process's. */
export function isClaudeLine(line: string): boolean {
  return /^(?:\S*\/)?claude(?:\s|$)|^\S*\/claude\/versions\/\S+(?:\s|$)/.test(line)
}
