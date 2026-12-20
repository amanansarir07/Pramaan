import { useState } from 'react'
import { Button } from '../components/Button'
import Dialog from '../components/Dialog'
import { Alert } from '../components/Feedback'
import { api, requestMessage } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'

export default function ResetDemoRegistrations({ onReset }: { onReset: (removed: number) => void }) {
  const { query } = useApiQuery<{ available: boolean }>('/demo-reset')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (query.status !== 'ready' || !query.data.available) return null

  async function reset() {
    setBusy(true)
    setError('')
    try {
      const { removed } = await api.post<{ removed: number }>('/demo-reset', { confirm: true })
      setOpen(false)
      onReset(removed)
    } catch (failure) {
      setError(requestMessage(failure, 'Could not reset the demo. Refresh and try again.'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setError(''); setOpen(true) }}>Reset demo registrations</Button>
    {open && <Dialog title="Reset demo registrations?" busy={busy} onDismiss={() => setOpen(false)}
      description="This permanently removes the current registrations, uploads, student responses, approvals and submission checks in this demo. The Class 10 reference records and staff accounts are kept.">
      {error && <Alert>{error}</Alert>}
      <div className="ui-dialog-actions">
        <Button disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
        <Button variant="danger" busy={busy} onClick={() => void reset()}>Clear all registrations</Button>
      </div>
    </Dialog>}
  </>
}
