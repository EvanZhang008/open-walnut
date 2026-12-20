/**
 * The reader's frame for a STREAMED letter body: one over the inline threshold, which the
 * iframe loads from `/api/v1/human-inbox/:id/body?frame=1`.
 *
 * The frame waits out of view, at its full size, until its document has arrived whole. A visible
 * frame is laid out again on each rendering update while its document is still being parsed, and
 * Chromium lays a block whose text keeps growing out again from its start each time, so the parse
 * and the layouts race each other. A 31MB letter whose prose sits in one paragraph took the
 * renderer past 7 GB and was still parsing after 120 s (2026-12-19, Chromium on CI and a dev
 * host). Chromium does not render a cross-origin frame (a sandbox without allow-same-origin is
 * one) while it is out of the viewport, so out of view the same letter loaded in 17 s and was
 * laid out once when it showed.
 *
 * Why out of view and not another hiding, measured in both engines with the letter's audio and
 * video in it (2026-12-20, a plain page, no Walnut code):
 *   visible               Chromium 75 s, 6.7 GB    WebKit 10 s, 0.9 GB
 *   display: none         Chromium 14 s, 2.5 GB    WebKit never loads: 8.1 GB, then the page crashed
 *   visibility: hidden    Chromium 74 s, 6.3 GB    WebKit 11 s, 0.8 GB
 *   content-visibility    Chromium 14 s, 2.5 GB    WebKit never loads: 8.4 GB, then crashed
 *     (hidden, on a wrapper)
 *   out of view           Chromium 17 s, 2.7 GB    WebKit 12 s, 0.8 GB
 * So never `hidden` or `display: none` here: in WebKit (the Mac app) a letter with a player
 * would never open.
 *
 * Its `load` event fires on this element whatever the sandbox allows, once the document is
 * complete (a failed load included), and then the frame takes its place. Until then a loading
 * state of the frame's size holds that place, and the frame is inert, so nothing in it can take
 * focus out of view. The phone also shows a body only once all of it has arrived
 * (LetterRoutedHTMLBody.swift).
 *
 * One mount is one document: the caller keys this component by `src` (LetterBody), so a letter
 * opened again starts out of view, never shown by the load of the one before.
 */
import { useState } from 'react';
import { LoadingState } from '../common/EmptyState';
import { LETTER_IFRAME_SANDBOX } from './letter-html-frame';

/** Out of the viewport at full size: rendered (so WebKit loads its media) but never painted or laid out by Chromium. */
export const OUT_OF_VIEW = { position: 'fixed', left: '-100000px', top: 0 } as const;

export function StreamedLetterFrame({ src, title }: { src: string; title: string }) {
  const [loaded, setLoaded] = useState(false);
  return <StreamedLetterFrameView src={src} title={title} loaded={loaded} onLoad={() => setLoaded(true)} />;
}

/** The two states, apart from the load that moves between them (rendered alone by its test). */
export function StreamedLetterFrameView({ src, title, loaded, onLoad }: {
  src: string;
  title: string;
  loaded: boolean;
  onLoad?: () => void;
}) {
  return (
    <>
      {!loaded && (
        <div className="hib-html-frame-opening">
          <LoadingState size="section" title="Opening the letter…" />
        </div>
      )}
      <iframe
        className="hib-html-frame"
        style={loaded ? undefined : OUT_OF_VIEW}
        inert={!loaded}
        aria-hidden={loaded ? undefined : true}
        sandbox={LETTER_IFRAME_SANDBOX}
        referrerPolicy="no-referrer"
        src={src}
        title={title}
        onLoad={onLoad}
      />
    </>
  );
}
