/**
 * Two quiet lines a request shows only when its record carries the fact (both come with the
 * `companion_owns_asks` experiment: an ask the cloud companion keeps while the Mac is away,
 * docs/reference/approvals.md). No colour, badge or icon of their own: the card's secondary text
 * (the colour of its "on <host>" words, which reads 4.5:1 or more on the glass card and in the
 * dialog, both themes) and the button family's link on a line of its own (`btn-link`: no underline
 * at rest, underlined under the pointer, as the task's link beside it).
 *
 *  - HostWordLine: the asking session is one the box that made the ask held no record of, so which
 *    task asks is the asking host's own word (`requester.hostWord`). Normal for a session its host
 *    started while the Mac was away: said plainly, never as a warning. Wherever the asker's name
 *    stands beside Approve and Deny (the card, its short form, a thread's card, the dialog).
 *  - AskedAgainLine: he approved this ask, and its command asked the same step again as another
 *    ask, the one it waits on (`askedAgainAs`). Under its "Approved" the old ask says that his
 *    approval did not apply to the new one (a reader of "Approved" alone would close it as done),
 *    and leads to that one while it still waits. In the dialog, the one place the console shows
 *    an ask that no longer waits.
 */
import type { Approval } from '@/api/approvals';
import { ICON_CHEVRON_RIGHT } from '@/components/common/Icons';

/** The line's words, the same on every screen (the phone's card uses them too). `hostName`: the machine as the card says it (approval-context.tsx hostWords). */
export function hostWordText(hostName: string): string {
  return `Task name from ${hostName} (not verified by Walnut)`;
}

export function HostWordLine({ a, hostName }: { a: Approval; hostName: string }) {
  if (!a.requester.hostWord) return null;
  return (
    <span className="approval-host-word" data-testid="approval-host-word"
      title={`Walnut has no record of this session: it started while your Mac was away. The task name is what the Walnut server on ${hostName} says.`}>
      {hostWordText(hostName)}
    </span>
  );
}

/** The words of an ask asked again, the link's, and what stands in the link's place once the new ask waits no more. */
export const ASKED_AGAIN_WORDS = 'Asked again while your Mac was away. Your approval did not apply to the new request.';
export const ASKED_AGAIN_OPEN = 'Open the new request';
export const ASKED_AGAIN_GONE = 'The new request is no longer waiting.';

/**
 * `waiting`: the ask it was asked again as still waits, so there is one to open; null while this
 * window has not read the list of asks waiting yet (a cold start from a notification): the sentence
 * alone then, never "no longer waiting" about an ask that may still wait.
 */
export function AskedAgainLine({ a, waiting, onOpen }: { a: Approval; waiting: boolean | null; onOpen: (id: string) => void }) {
  const next = a.askedAgainAs;
  if (!next) return null;
  return (
    <div className="approval-note approval-asked-again" data-testid="approval-asked-again">
      {waiting === false ? `${ASKED_AGAIN_WORDS} ${ASKED_AGAIN_GONE}` : ASKED_AGAIN_WORDS}
      {waiting && (
        <button type="button" className="btn btn-link approval-asked-again-open" data-testid="approval-asked-again-open" title="Open the request that waits for your answer" onClick={() => onOpen(next)}>
          {ASKED_AGAIN_OPEN}<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
        </button>
      )}
    </div>
  );
}
