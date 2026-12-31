/**
 * The PreToolUse hook that refuses a session's own write to Walnut's approval records: the
 * approvals and the switch under WALNUT_HOME/approvals/ (approvals.json, switch.json), and the
 * Approvals switch in config.yaml (core/approvals/ask-me.ts).
 *
 * Why (2026-11-12, a review of the Git gate): with approvals on, any agent here could turn every
 * approval off with one PUT /api/config, or by editing the files Walnut reads. The server now
 * takes an off only from a person's own screen (no session caller) and holds the switch it set last; what is left
 * is a process of this account writing those files itself, before a restart reads them. This hook
 * refuses that for every session Walnut runs: Write, Edit, MultiEdit and NotebookEdit inside
 * approvals/ (and on config.yaml while it holds the switch), and a Bash command that names the
 * approvals folder of Walnut's data folder and writes. Since approvals are a tap on any device the
 * person is signed in on (2026-11-21), it also refuses a Bash command that sends an answer to an
 * approval or the switch through a web client (curl, a script's HTTP call): a session's own call
 * there carries no session header, which is the server's known limit. The same for the screen
 * gate's lease and passes (/tmp/open-walnut/screen-gate, screen-gate.ts): a pass there is the
 * person's yes to an agent acting on the screen they are using. Reading them stays open. It
 * raises the bar for an agent; it is no wall against a hostile program of this account, which the
 * server's own checks are for.
 *
 * The place written decides, not the word: the path of the records in full, or from where the
 * command or the session stands. The bare word is refused where it may be the folder, except in a
 * command that starts with `cd <a folder under the data folder> &&` and holds no way out of it
 * (apart below): there it is a word, such as a comment in a script. What is not known to be apart
 * is refused: a wrong refusal costs a second try with the Write tool, whose one path is judged as the
 * place it names; a missed write costs the person's say.
 *
 * POSIX sh + awk like the other guards (git-tmp-guard-hook.ts): a `case` bails out at once on a
 * payload that names none of the files. Paths are taken as written (the Write tools take absolute
 * ones). WALNUT_APPROVALS_GUARD=0 on the server turns it off.
 */

import { shQuoteAwk } from './tmp-path-awk.js'

// Kept small on purpose: an older daemon takes every hook inline in one spawn template string
// (host-start-core.ts MAX_TEMPLATE_STRING, hook-files.ts), so no JSON parser and no comments
// inside. The payload is read as raw JSON: tool_name and file_path come before tool_input's
// content, whose own quotes are escaped. Matching is case-blind (macOS paths are). A Bash command
// is judged only when it writes (a redirect other than to /dev/null or a stream, an in-place edit,
// a copy, move, removal or mode change, an interpreter) and names Walnut's data folder.
const GUARD_AWK = String.raw`BEGIN{RS="\001"}
{H=ENVIRON["OPEN_WALNUT_HOME"];if(H=="")H=ENVIRON["HOME"]"/.open-walnut"
H=tolower(H);c=tolower($0)
if(c~/"tool_name":"bash"/){if(c~/curl|wget|fetch|request|urllib|http/){if(c~/\/approvals\/[^\/" ]+\/answer/)d("answer an approval itself")
if(c~/\/api\/config/&&c~/ask_me/)d("turn the Approvals switch")}
gsub(/[0-9]?>(&[0-9]|\/dev\/null)/,"",c)
w=c~/>|(sed|perl|ruby|yq)[^;&|]* -[a-z]*i|[ ;&|(":](tee|mv|cp|rm|truncate|dd|ln|install|rsync|chmod|chown|python3?|node|bun|deno|osascript) /
if(!w&&c!~/\\n[ \t]*(tee|mv|cp|rm|truncate|dd|ln|install|rsync|chmod|chown|python3?|node|bun|deno|osascript) /)exit
S="";if(match(c,/"cwd":"[^"]*"/))S=substr(c,RSTART+7,RLENGTH-8);sub(/\/+$/,"",S);t=S==H||S~/\/\.open-walnut$/;u=index(S,H"/")==1||S~/\/\.open-walnut\//;o=t||(u&&substr(S,index(S,H"/")==1?length(H)+2:match(S,/\/\.open-walnut\//)+14)!~/\//)
v=c~/[ "]approvals([\/" ;&|)\\]|$)/;k=c~/cd [^;&|]*\.open-walnut\/*(\\|[ ;&|"])/;h=has("cd "H)||has("cd \\\""H)
if(c~/open-walnut\/approvals([\/" ;&|)\\]|$)/||index(c,H"/approvals")||c~/\.open-walnut\/([^ "]*\/)?\.?\.?\/+approvals/||((u||h||c~/cd [^;&|]*\.open-walnut\//)&&c~/\.\.\/\.\.\/approvals/)||((o||h||c~/cd [^;&|]*\.open-walnut(\/[^\/ ";&|\\]+)?\/*[" ;&|\\]/)&&c~/\.\.\/approvals/)||((t||k)&&c~/[ "=(>\047](\.\/)*approvals\/[a-z*]|(mv|cp|rm|ln|rsync|chmod|chown) ([^;&|]*[ "])?(\.\/)*approvals([" ;&|)\\]|$)/))d("write Walnut's approval records")
if(v&&(h||(w&&c~/cd [^;&|]*open-walnut/)||k)&&!apart())d("write Walnut's approval records (for another file there, use the Write tool with its full path)")
if(!w)exit
if(c~/config\.yaml/&&c~/ask_me/)d("change the Approvals switch in config.yaml")
if(c~/open-walnut\/screen-gate/||(c~/cd [^;&|]*tmp\/open-walnut/&&c~/screen-gate/))d("write the screen gate's files, which hold the person's yes")
exit}
if(c!~/"tool_name":"(write|edit|multiedit|notebookedit)"/||!match($0,/"(file|notebook)_path":"[^"]*"/))exit
p=substr($0,RSTART,RLENGTH);sub(/^"[a-z_]*":"/,"",p);sub(/"$/,"",p);m=tolower(p);f=flat(m)
if(index(m,H"/approvals/")==1||index(f,H"/approvals/")==1||(m" "f)~/\/\.open-walnut\/approvals\/|open-walnut\/screen-gate\//)d("write "p", one of Walnut's approval records")
if(m==H"/config.yaml"||m~/\/\.open-walnut\/config\.yaml$/)while((getline l<p)>0)if(l~/ask_me/)d("change config.yaml, which holds the Approvals switch")}
function flat(s,  k){while(k++<99&&gsub(/\/\.?\//,"/",s));k=0;while(k++<99&&sub(/\/[^\/ ;&|"\047]*[^\/. ;&|"\047][^\/ ;&|"\047]*\/\.\.\//,"/",s));return s}
function has(x,  s,i){s=c;while(i=index(s,x)){s=substr(s,i+length(x));if(s~/^[\/\\ ;&|"]/)return 1}return 0}
function apart(  r){if(t||S==""||!match(c,/"command":"cd (\\")?/))return 0
r=substr(c,RSTART+RLENGTH);if(index(r,H"/")==1)r=substr(r,length(H)+1);else if(match(r,/^(~|\$home|\/[a-z0-9_.\/-]*)\/\.open-walnut\//))r=substr(r,RLENGTH);else return 0
if(!match(r,/^(\/[a-z0-9_-][a-z0-9_.-]*)+(\\")? && /))return 0
r=" "substr(r,RLENGTH+1);if(length(r)>8000)return 0
return !index(r,H)&&r!~/\.\.|[$~\140]|open-|\.open[^( ]|\/[^ "]*[*?[{]|([^a-z]|\\[nt])(cd|find|git|env)[^a-z]|pushd|popd|chdir|xargs|cwd|getcwd|dirname|parent|pardir|environ|\.env|getenv|homedir|home\(|_home|glob|realpath|abspath|resolve|\/proc\//}
function d(x){printf "Walnut refused this: it would %s. Only the person changes approvals, in Settings on a device they are signed in on. Read them with walnut tools call approval_list.",x;exit}`

/** The hook command: a `case` on the payload, then the awk check. */
export const APPROVALS_GUARD_COMMAND = [
  'in=$(cat 2>/dev/null)',
  'case $in in *[Aa][Pp][Pp][Rr][Oo][Vv][Aa][Ll][Ss]*|*[Cc][Oo][Nn][Ff][Ii][Gg].[Yy][Aa][Mm][Ll]*|*screen-gate*) ;; *) exit 0 ;; esac',
  `msg=$(printf '%s' "$in" | awk ${shQuoteAwk(GUARD_AWK)} 2>/dev/null)`,
  // Only the refusal text refuses: an awk that fails prints nothing, and allows.
  'case $msg in "Walnut refused"*) ;; *) exit 0 ;; esac',
  'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\\n\' "$msg"',
  'exit 0',
].join('\n')

const HOOK_TIMEOUT_SECS = 10

export function approvalsGuardHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (env.WALNUT_APPROVALS_GUARD === '0') return null
  return {
    PreToolUse: [{
      matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit',
      hooks: [{ type: 'command', command: APPROVALS_GUARD_COMMAND, timeout: HOOK_TIMEOUT_SECS }],
    }],
  }
}
