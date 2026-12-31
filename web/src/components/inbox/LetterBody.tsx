/**
 * A letter's document body — the two formats an agent may write.
 *
 * HTML rides in a sandboxed iframe (email-client posture): no scripts, no
 * same-origin, so agent-written HTML can be opened blind on a phone. The ONLY
 * capability granted is popups, because without it a link in the body would be
 * a dead click — and with no scripts allowed there is no way to intercept the
 * click and route it ourselves. `<base target="_blank">` is what turns every
 * link in the document into a new-tab open. The frame document and its CSP live
 * in letter-html-frame.ts. A link a plugin opens (link-handlers.ts) is written as the
 * `/open-ref` hand-off a task or file reference uses: the new tab asks this reader,
 * which opens it in the plugin, and closes.
 *
 * Markdown goes through the SAME renderer the rest of the console uses
 * (renderMarkdownWithRefs), so task/session refs become pills and file paths
 * linkify exactly like they do in chat; the caller supplies the click handler.
 */
import { useEffect, useMemo } from 'react';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { useLinkPatterns } from '@/plugins/link-handlers';
import { AGENT_REF_CHANNEL, claimAgentRef, openAgentRef, parseAgentRef, registerAgentRef, takeLinkRef, type AgentRef } from '@/utils/agent-ref-open';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { linkAgentHtml } from '../../../../src/lib/agent-html-refs';
import { linkPatternsTake } from '../../../../src/lib/link-pattern';
import { secureAgentHtml } from '../../../../src/lib/agent-html-security';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { randomId } from '@/utils/random-id';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import type { AgentTextSource } from '@/utils/agent-text-source';
import type { LetterBodyFormat } from '@/api/human-inbox';
import { LETTER_IFRAME_SANDBOX, planLetterFrame, wrapLetterHtml } from './letter-html-frame';
import { StreamedLetterFrame } from './StreamedLetterFrame';

export { LETTER_IFRAME_SANDBOX, wrapLetterHtml };

export function LetterBody({ body, format, subject, onClick, bodyUrl, onRefOpen, source }: {
  body: string;
  format: LetterBodyFormat;
  subject: string;
  /** Delegated markdown link clicks. */
  onClick?: (e: React.MouseEvent) => void;
  /**
   * Set when the server DEFERRED the document (over LETTER_INLINE_BODY_MAX_BYTES,
   * so `body` is empty). The iframe points at it with `?frame=1`, which serves the
   * body already wrapped in this same frame — streamed, never held whole in JS.
   * A 100MB digest is exactly why: putting it in `srcDoc` would mean the string,
   * the JSON it arrived in, and the document all resident at once. The frame shows
   * once the stream has ended (StreamedLetterFrame).
   */
  bodyUrl?: string;
  onRefOpen?: (ref: AgentRef) => void;
  source?: AgentTextSource;
}) {
  const labels = useLabelReader();
  const navigate = useStableNavigate();
  const file = useAgentFileOpener(source);
  const { cwd, host, images } = file.render;
  const patterns = useLinkPatterns();
  const token = useMemo(() => randomId().replace(/-/g, ''), [body, bodyUrl, format]);
  useEffect(() => {
    const unregister = registerAgentRef(token, (ref) => {
      if (onRefOpen) onRefOpen(ref);
      else if (ref.kind === 'file' && file.onFileOpen) file.onFileOpen(ref.path, ref.line, undefined, ref.endLine);
      else openAgentRef(ref, navigate);
    });
    if (typeof BroadcastChannel === 'undefined') return unregister;
    const channel = new BroadcastChannel(AGENT_REF_CHANNEL);
    channel.onmessage = (event) => {
      const { ask, href } = event.data ?? {};
      const asked = typeof ask === 'string' && typeof href === 'string' ? parseAgentRef(href) : null;
      if (!asked || asked.token !== token) return;
      if (asked.ref.kind === 'url') {
        void takeLinkRef(asked.ref.url).then((to) => {
          // A channel of its own: opening the plugin takes this letter, and its channel, off the page.
          const answers = new BroadcastChannel(AGENT_REF_CHANNEL);
          answers.postMessage({ answer: ask, ...(to ? { to } : {}) });
          answers.close();
        });
        return;
      }
      if (claimAgentRef(href)) channel.postMessage({ answer: ask });
    };
    return () => { unregister(); channel.close(); };
  }, [token, navigate, onRefOpen, file.onFileOpen]);
  const deferredSrc = useMemo(() => {
    if (!bodyUrl) return undefined;
    return bodyUrl + (bodyUrl.includes('?') ? '&' : '?') + `frame=1&ref_token=${token}`
      + patterns.map((pattern) => `&take=${encodeURIComponent(pattern)}`).join('');
  }, [bodyUrl, token, patterns]);
  const html = useMemo(
    () => {
      if (deferredSrc) return '';
      if (format !== 'html') return labels.read(() => renderMarkdownWithRefs(body, cwd, host, { inlineImages: images }));
      const plan = planLetterFrame(body);
      const linked = linkAgentHtml(plan.head + body.slice(plan.consumed) + plan.tail, { token, refBase: `${window.location.origin}/open-ref`, scriptingEnabled: false, takesUrl: linkPatternsTake(patterns) });
      return secureAgentHtml(linked, { scriptingEnabled: false, trustedPrefix: plan.head });
    },
    [body, format, labels, deferredSrc, token, cwd, host, images, patterns],
  );
  // One object per html string: React 19 re-sets innerHTML whenever this prop's
  // OBJECT changes, so a fresh `{ __html }` on every render rebuilt the body each
  // time the letter refreshed, and every image in it reloaded from zero height,
  // pushing the thread the reader was in (2026-10-25).
  const inner = useMemo(() => ({ __html: html }), [html]);

  // Out of view until the stream has ended: StreamedLetterFrame says why. Keyed so each
  // document starts out of view, never shown by the load of the one before.
  if (deferredSrc) return <StreamedLetterFrame key={deferredSrc} src={deferredSrc} title={subject || 'Letter'} />;

  if (format === 'html') {
    return (
      <iframe
        className="hib-html-frame"
        sandbox={LETTER_IFRAME_SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={html}
        title={subject || 'Letter'}
      />
    );
  }
  return (
    <div
      className="hib-md-body markdown-body"
      tabIndex={0}
      onClick={onClick}
      dangerouslySetInnerHTML={inner}
    />
  );
}
