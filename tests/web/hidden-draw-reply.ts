/**
 * A reply as SessionMessage draws it with hidden parts shown (experiment chat_hidden_parts: its
 * knownHidden, hiddenParts, hiddenAfter and replyDrawnParts), for the guards that read every reply
 * of the shared cases (hidden-own-lines-one-fold-guard.test.ts, hidden-no-card-lines.test.ts).
 * `live`: a row still streaming (its words as StreamingBlockView makes them, the reply as written
 * beside them). `saved`: the row as the server serves it (splitInternalLines, then the history
 * parse's about read: its `<walnut-about>` line leaves the text, the row is `aboutTagged`) before the
 * chat's raw read; `ready`: the same row once the raw read answered with the reply as written.
 */
import { splitInternalLines } from '../../src/lib/internal-lines'
import { hiddenLinesOf, replyPartsOf } from '../../src/lib/reply-parts'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'
import { aboutTagLine, readAboutTag } from '../../src/core/org/message-about'
import { finishedLines, ownLinesOf, replyDrawn, tagLinesSoFar, type ReplyDrawn } from '../../web/src/components/sessions/hidden-card-lines-model'

export const trimmed = (t: string): string[] => t.split('\n').map((l) => l.trim()).filter(Boolean)

export type DrawnReply = ReplyDrawn & { words: string }

export function drawReply(raw: string, listHidden: boolean, row: 'live' | 'saved' | 'ready'): DrawnReply {
  const split = row === 'live' ? { text: stripTurnMarker(raw, true, listHidden), hidden: '' } : splitInternalLines(raw, listHidden)
  const about = row === 'live' ? null : readAboutTag(split.text)
  const served = about?.tagged ? { ...split, text: about.text } : split
  const text = stripTurnMarker(served.text, false, listHidden)
  // A saved row not read yet stands in for its about line with the line its ids make.
  const standIn = row === 'saved' && about?.tagged ? aboutTagLine(about.ids) : ''
  const known = trimmed(`${served.hidden ?? ''}\n${hiddenLinesOf(served.text, text)}\n${standIn}`)
  const written = row === 'saved' ? served.text : raw
  const takenOf = (t: string) => trimmed(hiddenLinesOf(t, stripTurnMarker(t, false, listHidden)))
  const live = row !== 'live' ? [] : [...(written.endsWith('\n') ? [] : takenOf(finishedLines(written))), ...tagLinesSoFar(written)]
  const hidden = new Set([...known, ...takenOf(written), ...live])
  const parts = replyPartsOf(written, text, (line) => hidden.has(line.trim()))
  const placed = parts.flatMap((p) => (p.hidden ? trimmed(p.text) : []))
  const left = known.filter((l) => !placed.includes(l))
  const rest = row !== 'saved' ? left : trimmed(ownLinesOf(left.join('\n')))
  const after = [...new Set([...placed, ...rest])].filter((l) => !placed.includes(l)).join('\n')
  return { ...replyDrawn(parts, after), words: text }
}
