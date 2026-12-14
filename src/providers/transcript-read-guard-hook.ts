/**
 * The PreToolUse hook (Bash, Grep, Read, Write, Edit) that refuses an agent's bulk read of the
 * user's conversation records: Claude Code's transcripts (~/.claude/projects), Codex's sessions,
 * and Walnut's session, stream and thread stores (conversation-stores.ts lists them). Every
 * Walnut session gets it, and the CLI runs it for the session's own subagents (the Agent tool)
 * too, on every host. One named file stays open (an agent debugging one session reads its
 * transcript), and so do agent memory notes under ~/.claude/projects/<p>/memory.
 *
 * Why (2026-12-14): a code review subagent, checking that a change with its switch off behaved
 * like main, read the newest 400 transcripts on a dev host and wrote 42,854 agent replies into
 * a 50 MB file in its task directory, the user's private sessions among them. The rule "probes
 * use made-up data" was only words; this is the brake.
 *
 * Walnut's own readers (session history, search indexing, usage) run inside the Walnut server
 * and host process manager, never through an agent's tool call, so the hook never sees them.
 *
 * What counts as bulk, and how text is read: transcript-read-guard-awk.ts. POSIX sh + awk like
 * the other guards (git-tmp-guard-hook.ts): a remote host may have no node. The cheap `case`
 * looks only at the tool input (the hook's JSON always carries the session's own transcript path)
 * and lets through any call that names no store or parent of one. A deny decision on stdout is
 * the refusal; it holds in every permission mode. It fails open: no awk, or an awk that breaks,
 * allows the call.
 *
 * WALNUT_TRANSCRIPT_READ_GUARD=0 on the server leaves it out of new sessions.
 */
import { shQuoteAwk } from './tmp-path-awk.js'
import { JUDGED_MAX_CHARS, TRANSCRIPT_GUARD_AWK } from './transcript-read-guard-awk.js'

export const TRANSCRIPT_READ_GUARD_COMMAND = [
  'in=$(cat 2>/dev/null)',
  'rest=${in#*\\"tool_input\\"}',
  // The session's own folder counts too (grep -r . inside ~/.claude): its cwd, read without awk.
  'c=${in#*\\"cwd\\":}; c=${c#"${c%%[!\t ]*}"}; c=${c#\\"}; c=${c%%\\"*}',
  'case $c in */.claude|*/.claude/*|*/.open-walnut|*/.open-walnut/*|*/tmp/open-walnut*|*/.codex|*/.codex/*|"$HOME"|/tmp|/|/home|/Users) rest="$rest projects" ;; esac',
  // A command for another host runs in that host's home unless it names a folder: always judged.
  'case $in in *\\"mcp__walnut__host_exec*) rest="$rest projects" ;; esac',
  'case $rest in *projects*|*open-walnut*|*OPEN_WALNUT*|*codex*|*claude*|*CLAUDE*|*\'~\'*|*HOME*|*/home*|*/Users*|*/tmp*|*gemini*|*goose*|*opencode*|*.pi/*|*\' /\"\'*|*\' / \'*|*\' /;\'*) ;; *) exit 0 ;; esac',
  // A huge text (over JUDGED_MAX_CHARS) is never parsed: the agent waits on the hook.
  `[ \${#in} -le ${JUDGED_MAX_CHARS + 2000} ] || exit 0`,
  // LC_ALL=C: bytes, not characters, so substr stays cheap on every awk (the patterns are ASCII).
  `msg=$(printf '%s' "$in" | LC_ALL=C awk ${shQuoteAwk(TRANSCRIPT_GUARD_AWK)} 2>/dev/null); rc=$?`,
  // A call that named a store or a parent and an awk that failed (a program it cannot parse, a
  // crash): refused, never let through unjudged. No awk at all (127) stays open, like every guard.
  `[ "$rc" -eq 0 ] || [ "$rc" -eq 127 ] || msg="Walnut refused this: its transcript read guard could not judge the call (awk exit $rc), and the call names a place that may hold the user's conversations. Name one file by its full path or a folder that holds no conversations, and tell the user this guard failed so it gets fixed."`,
  'case $msg in "Walnut refused"*) ;; *) exit 0 ;; esac',
  'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\\n\' "$msg"',
  'exit 0',
].join('\n')

/** Every tool that reads files or runs a command, here or on another host (host_exec runs on that host's Walnut server, where no hook runs). */
export const TRANSCRIPT_READ_GUARD_MATCHER = 'Bash|Monitor|Grep|Read|Write|Edit|NotebookEdit|mcp__walnut__host_exec|mcp__walnut__host_exec_pinned|mcp__walnut__host_copy'

/** Seconds the engine waits for the hook before it gives up on it. */
const HOOK_TIMEOUT_SECS = 10

export function transcriptReadGuardHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (env.WALNUT_TRANSCRIPT_READ_GUARD === '0') return null
  return {
    PreToolUse: [{
      matcher: TRANSCRIPT_READ_GUARD_MATCHER,
      hooks: [{ type: 'command', command: TRANSCRIPT_READ_GUARD_COMMAND, timeout: HOOK_TIMEOUT_SECS }],
    }],
  }
}
