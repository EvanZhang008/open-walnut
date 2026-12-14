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
import { TRANSCRIPT_GUARD_AWK } from './transcript-read-guard-awk.js'

export const TRANSCRIPT_READ_GUARD_COMMAND = [
  'in=$(cat 2>/dev/null)',
  'rest=${in#*\\"tool_input\\"}',
  'case $rest in *projects*|*open-walnut*|*OPEN_WALNUT*|*codex*|*claude*|*CLAUDE*|*\'~\'*|*HOME*|*/home*|*/Users*|*/tmp*|*\' /\'*) ;; *) exit 0 ;; esac',
  // A file written through a heredoc or a Write of a huge file: never parsed (the agent waits on it).
  '[ ${#in} -le 200000 ] || exit 0',
  // LC_ALL=C: bytes, not characters, so substr stays cheap on every awk (the patterns are ASCII).
  `msg=$(printf '%s' "$in" | LC_ALL=C awk ${shQuoteAwk(TRANSCRIPT_GUARD_AWK)} 2>/dev/null)`,
  'case $msg in "Walnut refused"*) ;; *) exit 0 ;; esac',
  'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\\n\' "$msg"',
  'exit 0',
].join('\n')

/** Seconds the engine waits for the hook before it gives up on it. */
const HOOK_TIMEOUT_SECS = 10

export function transcriptReadGuardHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (env.WALNUT_TRANSCRIPT_READ_GUARD === '0') return null
  return {
    PreToolUse: [{
      matcher: 'Bash|Grep|Read|Write|Edit',
      hooks: [{ type: 'command', command: TRANSCRIPT_READ_GUARD_COMMAND, timeout: HOOK_TIMEOUT_SECS }],
    }],
  }
}
