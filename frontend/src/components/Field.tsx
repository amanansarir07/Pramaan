import type { ReactNode } from 'react'

export function Field({ htmlFor, label, hint, error, children }: {
  htmlFor: string
  label: ReactNode
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="ui-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="ui-field-hint" id={`${htmlFor}-hint`}>{hint}</p>}
      {error && <p className="ui-field-error" id={`${htmlFor}-error`}>{error}</p>}
    </div>
  )
}
