/**
 * The key hints at the foot of a menu, picker or palette: ONE footer and ONE key cap everywhere
 * (overlay-family.css, wn-menu-foot and wn-key; tests/web/menu-row-family.test.ts). Each hint is a key
 * and the word for what it does; `children` go after the hints (a count at the far end, say).
 * On a touch screen the hints take no room (overlay-family.css, wn-keyboard-only), and a foot that
 * holds nothing else goes with them. A hint for words to type (`'typed'`: "@?") is no key: a touch
 * keyboard has those words, so it stays and keeps its foot.
 */
import { Children, type ReactNode } from 'react';

export type KeyHint = readonly [key: string, does: string, kind?: 'typed'];

export function KeyHints({ hints, className, children, hidden = false }: {
  hints: ReadonlyArray<KeyHint | false | null | undefined>;
  className?: string;
  children?: ReactNode;
  /** Hide the hints from a screen reader (only where the rows already say what each key does). */
  hidden?: boolean;
}) {
  const shown = hints.filter((h): h is KeyHint => !!h);
  const keysOnly = Children.toArray(children).length === 0 && shown.every((h) => h[2] !== 'typed');
  return (
    <div className={`wn-menu-foot${keysOnly ? ' wn-keyboard-only' : ''}${className ? ` ${className}` : ''}`} aria-hidden={hidden || undefined}>
      {shown.map(([key, does, kind]) => (kind === 'typed'
        ? <span key={`${key} ${does}`} className="wn-typed-hint"><kbd className="wn-key">{key}</kbd>{' '}{does}</span>
        : <span key={`${key} ${does}`} className="wn-key-hint"><kbd className="wn-key">{key}</kbd>{' '}{does}</span>
      ))}
      {children}
    </div>
  );
}
