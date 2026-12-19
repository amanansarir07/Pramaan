import {
  CheckCircle2,
  LoaderCircle,
  RefreshCw,
  WifiOff,
} from 'lucide-react'
import { useHealth } from '../hooks/useHealth'

export default function ConnectionStatus() {
  const health = useHealth()

  const connected = health.status === 'connected'
  const checking = health.status === 'checking'

  return (
    <section className="panel" id="connection">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2>Backend connection</h2>

        <button
          className="refresh-button"
          onClick={() => void health.check()}
          disabled={checking}
        >
          <RefreshCw size={15} className={checking ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className={`connection-state ${health.status}`} role="status">
        {checking ? (
          <LoaderCircle className="animate-spin" size={21} />
        ) : connected ? (
          <CheckCircle2 size={21} />
        ) : (
          <WifiOff size={21} />
        )}

        <div>
          <strong>
            {checking ? 'Checking' : connected ? 'Connected' : 'Disconnected'}
          </strong>
          <p>{health.message}</p>
        </div>
      </div>

      <dl className="connection-details">
        <div>
          <dt>Health endpoint</dt>
          <dd><code>GET /api/health</code></dd>
        </div>
        <div>
          <dt>Last checked</dt>
          <dd>{health.checkedAt?.toLocaleTimeString() ?? 'Pending'}</dd>
        </div>
      </dl>
    </section>
  )
}