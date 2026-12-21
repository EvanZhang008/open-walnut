/**
 * Beside a row of a session chat, with hidden parts shown (experiment chat_hidden_parts): the
 * transcript's lines no chat draws that stand there, in the order written: the engine's own
 * bookkeeping (a turn's duration, a hook summary, a background task notice, its state lines
 * counted), a reply sent back for its language, the note Walnut wrote for the model alone that
 * sent it back. One hidden-tone line each, the chat's own fold line when it has a text to open.
 * Every line starts with who wrote it (the session's engine by its name, or Walnut) and opens
 * with one sentence on what it is (hidden-line-words.ts; 2026-12-09, the user could not tell whose
 * the lines were);
 * the engine's lines only while Settings > Experimental keeps them on. 2026-12-05, the user,
 * translated: the bookkeeping lines too, with a setting that picks everything or only Walnut's,
 * everything by default. Every line also says whether the model sees it (hidden-line-reach.ts;
 * 2026-12-18, the user, translated: "categorize them: which ones the model sees and which it does
 * not"): a line of its own in a few words after it, a count of bookkeeping lines by how many of
 * them the model sees and then its names in groups. A line the model does not see is drawn in the
 * unseen colour, and so are that group's names in a mixed count and its lines once opened; the
 * switch under the engine's one leaves those lines out (2026-12-21, the user: "can we make the
 * mode see and not see different color, also has a sub option to turn the modelnot see one
 * hideen"). Nothing with the experiment off.
 */
import { Fragment, useMemo } from 'react';
import { HiddenMarks } from './hidden-card-lines';
import { asideLines, partsText, sentBackPlace, type AsideLine, type AsidePart } from './hidden-asides-model';
import { REACH_WORDS } from './hidden-line-reach';
import { replyWithoutCardLines } from '../../../../src/lib/card-lines-out';
import { WALNUT_NAME, sentBackAbout, sentBackAfter } from './hidden-line-words';
import type { SentBackKind } from '../../../../src/lib/hidden-from-chat';
import { disclosureIds } from './row-disclosure';
import { HiddenPartFold } from './SessionMessage';
import { useHiddenAsides } from './written-replies';

/**
 * The words after a line's name: of a count of bookkeeping lines its groups, each in its colour;
 * of any other line its own detail, then whether the model sees it.
 */
function afterParts(line: AsideLine): readonly AsidePart[] | undefined {
  if (line.detailParts) return line.detailParts;
  const parts: AsidePart[] = [...(line.detail ? [{ text: line.detail }] : []), ...(line.reach ? [{ text: REACH_WORDS[line.reach].tag }] : [])];
  return parts.length ? parts : undefined;
}

export function HiddenAsides({ ids, after = false, sentBack, sentBackFor }: {
  /** The rows whose lines are drawn here, by message id: one row, or the members of a run. */
  ids: readonly (string | undefined)[];
  /** The lines that follow the chat's last row, drawn under it. */
  after?: boolean;
  /** The reply before this row that was sent back for its language. */
  sentBack?: string;
  /** Why it was sent back (history row `sentBackFor`). */
  sentBackFor?: SentBackKind;
}) {
  const held = useHiddenAsides();
  const asides = held?.asides;
  const engine = held?.engine ?? true;
  const unseen = held?.unseen ?? true;
  const engineName = held?.engineName ?? '';
  const key = ids.join('|');
  const lines = useMemo(() => {
    if (!asides) return [];
    const rows = [...new Set(key.split('|'))].flatMap((id) => { const list = asides.get(id); return list ? [{ id, asides: list }] : []; });
    return asideLines(rows, { after, engine, unseen, engineName });
  }, [asides, key, after, engine, unseen, engineName]);
  // The reply as written, never a card line in it (review rawline r1 M1): the card, or the thread, is where it shows.
  const sentBackItems = useMemo(() => { if (!sentBack) return null; const shown = replyWithoutCardLines(sentBack); return shown.trim() ? [shown] : []; }, [sentBack]);
  if (!held || (!lines.length && !sentBackItems)) return null;
  const sentBackAt = sentBackItems ? sentBackPlace(lines) : -1;
  const sentBackFold = sentBackItems && (
    <HiddenPartFold label={`${WALNUT_NAME}: reply sent back`} after={sentBackAfter(sentBackFor)} about={sentBackAbout(engineName, sentBackFor)} items={sentBackItems} disclosureId={disclosureIds.sentBack(ids.find(Boolean))} testId="hidden-sent-back-fold" />
  );
  return (
    <div className="chat-hidden-asides" data-testid="hidden-asides" data-find-skip="" {...(after ? { 'data-after': '' } : {})}>
      {lines.map((line, i) => {
        const after = afterParts(line);
        return (
          <Fragment key={line.at}>
            {i === sentBackAt && sentBackFold}
            <div className="chat-hidden-aside" data-testid="hidden-aside" data-who={line.who} data-kind={line.kind} data-reach={line.reach}>
              {line.items
                ? <HiddenPartFold label={line.label} after={after} about={line.about} items={line.items} disclosureId={disclosureIds.aside(line.at)} testId="hidden-aside-fold" />
                : <HiddenMarks whole={[[line.label, after && partsText(after)].filter(Boolean).join(' \u00b7 ')]} />}
            </div>
          </Fragment>
        );
      })}
      {sentBackAt >= lines.length && sentBackFold}
    </div>
  );
}
