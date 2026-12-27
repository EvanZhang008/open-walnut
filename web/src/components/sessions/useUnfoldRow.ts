/**
 * "Open the folds this row is in", asked by a jump or the find bar.
 *
 * Which folds hold a row is known only as the timeline draws them: a fold is named by its first step among the rows the
 * window draws, so it has another name when the window begins elsewhere. The folds were looked up in a list of the ones
 * drawn so far, before the row's own were drawn, so a jump to a row never drawn before opened none of them, waited, and
 * said "Couldn't show this message" (2026-12-27, 104 presses of 104; the second press went there). So the row is what is
 * asked for: the drawing says of each fold which rows it holds (`holds`), and the ones that hold it are drawn open. In that
 * same pass, not after it: a fold with a new name hears of no opening in the commit that draws it, so it stood shut for a
 * frame, and the place kept through that commit was measured without its rows.
 *
 * It is asked for as long as the jump is on its way, no longer: there, stopped by him, given up, another jump begun, or
 * the chat gone (`jump.wanted()`). A fold he shuts later stays shut. With no jump (the find bar, which opens what the
 * window drew itself) it is asked of the one commit that draws the row.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { JumpLanding } from './jump-landing';
import { openTurnFold, openTurnFoldAsDrawn } from './TurnFolds';

export interface UnfoldRow {
  ask: (rowId: string, jump: JumpLanding | null) => void;
  /** Called as the timeline draws a fold, before the fold's own row, for each row in it, open or shut. */
  holds: (rowId: string, foldKey: string) => void;
}

export function useUnfoldRow(): UnfoldRow {
  const [asked, setAsked] = useState<{ rowId: string; jump: JumpLanding | null } | null>(null);
  const answered = useRef(asked);
  const rowId = asked && (asked.jump ? asked.jump.wanted() : asked !== answered.current) ? asked.rowId : null;
  const keys: string[] = [];
  useLayoutEffect(() => {
    answered.current = asked;
    // Another panel on this chat may draw the same fold: told once this one is drawn.
    for (const key of keys) openTurnFold(key);
  });
  return {
    ask: useLeanCallback((row: string, jump: JumpLanding | null) => setAsked({ rowId: row, jump }), []),
    holds: (id, key) => { if (id === rowId) { openTurnFoldAsDrawn(key); keys.push(key); } },
  };
}
