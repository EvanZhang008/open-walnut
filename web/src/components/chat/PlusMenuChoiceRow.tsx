/**
 * A row of the "+" menu's This task group that picks one of a few values (plus-menu-actions.ts
 * PlusMenuChoice): its name, the value now and the one chevron, opening a flyout of the values the
 * way More actions does (ComposerMoreMenu: beside the menu, flipped where there is no room, the keys
 * step through it, Esc closes only it). Each value is a picked row (standard.md, Picked row: the
 * name in the accent colour, no check mark) with a line saying what it does. A pick keeps the
 * flyout open, so the user sees the session change under it.
 */
import { ICON_GEAR } from '@/components/common/Icons';
import { ComposerMoreMenu } from './ComposerMoreMenu';
import type { PlusMenuChoice } from './plus-menu-actions';

export function PlusMenuChoiceRow({ choice }: { choice: PlusMenuChoice }) {
  return (
    <ComposerMoreMenu icon={choice.icon ?? ICON_GEAR} label={choice.label} value={choice.valueLabel} menuLabel={choice.label} testId={`plus-choice-${choice.id}`}>
      {choice.options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="menuitemradio"
          aria-checked={o.picked}
          className="chat-plus-menu-item chat-plus-choice-option wn-pick-row"
          data-option-id={o.id}
          onClick={() => { if (!o.picked) choice.onPick(o.id); }}
        >
          <span className="chat-plus-choice-text">
            <span className="chat-plus-choice-name">{o.label}</span>
            <span className="chat-plus-choice-hint">{o.hint}</span>
          </span>
        </button>
      ))}
    </ComposerMoreMenu>
  );
}
