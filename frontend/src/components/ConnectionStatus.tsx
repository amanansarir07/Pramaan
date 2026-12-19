import { useHealth } from '../hooks/useHealth'
import { Button } from './Button'
import { LoadingState, StatusBadge } from './Feedback'

export default function ConnectionStatus() {
  const health = useHealth()
  const checking = health.status === 'checking'
  const connected = health.status === 'connected'

  return (
    <section className="panel" id="connection" aria-labelledby="connection-title">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="connection-title">Service connection</h2>
        <Button onClick={() => void health.check()} disabled={checking}>Check again</Button>
      </div>
      {checking ? <LoadingState>Checking the connection…</LoadingState> : (
        <div className="connection-state" role="status">
          <StatusBadge value={connected ? 'Connected' : 'Disconnected'} />
          {connected
            ? <span className="muted">Last checked at {health.checkedAt?.toLocaleTimeString()}</span>
            : <p>Check your connection and try again. Contact your administrator if the service remains unavailable.</p>}
        </div>
      )}
    </section>
  )
}
