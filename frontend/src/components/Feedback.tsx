import { CircleAlert, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './Button'

export function Alert({ children, tone = 'error' }: {
  children: ReactNode
  tone?: 'error' | 'warning' | 'success' | 'info'
}) {
  return (
    <div className={`ui-alert ui-alert--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'error' && <CircleAlert size={18} aria-hidden="true" />}
      {tone === 'warning' && <TriangleAlert size={18} aria-hidden="true" />}
      <div>{children}</div>
    </div>
  )
}

export function LoadingState({ children }: { children: ReactNode }) {
  return <p className="ui-loading" role="status"><span className="ui-spinner" aria-hidden="true" />{children}</p>
}

export function EmptyState({ title, description, action }: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="ui-empty">
      <p className="ui-empty-title">{title}</p>
      {description && <p className="muted">{description}</p>}
      {action && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}

export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="ui-state-error">
      <Alert>{message}</Alert>
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </div>
  )
}

export function StatusBadge({ value, announce }: { value: string; announce?: boolean }) {
  return (
    <span className="ui-status" data-status={value} role={announce ? 'status' : undefined}>
      {value === 'Mismatch' && <CircleAlert size={14} aria-hidden="true" />}
      {value === 'Possible mismatch' && <TriangleAlert size={14} aria-hidden="true" />}
      {value}
    </span>
  )
}
