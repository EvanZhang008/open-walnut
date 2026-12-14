/**
 * The places on a machine that hold the user's conversations: an engine's own transcripts and
 * Walnut's session, stream and thread stores. One list, read by the hook that refuses an agent's
 * bulk read of them (transcript-read-guard-hook.ts); a guard test checks that every Walnut store
 * holding conversation text (src/constants.ts, the thread files) is matched by one of these.
 *
 * Each `re` is a POSIX ERE (awk) for the store's path inside a word of text. It uses no
 * backslash (`[.]` for a dot, `[$]` for a dollar) so it can ride an awk string literal as it is.
 * A match that starts with a letter or a dot counts only after a `/` (`~/.claude/projects`,
 * `$HOME/.claude/projects`, `/home/u/.claude/projects`), or at the start of a word when the
 * session's working directory is the home directory; one that starts with `$` (a variable such
 * as `$CLAUDE_CONFIG_DIR`) or a quote (a path built in code, `'.claude', 'projects'`) counts
 * anywhere.
 */

export interface ConversationStore {
  id: string
  /** POSIX ERE for the store's path inside a word, see above. */
  re: string
  /** One file that holds many conversations (a prompt history, a database): any read of it is bulk. */
  whole?: boolean
  /** The pattern ends inside a file name (`chat-history` for `chat-history-main.json`). */
  namePrefix?: boolean
  /** Claude Code's projects tree, where `<project>/memory/` holds agent memory notes, not transcripts. */
  claudeProjects?: boolean
}

/** Walnut's home (~/.open-walnut, a test or ephemeral copy, $OPEN_WALNUT_HOME) and its log dir (/tmp/open-walnut, ~/.cache/open-walnut). */
const WALNUT = String.raw`([.]?open-walnut[^/ ]*|[$][{]?OPEN_WALNUT_HOME[}]?)`

export const CONVERSATION_STORES: readonly ConversationStore[] = [
  { id: 'claude-transcripts', re: String.raw`[.]claude/projects`, claudeProjects: true },
  { id: 'claude-transcripts-config-dir', re: String.raw`[$][{]?CLAUDE_CONFIG_DIR[}]?/projects`, claudeProjects: true },
  // A path built in code: os.path.join(home, '.claude', 'projects'), Path.home() / '.claude' / 'projects'.
  { id: 'claude-transcripts-joined', re: String.raw`['\"][.]claude['\"][ \t]*[,/+][ \t]*['\"]/?projects`, claudeProjects: true },
  { id: 'claude-prompt-history', re: String.raw`[.]claude/history[.]jsonl`, whole: true },
  { id: 'codex-sessions', re: String.raw`[.]codex/(archived_)?sessions` },
  { id: 'codex-history', re: String.raw`[.]codex/(history[.]jsonl|session_index[.]jsonl|thread_history[^/ ]*)`, whole: true },
  { id: 'walnut-streams', re: `${WALNUT}/streams` },
  { id: 'walnut-turn-snapshots', re: `${WALNUT}/turn-snapshots` },
  { id: 'walnut-threads', re: `${WALNUT}/org/threads`, namePrefix: true },
  { id: 'walnut-conversations', re: `${WALNUT}/conversations` },
  { id: 'walnut-chat-history', re: `${WALNUT}/chat-history`, namePrefix: true },
  { id: 'walnut-session-memory', re: `${WALNUT}/memory/sessions` },
  { id: 'walnut-transcript-caches', re: `${WALNUT}/cache/(transcripts|history|projections)` },
  { id: 'walnut-host-journals', re: `${WALNUT}(/tmp)?/offline-host` },
]

/**
 * The first path component of each store as it reads from inside its parent (`cd ~/.claude`, then
 * `grep -r x projects`): a word starting with one of these, after a cd into a parent, names a store.
 */
export const STORE_TAILS = String.raw`^([.]/)?(projects|history[.]jsonl|sessions|archived_sessions|streams|turn-snapshots|org/threads|conversations|chat-history|memory/sessions|cache/(transcripts|history|projections)|offline-host|tmp/offline-host)`
