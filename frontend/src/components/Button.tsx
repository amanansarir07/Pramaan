import type { ComponentPropsWithRef } from 'react'

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger'

export function Button({
  variant = 'secondary', className = '', type = 'button', busy = false, disabled, children, ...props
}: ComponentPropsWithRef<'button'> & { variant?: Variant; busy?: boolean }) {
  return (
    <button {...props} type={type} className={`ui-button ui-button--${variant} ${className}`}
      disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy && <span className="ui-spinner" aria-hidden="true" />}
      {children}
    </button>
  )
}

export function ButtonLink({ variant = 'secondary', className = '', ...props }: ComponentPropsWithRef<'a'> & {
  variant?: Exclude<Variant, 'danger'>
}) {
  return <a {...props} className={`ui-button ui-button--${variant} ${className}`} />
}
