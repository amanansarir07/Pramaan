import type { ReactNode } from 'react'

export default function DataTable({ titleId, regionLabel, children, className = '' }: {
  titleId: string
  regionLabel: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className="ui-table-scroll" role="region" aria-label={regionLabel} tabIndex={0}>
      <table className={`ui-table ${className}`} aria-labelledby={titleId}>{children}</table>
    </div>
  )
}
