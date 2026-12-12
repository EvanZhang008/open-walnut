/**
 * The assistant's lines of a stream file's window, grouped into API messages the way the leader's
 * history parse groups the lines of the CLI's own transcript (history-parse.ts messagesFromLines:
 * the loop that fills `messageMap`, then the loop over it that builds each row), for the tail parser
 * (transcript-from-jsonl.ts). The CLI writes one line per content block, every line carrying the
 * API message's id. The leader's rule, kept here:
 *
 *   one message   every line with the same `message.id`, wherever it is in the file (a tool call's
 *                 output between two of them changes nothing); a line with no id is keyed by its
 *                 `uuid`, and with neither it is a message of its own
 *   its blocks    the first line's as written, then each later line's, minus a text block whose
 *                 words the message already holds and a tool call whose id it already holds (a
 *                 line written again after a reconnect or a replay)
 *   its text      the text blocks joined with a newline, whatever sat between them (a tool call
 *                 between two texts does not split them), then trimmed: ONE text row, which is
 *                 why Walnut's lines are looked for in the joined text and never block by block
 *                 (a block of only a status report is the END of the reply it closes)
 *   its rows      the text row, then the message's tool calls in the order written
 *
 * 2026-12-12 review: the tail parser read each text block alone, so a reply of two blocks whose
 * second was only a status report kept the report on a row a person reads, and words on both
 * sides of a tool call were two rows around it where the leader gives one above it
 * (tests/core/sessions/reply-as-read-parity.test.ts reads such messages with both parsers).
 *
 * Where a window's rows are NOT the leader's, and why. The leader gives every row of a message
 * the time of the message's first line and puts them where that line is. A window may begin
 * after that line (a CUT window: the message's reasoning, or its first words, above the cut), so
 * that time is not knowable from the window, and a row's time must be the same on every read
 * (transcript-from-jsonl.ts RowTimes). So here each row keeps the place and the time of the line
 * that first gave it something, which no cut above it changes:
 *   the text row    at the first line of the message that holds words (`textAt`)
 *   a tool row      at its own line
 * The same order as the leader's for a message whose words come before its calls, on one line or
 * several. A call written on a line before the message's first words stays above them here.
 * And a cut window that begins between two text blocks of one message holds only the blocks from
 * there on: its text row is those blocks joined, at the first of their lines. The leader's row
 * has the earlier words too; a window that holds the message whole gives that row. Pure.
 */

export interface ReplyBlock { type?: string; text?: string; name?: string; id?: string; input?: Record<string, unknown> }

/** One API message of the assistant, as far as the window holds it. */
export interface ReplyMessage {
  /** The index of the window's first line of it that holds words: where its text row goes, and whose time it takes (absent: no words). */
  textAt?: number
  blocks: ReplyBlock[]
}

/** Whether the message already holds this block of a later line (the leader's rule for a line written twice). */
function held(blocks: readonly ReplyBlock[], b: ReplyBlock): boolean {
  if (b.type === 'text' && b.text) return blocks.some((h) => h.type === 'text' && h.text === b.text)
  if (b.type === 'tool_use' && b.id) return blocks.some((h) => h.type === 'tool_use' && h.id === b.id)
  return false
}

/**
 * The message of each reply line, by the line's index. `blocksOf` says which lines are the main
 * lane's replies (their content blocks; undefined for every other line).
 */
export function replyMessagesOf<L extends { message?: unknown; uuid?: unknown }>(
  lines: readonly L[], blocksOf: (line: L) => readonly unknown[] | undefined,
): Map<number, ReplyMessage> {
  const byLine = new Map<number, ReplyMessage>()
  const byId = new Map<string, ReplyMessage>()
  lines.forEach((line, i) => {
    const blocks = blocksOf(line) as readonly ReplyBlock[] | undefined
    if (!blocks) return
    const id = (line.message as { id?: unknown } | undefined)?.id ?? line.uuid
    const key = typeof id === 'string' && id ? id : undefined
    let message = key === undefined ? undefined : byId.get(key)
    if (!message) {
      message = { blocks: [] }
      if (key !== undefined) byId.set(key, message)
    }
    // The first line's blocks are the message's as written; a later line adds what it does not hold yet.
    const later = message.blocks.length > 0
    for (const b of blocks) {
      if (later && held(message.blocks, b)) continue
      message.blocks.push(b)
      if (message.textAt === undefined && isWords(b)) message.textAt = i
    }
    byLine.set(i, message)
  })
  return byLine
}

const isWords = (b: ReplyBlock): boolean => b.type === 'text' && typeof b.text === 'string' && b.text !== ''

/** The message's words as written: its text blocks joined as the leader joins them. */
export function writtenTextOf(message: ReplyMessage): string {
  return message.blocks.filter(isWords).map((b) => b.text).join('\n').trim()
}
