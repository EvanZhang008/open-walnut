/**
 * Claude Code's own error reply ("Prompt is too long", "API Error: ..."): a synthetic assistant
 * message the CLI marks itself (`isApiErrorMessage` in the transcript, `error` on the stream-json
 * line). Every reader of a session's lines reads it the same way, as the CLI's error line and
 * never the model's answer: the history parse (session-history.ts), the cloud's transcript tail
 * (transcript-from-jsonl.ts) and the cloud's live stream to the phone (ws/bridge-registry.ts).
 * No imports, so the light readers can take it.
 */

/** How a Claude Code error reply reads as a row: whose words they are, then its own. */
export const CLI_ERROR_PREFIX = 'Claude Code: '

type CliLine = { isApiErrorMessage?: boolean; error?: unknown; message?: { model?: string } }

/** Claude Code's own error reply: its transcript marks it, its stream-json output names the error on its synthetic message. */
export function isCliErrorReply(raw: CliLine): boolean {
  return raw.isApiErrorMessage === true || (typeof raw.error === 'string' && raw.message?.model === '<synthetic>')
}

/** The reply's words as its row reads them ("Claude Code: Prompt is too long"), or null when the line is no such reply or says nothing. */
export function cliErrorRowText(raw: CliLine & { message?: { content?: unknown } }): string | null {
  if (!isCliErrorReply(raw)) return null
  const content = raw.message?.content
  const text = typeof content === 'string' ? content.trim()
    : Array.isArray(content)
      ? content.flatMap((b) => {
        const block = b as { type?: string; text?: unknown }
        return block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
      }).join('\n').trim()
      : ''
  return text ? `${CLI_ERROR_PREFIX}${text}` : null
}

/**
 * Text that is Claude Code's own error or status line, read by its words alone, for a reader that
 * got only text (a side question's answer, a `claude -p` result): "Not logged in · Please run
 * /login", "Invalid API key", "API Error: 529 ...", "Prompt is too long", a usage limit. Short
 * text only, anchored at its start, so a real answer that DISCUSSES a login error is not one.
 */
// Only the CLI's own phrasings: a title like "Rate limit backoff" or "Error 500 on login" is a title.
// Each line added 2026-12-02 is the CLI's whole line, as its 2.1.x builds word it, anchored to the
// tail it prints (to the end, or to its "·" and instruction), so a sentence that merely opens the
// same way ("Login expired for the VPN", "You've hit your limit on retries") is no error line:
//   "Request timed out"                                   (its request constant; "Request timed out.",
//   "Request timed out. Check your internet connection and proxy settings")
//   "Credit limit reached"
//   "OAuth token revoked. Please log in again or contact your administrator"
//   "Repeated 529 Overloaded errors"
//   "Opus is experiencing high load, please use /model to switch to Sonnet" / "... high load. Switch to Sonnet."
//   "Server is temporarily limiting requests (not your usage limit)"
//   "OAuth token revoked · Please run /login", "Login expired · Please run /login" (or "· Run /login ..."),
//   "Login reached its time limit · Please run /login"
//   "Your account does not have access to Claude Code. Please run /login."
//   "You've hit your monthly spend limit.", "You've reached your Fable limit.", "You've hit your team's
//   shared budget. Switch to another model to continue.", "You've hit your limit · resets 5pm"
//   "You're out of usage credits. Switch to another model to continue." (or "... /model to switch models."),
//   "You're out of extra usage"
//   "Claude's response exceeded the 32000 output token maximum. To configure this behavior, set the
//   CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable." (or "... cannot raise this limit.")
/** What may follow a limit line: its end, the "·" of its reset, or the CLI's own next step. */
const LIMIT_TAIL = String.raw`(?:\.?$|\s*\u00b7|\.\s+(?:switch to another model|\/model to switch|run \/|ask your admin|add funds|wait until)[^\n]*$)`
const CLI_ERROR_TEXT_RE = new RegExp('^(?:claude code:\\s*)?(?:' + [
  'not logged in\\b', 'please run \\/login', 'invalid api key', 'failed to authenticate', 'authentication_error',
  'oauth (?:access )?token (?:has )?expired', 'api error:', 'credit balance is too low', 'prompt is too long',
  'claude ai usage limit', 'usage limit reached', 'execution error', 'no conversation found with session',
  String.raw`request timed out(?:\.?$|\. check your internet connection[^\n]*$)`,
  String.raw`credit limit reached\.?$`,
  String.raw`oauth token revoked\. please log in again[^\n]*$`,
  String.raw`repeated 529 overloaded errors\.?$`,
  String.raw`\w+ is experiencing high load(?:, please use \/model to switch to \w+|\. switch to \w+)\.?$`,
  String.raw`server is temporarily limiting requests \(not your usage limit\)\.?$`,
  String.raw`(?:oauth token revoked|login expired|login reached its time limit) \u00b7 (?:please )?run \/login\b`,
  String.raw`your account does not have access to claude code\. please run \/login\.?$`,
  String.raw`you(?:'|\u2019)ve (?:hit|reached) your (?:[\w'\u2019-]+ ){0,3}(?:limit|budget)` + LIMIT_TAIL,
  String.raw`you(?:'|\u2019)re out of (?:usage credits|extra usage)` + LIMIT_TAIL,
  String.raw`claude(?:'|\u2019)s response exceeded the \d+ output token maximum\b[^\n]*claude_code_max_output_tokens environment variable[^\n]*$`,
].join('|') + ')', 'i')

export function isCliErrorText(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length < 300 && (CLI_ERROR_TEXT_RE.test(t) || /·\s*please run \/login/i.test(t))
}
