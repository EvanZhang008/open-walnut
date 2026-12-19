/**
 * ErrorSuggestionLink — Renders an actionable suggestion with a Settings deep-link
 * and optional install-command button.
 *
 * Usage:
 *   const sug = getErrorSuggestion(errorText, { host, provider });
 *   {sug && <ErrorSuggestionLink {...sug} />}
 */

import { useStableNavigate } from '@/hooks/useStableNavigate';
import { InstallButton } from './InstallButton';
import { ICON_CHEVRON_RIGHT } from './Icons';
import type { ErrorSuggestion } from '@/utils/error-suggestions';

export function ErrorSuggestionLink({ suggestion, settingsHash, settingsLabel, installTarget }: ErrorSuggestion) {
  const navigate = useStableNavigate();

  return (
    <div className="error-suggestion">
      <span className="error-suggestion-text">{suggestion}</span>
      {settingsHash && settingsLabel && (
        <button
          type="button"
          className="btn btn-link btn-sm"
          onClick={() => navigate(`/settings#${settingsHash}`)}
        >
          {settingsLabel}<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
        </button>
      )}
      {installTarget && (
        <InstallButton target={installTarget} label="Copy install command" className="error-suggestion-install" />
      )}
    </div>
  );
}
