/**
 * Secret field, 240px. When the caller says a secret is already stored
 * (`saved`), it shows one status line `Saved in secrets, never synced.` with
 * `Replace` / `Remove` instead of a masked string. Without `saved` it is the
 * old password input, so existing callers keep working unchanged.
 *
 * A `value` that is a mask (GET /api/config sends one for every saved secret)
 * shows as it is, `••••••••abcd`: it is saved, and there is nothing more to
 * reveal. It stays selected whole, so typing or pasting replaces it
 * (masked-secret.ts).
 */
import { useEffect, useRef, useState } from 'react'
import { SettingsButton } from './SettingsButton'
import { InlineConfirmButton } from './InlineConfirmButton'
import { editOverMask, isMaskedSecret } from './masked-secret'
import '@/styles/settings-controls.css'

interface SecretInputProps {
  id?: string
  value: string
  onChange: (v: string) => void
  onBlur?: () => void
  /** Enter in the field (a caller that saves on an explicit action, not on blur). */
  onEnter?: () => void
  placeholder?: string
  disabled?: boolean
  /** An id, not a secret (an access key ID): shown as typed, though a saved one comes back masked. */
  plain?: boolean
  /** A secret is stored server-side (the value itself is never sent back). */
  saved?: boolean
  /** Called when the user confirms Remove. Without it, no Remove button. */
  onRemove?: () => void | Promise<unknown>
  'aria-label'?: string
  /** A refused value: the field shows it (its error is the row's). */
  'aria-invalid'?: boolean
  'data-testid'?: string
}

export function SecretInput({
  id,
  value,
  onChange,
  onBlur,
  onEnter,
  placeholder,
  disabled,
  plain,
  saved,
  onRemove,
  'aria-label': ariaLabel,
  'aria-invalid': invalid,
  'data-testid': testId,
}: SecretInputProps) {
  const [visible, setVisible] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const masked = isMaskedSecret(value)

  useEffect(() => {
    if (replacing) inputRef.current?.focus()
  }, [replacing])
  // Once the new secret is stored, go back to the status line.
  useEffect(() => {
    if (!saved) setReplacing(false)
  }, [saved])

  if (saved && !replacing && !value) {
    return (
      <span className="settings-secret-saved" data-testid={testId ? `${testId}-saved` : undefined}>
        <span className="settings-secret-saved-text">Saved in secrets, never synced.</span>
        <SettingsButton onClick={() => setReplacing(true)} disabled={disabled}>
          Replace
        </SettingsButton>
        {onRemove && <InlineConfirmButton onConfirm={onRemove} disabled={disabled} />}
      </span>
    )
  }

  return (
    <span className="secret-input-wrapper settings-secret">
      <input
        ref={inputRef}
        id={id}
        type={plain || masked || visible ? 'text' : 'password'}
        data-no-draft="secret"
        value={value}
        onChange={(e) => onChange(masked
          ? editOverMask(value, e.target.value, !!(e.nativeEvent as InputEvent).inputType?.startsWith('delete'))
          : e.target.value)}
        // The mask stays selected whole, before anything can land in it: a press puts no caret
        // inside it, and a key or a paste after an arrow key still replaces all of it.
        onMouseDown={masked ? (e) => { e.preventDefault(); e.currentTarget.focus(); e.currentTarget.select() } : undefined}
        onPaste={masked ? (e) => e.currentTarget.select() : undefined}
        onFocus={masked ? (e) => e.target.select() : undefined}
        onKeyDown={(e) => {
          if (masked && !e.metaKey && !e.ctrlKey && !e.altKey && e.key !== 'Tab') e.currentTarget.select()
          if (onEnter && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() }
        }}
        onBlur={() => {
          onBlur?.()
          if (saved && !inputRef.current?.value) setReplacing(false)
        }}
        placeholder={placeholder}
        className="secret-input settings-input settings-input--short settings-input--mono"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        data-testid={testId}
      />
      {/* Inside the field, and only when there is something to reveal (F33): the
          field keeps the same width and right edge as every other input. */}
      {value && !masked && !plain && (
        <SettingsButton
          variant="text"
          className="secret-toggle"
          reserve={['Show', 'Hide']}
          onClick={() => setVisible(!visible)}
          aria-pressed={visible}
          disabled={disabled}
        >
          {visible ? 'Hide' : 'Show'}
        </SettingsButton>
      )}
    </span>
  )
}
