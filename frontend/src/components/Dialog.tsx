import { useEffect, useId, useRef, type ReactNode } from 'react'

export default function Dialog({ title, description, onDismiss, busy = false, children }: {
  title: string
  description?: string
  onDismiss: () => void
  busy?: boolean
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const element = dialog.current
    const trigger = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      requestAnimationFrame(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && !document.querySelector('dialog[open]')) {
          trigger.focus()
        }
      })
    }
  }, [])

  return (
    <dialog ref={dialog} className="ui-dialog" aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined} onCancel={(event) => {
        event.preventDefault()
        if (!busy) onDismiss()
      }}>
      <div className="ui-dialog-body">
        <h2 id={titleId}>{title}</h2>
        {description && <p id={descriptionId} className="muted">{description}</p>}
        {children}
      </div>
    </dialog>
  )
}
