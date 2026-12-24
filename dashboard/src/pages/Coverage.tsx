import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, type Town } from '../api'
import { RequestMap } from '../components/RequestMap'
import { Shell } from '../components/Shell'
import { Shield } from '../components/ui'
import { usePolling } from '../session'

const STATUS = { worked: 'Being worked', silent: 'No open requests', gap: 'Coverage gap' } as const

function ByTown({ towns, onTown }: { towns: Town[]; onTown: (t: Town) => void }) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(towns.length * 1.3)))
  return (
    <div className="blocks" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {towns.map((t, i) => (
        <button key={t.name} className={`block ${t.status}`} onClick={() => onTown(t)}
          style={i === towns.length - 1 ? { gridColumn: `span ${cols - (i % cols)}` } : undefined}>
          <span><b>{t.name}</b><small>{t.open} open</small></span>
        </button>
      ))}
    </div>
  )
}

export function Coverage() {
  const navigate = useNavigate()
  const { data, error } = usePolling((signal) => api.coverage(signal), [], 10000)
  const [street, setStreet] = useState(true)
  const mapped = data != null && (street ? data.points.length + data.teams.length > 0 : data.towns.length > 0)

  const map = data && (
    <div className="map-pane" role="region" aria-label="Coverage map">
      {!mapped ? (
        <div className="empty">
          <p>
            {street
              ? 'No locations yet. Requests appear here when people share where they are, and teams appear once they have a base location.'
              : 'No towns yet. Each town appears here as requests and teams come in.'}
          </p>
        </div>
      ) : street ? (
        <RequestMap data={data} />
      ) : (
        <ByTown towns={data.towns} onTown={(t) => navigate(`/queue?town=${encodeURIComponent(t.name)}`)} />
      )}
      <div className="map-key">
        <div className="seg" role="group" aria-label="Map view">
          <button aria-pressed={street} onClick={() => setStreet(true)}>Street map</button>
          <button aria-pressed={!street} onClick={() => setStreet(false)}>By town</button>
        </div>
        {street ? (
          <div className="legend">
            <span><Shield level={1} size={22} />Rated by a coordinator</span>
            <span><Shield level={1} size={22} suggested />Suggested, not rated yet</span>
            <span><span className="sw base" />Team base</span>
            <span><span className="sw gap" />Coverage gap</span>
          </div>
        ) : (
          <div className="legend">
            <span><span className="sw base" />Being worked</span>
            <span><span className="sw silent" />No open requests</span>
            <span><span className="sw gap" />Coverage gap</span>
          </div>
        )}
      </div>
    </div>
  )

  return (
    <Shell title="Coverage map" map={map || undefined} mapFirst>
      <h1 className="h1">Coverage</h1>
      {error && !data && <div className="banner warn">{error}</div>}
      {!data && !error && <p className="meta">Loading coverage…</p>}
      {data && (
        <>
          <dl className="figures">
            <div><dt>open</dt><dd>{data.open}</dd></div>
            <div><dt>in progress</dt><dd>{data.in_progress}</dd></div>
            <div><dt>towns idle</dt><dd>{data.zones_idle}</dd></div>
          </dl>
          {data.gap ? (
            <div className="sign work">
              <h2>No volunteers in {data.gap.name}</h2>
              <p>{data.gap.open} open {data.gap.open === 1 ? 'request' : 'requests'} there, and nobody assigned.</p>
              <div className="row">
                <button className="btn ink" onClick={() => navigate(`/teams?town=${encodeURIComponent(data.gap!.name)}`)}>Add a team</button>
                <button className="btn on-sign" onClick={() => navigate(`/queue?town=${encodeURIComponent(data.gap!.name)}`)}>
                  View {data.gap.open === 1 ? 'request' : 'requests'}
                </button>
              </div>
            </div>
          ) : (
            <p className="meta">{data.open ? 'Every town with open requests is covered.' : 'No open requests.'}</p>
          )}
          <div className="list">
            <h2 className="h2">Towns</h2>
            {data.towns.length === 0 && <div className="muted">Towns appear as requests and teams come in.</div>}
            {data.towns.map((t) => (
              <Link key={t.name} className="item" to={`/queue?town=${encodeURIComponent(t.name)}`}>
                <span className="grow">
                  <b>{t.name}</b>
                  <span className={`meta${t.status === 'gap' ? ' gap-text' : ''}`}>{STATUS[t.status]}</span>
                </span>
                <span className="num">
                  <b className="wait-num">{t.open} open</b><br />
                  <span className="meta">{t.volunteers} {t.volunteers === 1 ? 'volunteer' : 'volunteers'}</span>
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
    </Shell>
  )
}
