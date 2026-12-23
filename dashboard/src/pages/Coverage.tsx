import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, type Town } from '../api'
import { RequestMap } from '../components/RequestMap'
import { Shell } from '../components/Shell'
import { Shield } from '../components/ui'
import { usePolling } from '../session'

const STATUS = {
  worked: { text: 'Being worked', swatch: 'var(--slate-800)', ink: 'var(--text-ink)', weight: 400 },
  silent: { text: 'No open requests', swatch: 'var(--ground)', ink: 'var(--text-muted)', weight: 400 },
  gap: { text: 'Coverage gap', swatch: 'var(--accent)', ink: 'var(--warn-text)', weight: 600 },
} as const

function Schematic({ towns, onTown }: { towns: Town[]; onTown: (t: Town) => void }) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(towns.length * 1.3)))
  return (
    <div
      style={{
        flex: 1, minHeight: 420, display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridAutoRows: 'minmax(120px, 1fr)', borderRadius: 8, overflow: 'hidden', boxShadow: '0 0 0 1px var(--line-strong)',
      }}
    >
      {towns.map((t, i) => {
        const worked = t.status === 'worked'
        const gap = t.status === 'gap'
        return (
          <button
            key={t.name}
            onClick={() => onTown(t)}
            style={{
              gridColumn: i === towns.length - 1 ? `span ${cols - (i % cols)}` : undefined,
              border: 0, borderRadius: 0, padding: 12, textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'flex-start',
              background: worked ? 'var(--slate-800)' : gap ? 'var(--gap-stripes-wide)' : 'var(--ground)',
              boxShadow: 'inset 0 0 0 1px var(--line-strong)',
            }}
          >
            <span
              style={{
                display: 'inline-flex', flexDirection: 'column', gap: 2, padding: '6px 10px',
                background: gap ? '#fff' : 'transparent', boxShadow: gap ? '0 0 0 1px var(--slate-900)' : 'none',
              }}
            >
              <span style={{ font: '700 17px var(--font-display)', color: worked ? 'var(--ground)' : 'var(--text-ink)' }}>{t.name}</span>
              <span className="tabular" style={{ font: '400 14px var(--font-body)', color: worked ? 'var(--text-on-dark-muted)' : gap ? 'var(--warn-text)' : 'var(--text-muted)' }}>
                {t.open} open
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function Coverage() {
  const navigate = useNavigate()
  const { data, error } = usePolling((signal) => api.coverage(signal), [], 10000)
  const [street, setStreet] = useState(true)
  
  return (
    <Shell title="Coverage map">
      <div className="page-head">
        <div className="titles">
          <h1 className="h1">Coverage map</h1>
        </div>
        {data && (
          <dl className="figures">
            <div><dt>Open</dt><dd>{data.open}</dd></div>
            <div><dt>In progress</dt><dd>{data.in_progress}</dd></div>
            <div><dt>Towns idle</dt><dd>{data.zones_idle}</dd></div>
          </dl>
        )}
      </div>
      {error && !data && <div className="banner warn">{error}</div>}
      {!data && !error && <p className="meta">Loading coverage…</p>}
      {data && (
        <div className="coverage-grid">
          <div className="box map-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 16 }}>
              <span className="caption">{data.area || 'All towns'}</span>
              <span style={{ display: 'flex', gap: 12, alignItems: 'baseline' }}>
                <button className="text-link" onClick={() => setStreet((v) => !v)}>
                  {street ? 'Schematic' : 'Street map'}
                </button>
              </span>
            </div>
            {!street ? (
              data.towns.length > 0 ? (
                <Schematic towns={data.towns} onTown={(t) => navigate(`/queue?town=${encodeURIComponent(t.name)}`)} />
              ) : (
                <div style={{ flex: 1, minHeight: 420, borderRadius: 8, overflow: 'hidden', boxShadow: '0 0 0 1px var(--line-strong)', background: 'var(--ground)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                  <p className="muted" style={{ margin: 0, maxWidth: 420, textAlign: 'center' }}>
                    No towns yet. Each town appears here as requests and teams come in.
                  </p>
                </div>
              )
            ) : data.points.length + data.teams.length > 0 ? (
              <RequestMap data={data} />
            ) : (
              <div style={{ flex: 1, minHeight: 420, borderRadius: 8, overflow: 'hidden', boxShadow: '0 0 0 1px var(--line-strong)', background: 'var(--ground)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                <p className="muted" style={{ margin: 0, maxWidth: 420, textAlign: 'center' }}>
                  No locations yet. Requests appear here when the requester uses “Use my current location” in the app,
                  and teams appear once they have a base location.
                </p>
              </div>
            )}
            {street ? (
              <div className="legend">
                <span><Shield level={1} size={22} />Rated by a coordinator</span>
                <span><Shield level={1} size={22} suggested />Suggested, not rated yet</span>
                <span><span className="sw" style={{ background: 'var(--blue-700)' }} />Team base</span>
                <span><span className="sw" style={{ background: 'var(--gap-stripes)' }} />Coverage gap</span>
              </div>
            ) : (
              <div className="legend">
                <span><span className="sw" style={{ background: 'var(--slate-800)' }} />Being worked</span>
                <span><span className="sw" style={{ background: 'var(--ground)', boxShadow: 'inset 0 0 0 1px var(--line-strong)' }} />No open requests</span>
                <span><span className="sw" style={{ background: 'var(--gap-stripes)' }} />Coverage gap: open requests, no volunteers</span>
              </div>
            )}
          </div>

          <div className="side">
            {data.gap ? (
              <div className="gap-card on">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="sw" style={{ width: 14, height: 14, background: 'var(--gap-stripes)' }} />
                  <span className="caption" style={{ color: 'var(--warn-text)' }}>Coverage gap</span>
                </div>
                <h2 className="h2">{data.gap.name}</h2>
                <span className="tabular" style={{ font: '400 15px var(--font-body)', color: 'var(--text-ink)' }}>
                  {data.gap.open} open {data.gap.open === 1 ? 'request' : 'requests'}, 0 volunteers
                </span>
                <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                  <button className="btn" style={{ flex: 1 }} onClick={() => navigate(`/teams?town=${encodeURIComponent(data.gap!.name)}`)}>
                    Staff it
                  </button>
                  <button className="btn secondary" style={{ flex: 1 }} onClick={() => navigate(`/queue?town=${encodeURIComponent(data.gap!.name)}`)}>
                    View {data.gap.open} {data.gap.open === 1 ? 'request' : 'requests'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="gap-card">
                <span className="caption">Coverage gaps</span>
                <span style={{ color: 'var(--text-ink)' }}>
                  {data.open ? 'Every town with open requests has volunteers.' : 'No open requests.'}
                </span>
              </div>
            )}

            <div className="box list">
              {data.towns.length === 0 && <div className="muted">Towns appear as requests and teams come in.</div>}
              {data.towns.map((t) => {
                const s = STATUS[t.status]
                return (
                  <Link key={t.name} className="item" to={`/queue?town=${encodeURIComponent(t.name)}`}>
                    <span className="grow">
                      <b>{t.name}</b>
                      <span className="meta" style={{ color: s.ink, fontWeight: s.weight }}>{s.text}</span>
                    </span>
                    <span className="num">
                      {t.open} open<br />
                      <span className="meta">{t.volunteers} {t.volunteers === 1 ? 'volunteer' : 'volunteers'}</span>
                    </span>
                  </Link>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </Shell>
  )
}
