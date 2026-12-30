/** What the person is told of the move, worked out from its files. */
import { newOthers, otherVersions, readMoveState, saveMoveState } from './file'

/** What cannot be moved is tried at this many starts, then said, and the move is finished. */
export const STARTS = 3

/** Nothing when all went well. `seen`: they answered. */
export type Notice = { kind: string; message: string; detail: string; show?: string; seen?: () => void } | null

/** Said at the first start that could not move anything (steps.ts). */
export const notMovedYet = (from: 'swift' | 'chromium'): Notice => ({
  kind: 'not-moved', message: `The unsent drafts of the ${from === 'swift' ? 'old' : 'new'} Walnut app were not moved yet.`,
  detail: `Nothing is lost: ${from === 'swift' ? 'the old app still has them' : 'they are kept on this Mac'}. Walnut tries again the next time it opens.`,
})
export const OLD_APP_OPEN: Notice = { kind: 'old-app-open', message: 'Your unsent drafts are still in the old Walnut app.', detail: 'Quit the old Walnut app, then open this one again: they are moved as it starts.' }
export const NOT_KEPT: Notice = { kind: 'not-kept', message: 'Some unsent drafts could not be kept as text files.', detail: 'The disk may be full. If you wrote in the same boxes in another browser later, those words are in Walnut now, and these are only in the export of the other app, in the folder shown here.' }

const drafts = (n: number, was: string, were: string): string => `${n} unsent ${n === 1 ? `draft ${was}` : `drafts ${were}`}`

/** `heading`, and all that the files say the person was not told yet. That counts as told once they saw it, not when it was written. */
export function toTell({ dir, store, from }: { dir: string; store: string | null; from?: 'swift' | 'chromium' }, heading: Notice): Notice {
  const [name, keeps] = from === 'chromium' ? ['new', 'They are kept in the folder shown here.'] : ['old', 'They are still in the old app, which keeps them in the folder shown here.']
  const { unsaid = [], gaveUp, toldFiles = [], copies = [] } = readMoveState(dir)
  const files = newOthers(dir, toldFiles)
  const both = files.filter((f) => copies.includes(f)).length
  const apart = files.length - both
  const parts: Array<NonNullable<Notice>> = heading ? [heading] : []
  if (gaveUp) parts.push({ kind: 'gave-up', message: `The unsent drafts of the ${name} Walnut app could not be moved.`, detail: `Walnut tried at ${STARTS} starts. ${keeps}`, show: store ?? dir })
  if (unsaid.length > 0) {
    parts.push({
      kind: 'left-behind', message: `${unsaid.length} ${unsaid.length === 1 ? 'entry' : 'entries'} of the ${name} Walnut app could not be moved.`, show: dir,
      detail: [...unsaid.slice(0, 5), ...(unsaid.length > 5 ? [`and ${unsaid.length - 5} more, listed in not-moved.txt`] : []), '', `The ${name} app still has them. Everything else was moved.`].join('\n'),
    })
  }
  if (apart > 0) {
    parts.push({
      kind: 'other-versions', message: `${drafts(apart, 'was', 'were')} kept as text files.`, show: otherVersions(dir),
      detail: 'The same place held different words in the other Walnut app or in another browser. The later ones are in Walnut, or were sent or cleared there. The others are kept whole in the folder shown here.',
    })
  }
  if (both > 0) {
    parts.push({
      kind: 'copies', message: `${drafts(both, 'was', 'were')} also copied to text files.`, show: otherVersions(dir),
      detail: 'Walnut could not find out whether you wrote in the same boxes in another browser later. If you did, those later words are in Walnut now, and yours are whole in the folder shown here. If not, yours are still in their boxes too.',
    })
  }
  const [first, ...rest] = parts
  if (!first) return null
  return {
    ...first, show: parts.find((p) => p.show)?.show, detail: [first.detail, ...rest.flatMap((p) => ['', p.message, p.detail])].join('\n'),
    ...(parts.length > (heading ? 1 : 0) ? {
      seen: () => {
        // Only what was on the screen: more may have been written since.
        const { unsaid: names = [], gaveUp: now, ...state } = readMoveState(dir)
        saveMoveState(dir, { ...state, ...(now && !gaveUp ? { gaveUp: now } : {}), unsaid: names.filter((n) => !unsaid.includes(n)), toldFiles: [...(state.toldFiles ?? []), ...files] })
      },
    } : {}),
  }
}
