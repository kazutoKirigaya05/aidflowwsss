import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Circle, MapContainer, Marker, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import L from 'leaflet'
import { api, type Coverage as CoverageData, type Town } from '../api'
import { Shell } from '../components/Shell'
import { SEVERITY_COLORS, severityPin, teamIcon } from '../map'
import { usePolling } from '../session'

const STATUS = {
  worked: { text: 'Being worked', swatch: 'var(--slate-800)', ink: 'var(--text-ink)', weight: 400 },
  silent: { text: 'Silent', swatch: 'var(--ground)', ink: 'var(--text-muted)', weight: 400 },
  gap: { text: 'Coverage gap', swatch: 'var(--accent)', ink: 'var(--warn-text)', weight: 600 },
} as const

function FitToPoints({ data }: { data: CoverageData }) {
  const map = useMap()
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(map.getContainer())
    return () => observer.disconnect()
  }, [map])
  const key = data.points.map((p) => p.id).join() + data.teams.map((t) => t.name).join()
  useEffect(() => {
    const coords: [number, number][] = [
      ...data.points.map((p) => [p.latitude, p.longitude] as [number, number]),
      ...data.teams.map((t) => [t.latitude, t.longitude] as [number, number]),
    ]
    if (coords.length === 1) map.setView(coords[0], 13)
    else if (coords.length > 1) map.fitBounds(L.latLngBounds(coords), { padding: [32, 32], maxZoom: 14 })
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// Each coverage-gap town gets a striped orange ring around its open requests.
function gapAreas(data: CoverageData) {
  const gaps = new Set(data.towns.filter((t) => t.status === 'gap').map((t) => t.name.toLowerCase()))
  const byTown = new Map<string, [number, number][]>()
  for (const p of data.points) {
    const key = p.town.toLowerCase()
    if (!gaps.has(key)) continue
    byTown.set(key, [...(byTown.get(key) ?? []), [p.latitude, p.longitude]])
  }
  return [...byTown.entries()].map(([town, coords]) => {
    const center: [number, number] = [
      coords.reduce((a, c) => a + c[0], 0) / coords.length,
      coords.reduce((a, c) => a + c[1], 0) / coords.length,
    ]
    const radius = Math.max(2200, ...coords.map((c) => L.latLng(center).distanceTo(c) + 1200))
    return { town, center, radius }
  })
}

const SEVERITY_NAMES: Record<number, string> = { 1: 'S1 Critical', 2: 'S2 High', 3: 'S3 Moderate', 4: 'S4 Low' }
const STAGE_NAMES: Record<string, string> = { received: 'New', assigned: 'Assigned', help_on_the_way: 'In Progress', done: 'Resolved' }

function Schematic({ towns, onTown }: { towns: Town[]; onTown: (t: Town) => void }) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(towns.length * 1.3)))
  return (
    <div
      style={{
        flex: 1, minHeight: 420, display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridAutoRows: 'minmax(120px, 1fr)', boxShadow: '0 0 0 1.5px var(--slate-900)',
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
              boxShadow: `inset 0 0 0 1px ${worked || gap ? 'var(--slate-900)' : '#000'}`,
            }}
          >
            <span
              style={{
                display: 'inline-flex', flexDirection: 'column', gap: 2, padding: '6px 10px',
                background: gap ? '#fff' : 'transparent', boxShadow: gap ? '0 0 0 1px var(--slate-900)' : 'none',
              }}
            >
              <span style={{ font: '600 14px var(--font-body)', color: worked ? 'var(--ground)' : 'var(--text-ink)' }}>{t.name}</span>
              <span className="tabular" style={{ font: '400 13px var(--font-body)', color: worked ? 'var(--text-on-dark-muted)' : gap ? 'var(--warn-text)' : 'var(--text-muted)' }}>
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
    <Shell title="Coverage Map">
      <div className="page-head">
        <div className="titles">
          <h1 className="h1">Coverage Map</h1>
        </div>
        {data && (
          <dl className="figures">
            <div><dt>Open</dt><dd>{data.open}</dd></div>
            <div><dt>In Progress</dt><dd>{data.in_progress}</dd></div>
            <div><dt>Towns Idle</dt><dd>{data.zones_idle}</dd></div>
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
                <button className="text-link" style={{ fontSize: 13 }} onClick={() => setStreet((v) => !v)}>
                  {street ? 'Schematic' : 'Street map'}
                </button>
              </span>
            </div>
            {!street ? (
              data.towns.length > 0 ? (
                <Schematic towns={data.towns} onTown={(t) => navigate(`/queue?town=${encodeURIComponent(t.name)}`)} />
              ) : (
                <div style={{ flex: 1, minHeight: 420, boxShadow: '0 0 0 1.5px var(--slate-900)', background: 'var(--ground)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                  <p className="muted" style={{ margin: 0, maxWidth: 420, textAlign: 'center' }}>
                    No towns yet. Each town appears here as requests and teams come in.
                  </p>
                </div>
              )
            ) : data.points.length + data.teams.length > 0 ? (
              <MapContainer center={[39.77, -86.16]} zoom={10} scrollWheelZoom>
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FitToPoints data={data} />
                {gapAreas(data).map((g) => (
                  <Circle
                    key={g.town}
                    center={g.center}
                    radius={g.radius}
                    pathOptions={{ color: '#D9572B', weight: 2.5, dashArray: '8 6', fillColor: '#D9572B', fillOpacity: 0.12 }}
                  >
                    <Tooltip sticky>Coverage gap: no volunteers in {g.town.replace(/\b\w/g, (c) => c.toUpperCase())}</Tooltip>
                  </Circle>
                ))}
                {data.teams.map((t) => (
                  <Marker key={t.name} position={[t.latitude, t.longitude]} icon={teamIcon()}>
                    <Tooltip>
                      <b>{t.name}</b>, {t.free} free
                    </Tooltip>
                  </Marker>
                ))}
                {data.points.map((p) => {
                  const level = p.severity ?? p.suggested_severity ?? null
                  return (
                    <Marker
                      key={p.id}
                      position={[p.latitude, p.longitude]}
                      icon={severityPin(p.severity, p.suggested_severity)}
                      zIndexOffset={1000 - (level ?? 5) * 100}
                    >
                      <Tooltip>
                        {p.reference}, {p.need_label}
                      </Tooltip>
                      <Popup>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 180, font: '400 13px var(--font-body)' }}>
                          <b style={{ fontSize: 15 }}>{p.reference}</b>
                          <span>{p.need_label}{p.town ? `, ${p.town}` : ''}</span>
                          <span>
                            {p.severity ? SEVERITY_NAMES[p.severity] : level ? `${SEVERITY_NAMES[level]} (suggested)` : 'Not rated'}
                            {' · '}
                            {STAGE_NAMES[p.stage] ?? p.stage}
                          </span>
                          <button className="btn" style={{ marginTop: 6, height: 34 }} onClick={() => navigate(`/review/${p.id}`)}>
                            Open request
                          </button>
                        </div>
                      </Popup>
                    </Marker>
                  )
                })}
              </MapContainer>
            ) : (
              <div style={{ flex: 1, minHeight: 420, boxShadow: '0 0 0 1.5px var(--slate-900)', background: 'var(--ground)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                <p className="muted" style={{ margin: 0, maxWidth: 420, textAlign: 'center' }}>
                  No locations yet. Requests appear here when the requester uses “Use my current location” in the app,
                  and teams appear once they have a base location.
                </p>
              </div>
            )}
            {street ? (
              <div className="legend">
                {[1, 2, 3, 4].map((n) => (
                  <span key={n}><span className="sw" style={{ background: SEVERITY_COLORS[n], boxShadow: 'inset 0 0 0 1px #000' }} />S{n}</span>
                ))}
                <span><span className="sw" style={{ background: '#fff', boxShadow: 'inset 0 0 0 2px #8A939D' }} />Hollow: suggested, not rated yet</span>
                <span><span className="sw" style={{ background: 'var(--slate-900)' }} />Team base</span>
                <span><span className="sw" style={{ background: 'var(--gap-stripes)' }} />Coverage gap</span>
              </div>
            ) : (
              <div className="legend">
                <span><span className="sw" style={{ background: 'var(--slate-800)' }} />Being worked</span>
                <span><span className="sw" style={{ background: 'var(--ground)', boxShadow: 'inset 0 0 0 1px #000' }} />Silent no open requests</span>
                <span><span className="sw" style={{ background: 'var(--gap-stripes)' }} />Coverage gap: open requests, no volunteers</span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minHeight: 0 }}>
            {data.gap ? (
              <div className="gap-card">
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
              <div className="gap-card" style={{ boxShadow: '0 0 0 1px #000' }}>
                <span className="caption">Coverage gaps</span>
                <span style={{ color: 'var(--text-ink)' }}>
                  {data.open ? 'Every town with open requests has volunteers.' : 'No open requests.'}
                </span>
              </div>
            )}

            <div className="box ttable">
              <div className="tr head">
                <span>Town</span>
                <span>Status</span>
                <span style={{ textAlign: 'right' }}>Open</span>
                <span style={{ textAlign: 'right' }}>Volunteers</span>
              </div>
              {data.towns.length === 0 && (
                <div className="tr"><span className="muted" style={{ gridColumn: '1 / -1' }}>Towns appear as requests and teams come in.</span></div>
              )}
              {data.towns.map((t) => {
                const s = STATUS[t.status]
                return (
                  <Link key={t.name} className="tr" to={`/queue?town=${encodeURIComponent(t.name)}`}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: s.ink, fontWeight: s.weight }}>
                      <span className="sw" style={{ width: 10, height: 10, background: s.swatch, boxShadow: 'inset 0 0 0 1px #000' }} />
                      {s.text}
                    </span>
                    <span style={{ textAlign: 'right' }}>{t.open}</span>
                    <span style={{ textAlign: 'right' }}>{t.volunteers}</span>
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
