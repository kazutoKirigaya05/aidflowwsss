import { Link } from 'react-router-dom'
import { api } from '../api'
import { Shell } from '../components/Shell'
import { usePolling } from '../session'

export function Operations() {
  const { data, error } = usePolling((signal) => api.operations(signal), [], 10000)

  return (
    <Shell title="Operations">
      <div className="page-head">
        <div className="titles">
          <h1 className="h1">Operations</h1>
        </div>
      </div>
      {error && !data && <div className="banner warn">{error}</div>}
      {!data && !error && <p className="meta">Loading operations…</p>}
      {data && (
        <>
          <div className="box strip">
            {[
              ['New', data.new],
              ['Assigned', data.assigned],
              ['In Progress', data.in_progress],
              ['Resolved', data.resolved],
            ].map(([label, n]) => (
              <div key={label}>
                <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>{label}</span>
                <b>{n}</b>
              </div>
            ))}
          </div>

          <div className="box" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h2 className="h3">Decision Log</h2>
            {data.log.length === 0 && (
              <p style={{ margin: 0, padding: '5px 0', color: 'var(--text-ink)' }}>
                No decisions yet. Each rating, override and duplicate is logged here with who made it.
              </p>
            )}
            {data.log.map((l, i) => (
              <Link key={`${l.at}-${i}`} className="oldest-row" to={`/review/${l.request_id}`} style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                  <span style={{ font: '600 14px var(--font-body)', color: 'var(--text-ink)' }}>
                    {l.reference}: {l.decision}
                  </span>
                  {l.reason && (
                    <span className="meta" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.reason}</span>
                  )}
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </Shell>
  )
}
