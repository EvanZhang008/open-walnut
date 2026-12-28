/** Under a field whose words did not go (not-sent.ts): "Not sent", then Retry, which sends what stands in it now, and Dismiss, which drops it. */
import { STAY_LIVE } from '@/utils/stay-live';
import { notSentWords } from './not-sent';

export function NotSentRow({ why, onRetry, onDismiss }: { why: string; onRetry: () => void; onDismiss: () => void }) {
  return (
    <span className="light-failed" data-testid="light-not-sent-row" {...STAY_LIVE}>
      <span className="org-thread-error" role="alert" data-testid="org-thread-follow-failed" title={why}>{notSentWords(why)}</span>
      <button type="button" className="btn btn-sm btn-outline btn-message" data-testid="light-not-sent-retry" {...STAY_LIVE} onClick={onRetry}>Retry</button>
      <button type="button" className="btn btn-sm btn-ghost btn-message" data-testid="light-not-sent-dismiss" title="Drops these words" {...STAY_LIVE} onClick={onDismiss}>Dismiss</button>
    </span>
  );
}
