/**
 * Another option as his pick, on a decision he picked on in this visit: where it goes, and how it went.
 *
 * A card where the decision alone is greyed (something else on it is still his) is drawn as at his press, so nothing it draws says
 * the server took his pick, nor that the agent wrote since. Read off that row, no option was his to press until the page was drawn
 * anew (2026-12-27). So the row carries what the live thread says of it (`repicks`), and every place that offers a change asks here:
 * the decision's box (thread-card-boxes.tsx) and a question kept open beside it (KeptAnswer.tsx).
 */
import { useRef, useState } from 'react';
import { wasTakenBack } from '@/api/kept-writes';
import type { OrgThread } from '@/api/org-threads';
import { asAsked, withGave, type AskedRow } from './kept-question';
import { pickNow, repickHeld, repicksHeld, type RepickThread } from '../../../../src/core/org/thread-repick';

type PickPlace = NonNullable<ReturnType<typeof repickHeld>>;
type Drawn = AskedRow & { repicks?: ReturnType<typeof repicksHeld> };

/**
 * `picture`, a row drawn as at his press, with where each pick goes on `live`, the thread as it is; itself where he picked nothing there.
 * A `live` that a list drew already says it, with what he gave: its questions stand there as they asked him, so nothing is read off them. Pure.
 */
export function withRepicks(picture: OrgThread, live: OrgThread): OrgThread {
  const { gave, repicks = repicksHeld(live as RepickThread) } = live as Drawn;
  const drawn = gave ? withGave(picture, gave) : picture;
  return repicks ? { ...drawn, repicks } as Drawn : drawn;
}

/** Whether `t` says of the question `askId` that his pick stands: what it draws is older than what the agent wrote (the words wait behind "New", news-later.ts). Pure. */
export const pickStands = (t: OrgThread, askId: string | undefined): boolean => { const { repicks } = t as Drawn; return !!askId && !!repicks && askId in repicks && !repicks[askId]; };
/** The row `t`, as it was read, holds his pick `label`: till it does, no other can take its place. Pure. */
export const pickFiled = (t: OrgThread, is: (label: string) => boolean): boolean => Object.keys(repicksHeld(t as RepickThread) ?? {}).some((id) => { const p = pickNow(t as RepickThread, id); return !!p && is(p.label); });

/** Where another option of what `asked` puts to him goes (a question it keeps open too), from the row `t` the card draws; null: his pick stands, or is not filed yet. Pure. */
export function pickPlaceOn(t: OrgThread, asked: OrgThread): PickPlace | null {
  const { repicks } = t as Drawn, { askId } = asAsked(asked);
  if (!askId) return null;
  return repicks ? repicks[askId] ?? null : repickHeld(t as RepickThread, { askId });
}

/** For AskOptions: the press of another option, and the one that did not go. `change` undefined: none can be pressed. His last press says how it went. */
export function usePickChange(options: ReadonlyArray<{ id: string; label: string }>, change: ((label: string) => Promise<boolean>) | undefined, /** The thread, where that press may leave this machine. */ goesOut?: string): { onChange?: (id: string) => void; failed?: string | null; changeOut?: string } {
  const [failed, setFailed] = useState<string | null>(null), last = useRef(0);
  if (!change) return {};
  const press = async (label: string) => {
    const mine = (last.current += 1);
    setFailed(null);
    const ok = await change(label).catch(() => false);
    if (mine === last.current) setFailed(ok || (goesOut && wasTakenBack(goesOut)) ? null : label);
  };
  return { onChange: (id) => void press(options.find((o) => o.id === id)!.label), failed: options.find((o) => o.label === failed)?.id ?? null, ...(goesOut ? { changeOut: goesOut } : {}) };
}
