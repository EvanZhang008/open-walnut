/**
 * A div that can stay the same element while the component drawing it is built again
 * (experiment stable_chat_scrollers; the why and the DOM rules are in utils/kept-element.ts).
 *
 * `<KeptBox keep={el} {...divProps}>` draws into the kept element `el` through a portal and
 * writes the div props onto it; with no `keep` it is a plain `<div {...divProps}>`, so the
 * experiment off draws exactly what it drew before. A kept element is created by the component
 * that outlives a switch (`useKeptChain`), and taken by the keyed one that draws the session.
 */
import { useInsertionEffect, useLayoutEffect, useMemo, useRef, type HTMLAttributes, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { applyKeptProps, claimKept, createKeptChain, followAnchorHidden, isEventProp, isKeptRoot, KEPT_ANCHOR_ATTR, KEPT_ATTR, placeKept, placeKeptChildren, releaseKept } from '@/utils/kept-element';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';

export type KeptDivProps = HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>;
  [attr: `data-${string}`]: string | number | boolean | undefined;
};

export function KeptBox({ keep, ...props }: KeptDivProps & { keep?: HTMLDivElement | null }) {
  if (!keep) return <div {...props} />;
  return <KeptInto keep={keep} {...props} />;
}

function KeptInto({ keep, children, ...props }: KeptDivProps & { keep: HTMLDivElement }) {
  // Insertion effects run in the commit's mutation phase, before any layout effect: the content's
  // own layout effects (the timeline's first scroll) already see the box's class, so it scrolls.
  // Hiding (Suspense, Activity) runs no insertion effect, so the anchor's watch below outlives a hide.
  const watch = useRef<MutationObserver | null>(null);
  useInsertionEffect(() => {
    claimKept(keep);
    return () => {
      watch.current?.disconnect();
      watch.current = null;
      releaseKept(keep);
    };
  }, [keep]);
  useInsertionEffect(() => {
    applyKeptProps(keep, props as Record<string, unknown>);
    // This box's new content is in place by now: its kept child goes back beside its anchor.
    placeKeptChildren(keep);
  });
  const anchorRef = useRef<HTMLTemplateElement | null>(null);
  // The anchor's ref attaches before the portal's content runs its layout effects (it is the
  // earlier sibling), so the kept element is in place, in the document, when they measure it.
  const setAnchor = useLeanCallback((anchor: HTMLTemplateElement | null) => {
    anchorRef.current = anchor;
    if (!anchor) return;
    placeKept(anchor, keep);
    // React hides a suspended subtree by hiding its own elements, never a portal's, after its
    // effects and refs let go: the kept element follows its anchor, which React does hide. It
    // shows it again before the refs come back, so a ref that comes back reads it too.
    followAnchorHidden(keep, anchor);
    if (!watch.current && typeof MutationObserver === 'function') {
      watch.current = new MutationObserver(() => followAnchorHidden(keep, anchor));
      watch.current.observe(anchor, { attributes: true, attributeFilter: ['style'] });
    }
  }, [keep]);
  useLayoutEffect(() => { if (anchorRef.current) placeKept(anchorRef.current, keep); });
  // The handlers sit on the anchor, the portal's parent in React's tree: whatever is drawn inside
  // reaches them in React's order (utils/kept-element.ts, Events).
  const name = keep.getAttribute(KEPT_ATTR) ?? '';
  const handlers: Record<string, unknown> = {};
  for (const [prop, value] of Object.entries(props)) if (isEventProp(prop) && prop !== 'onScroll') handlers[prop] = value;
  const anchorAttr = { [KEPT_ANCHOR_ATTR]: name };
  const portal = createPortal(children, keep);
  // The root's anchor comes before the content in React's order, so its ref places the root before
  // the content measures; its handlers sit on a second template (utils/kept-element.ts, Events).
  if (isKeptRoot(keep)) {
    return (
      <>
        <template ref={setAnchor} {...anchorAttr} />
        <template data-kept-events={name} {...handlers}>{portal}</template>
      </>
    );
  }
  return <template ref={setAnchor} {...anchorAttr} {...handlers}>{portal}</template>;
}

/** Whether panels keep their chat's scroll box across a session switch (the experiment). */
export function useKeptChatScrollers(): boolean {
  return useExperimental('stable_chat_scrollers');
}

/**
 * The React key a host gives a session panel or a chat history: the session while the
 * experiment is off (a switch builds it again, as before), one fixed key while it is on (the
 * component outlives the switch and keys the session's own render inside, so the scroll box
 * stays). tests/web/kept-chat-key-ratchet.test.ts fails on a session key that skips this.
 */
export function keptChatKey(kept: boolean, sessionKey: string): string {
  return kept ? 'kept-chat' : sessionKey;
}

/**
 * The kept elements of one panel or history, created once while the experiment is on, `null`
 * while it is off. Its root leaves the page with the component (React does not own it).
 */
export function useKeptChain<N extends string>(on: boolean, names: readonly N[]): Readonly<Record<N, HTMLDivElement>> | null {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `names` is a module constant
  const chain = useMemo(() => (on ? createKeptChain(names) : null), [on]);
  const root = names[0];
  // An insertion effect: it lets go only when the component goes (never on a Suspense or Activity
  // hide, never twice under StrictMode). After the commit: the content's own unmount steps (the
  // reading place's save) still read the box in the page.
  useInsertionEffect(() => () => { queueMicrotask(() => chain?.[root].remove()); }, [chain, root]);
  return chain;
}
